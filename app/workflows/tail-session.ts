import { defineHook, sleep, getWritable } from "workflow";
import { getAnthropic } from "@/lib/anthropic";

// Shape of each event written to the durable stream.
// The client reads these via SSE to render the chat UI.
export type SessionEvent = {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  occurredAt: string;
};

// A type-safe hook that the message API route uses to
// wake the workflow when the user sends a follow-up message.
export const messageHook = defineHook<{ text: string }>();

// --- Step functions ---
// These run as "use step" so they have full Node.js access,
// automatic retry, and their results are persisted for replay.

// Forwards the user's message text to the Anthropic session.
// The managed agent will process it and emit events over time.
async function sendMessage(
  anthropicSessionId: string,
  text: string,
): Promise<void> {
  "use step";

  const client = getAnthropic();
  await client.beta.sessions.events.send(anthropicSessionId, {
    events: [{ type: "user.message", content: [{ type: "text", text }] }],
  });
}

// Fetches new events from Anthropic and writes them to the
// workflow's durable stream. Uses lastEventId to skip events
// we've already seen, so only new events are processed.
async function pollAndStream(input: {
  anthropicSessionId: string;
  lastEventId: string | null;
}): Promise<{ lastEventId: string | null; done: boolean }> {
  "use step";

  const client = getAnthropic();

  // getWritable() gives us the workflow's durable stream.
  // Each write() call persists the event AND pushes it to
  // any connected SSE clients in real-time.
  const writer = getWritable<SessionEvent>().getWriter();

  let done = false;
  let lastId = input.lastEventId;

  try {
    // Fetch up to 100 events from the Anthropic session
    const page = await client.beta.sessions.events.list(
      input.anthropicSessionId,
      { limit: 100 },
    );

    // Skip events we've already processed by scanning
    // forward until we find the last seen event ID
    let seenLast = input.lastEventId === null;
    for (const event of page.data) {
      if (!seenLast) {
        if (event.id === input.lastEventId) seenLast = true;
        continue;
      }

      // Write each new event to the durable stream
      await writer.write({
        id: event.id,
        type: event.type,
        payload: event as unknown as Record<string, unknown>,
        occurredAt: new Date().toISOString(),
      });
      lastId = event.id;

      // These event types signal the agent is done with
      // the current turn — stop polling
      if (
        event.type === "session.status_idle" ||
        event.type === "session.status_terminated" ||
        event.type === "session.deleted"
      ) {
        done = true;
        break;
      }
    }
  } finally {
    writer.releaseLock();
  }

  return { lastEventId: lastId, done };
}

// --- Orchestration ---

// Max number of poll cycles per user turn.
// At 3s between polls, this allows ~10 minutes of agent thinking.
const MAX_POLLS_PER_TURN = 200;

// Handles one turn of conversation: sends the message,
// then polls for events until the agent finishes.
async function processTurn(
  anthropicSessionId: string,
  text: string,
  lastEventId: string | null,
): Promise<string | null> {
  // Send the user's message to Anthropic
  console.log("[workflow] sending message to Anthropic");
  await sendMessage(anthropicSessionId, text);
  console.log("[workflow] message sent, starting poll loop");

  // Poll for new events, sleeping 3s between each poll.
  // sleep() releases the function instance so we're not
  // burning compute while waiting.
  let currentLastEventId = lastEventId;
  for (let i = 0; i < MAX_POLLS_PER_TURN; i++) {
    console.log(`[workflow] poll ${i}: sleeping 3s`);
    await sleep("3s");
    console.log(`[workflow] poll ${i}: polling for events`);
    const result = await pollAndStream({
      anthropicSessionId,
      lastEventId: currentLastEventId,
    });
    console.log(`[workflow] poll ${i}: done=${result.done}, lastEventId=${result.lastEventId}`);
    currentLastEventId = result.lastEventId;
    if (result.done) break;
  }
  return currentLastEventId;
}

// The main workflow function. This is the entry point that
// gets started when a new chat session is created.
export async function sessionWorkflow(input: {
  internalSessionId: string;
  anthropicSessionId: string;
  initialMessage: string;
}) {
  "use workflow";

  let lastEventId: string | null = null;

  // Process the first message directly — no hook needed.
  // Why? On Vercel, start() returns the run ID before the
  // workflow reaches the hook creation below. If the client
  // immediately called resume(), the hook wouldn't exist yet.
  // Passing the first message as input avoids this race condition.
  lastEventId = await processTurn(
    input.anthropicSessionId,
    input.initialMessage,
    lastEventId,
  );

  // Create a hook with a deterministic token based on the session ID.
  // The message API route uses this token to resume the workflow.
  const hook = messageHook.create({
    token: `msg:${input.internalSessionId}`,
  });

  // Wait for follow-up messages. Each resume() call delivers
  // the next { text } value to this loop. The workflow pauses
  // between turns and wakes up when messageHook.resume() is called.
  for await (const { text } of hook) {
    lastEventId = await processTurn(
      input.anthropicSessionId,
      text,
      lastEventId,
    );
  }
}
