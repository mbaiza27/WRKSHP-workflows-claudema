"use client";

// Renders a single event from the agent's event stream.
// Maps Anthropic event types to simple UI elements.
export type TranscriptEvent = {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  occurredAt: string;
};

// Extracts text content from an agent.message event payload
function getMessageText(payload: Record<string, unknown>): string {
  const content = payload.content as Array<{ type: string; text?: string }> | undefined;
  if (!content) return "";
  return content
    .filter((block) => block.type === "text" && block.text)
    .map((block) => block.text)
    .join("");
}

export function EventRenderer({ event }: { event: TranscriptEvent }) {
  // User messages (including optimistic ones)
  if (event.type === "user.message") {
    const text = getMessageText(event.payload);
    return (
      <div className="flex justify-end mb-4">
        <div className="bg-blue-600 text-white rounded-2xl rounded-br-md px-4 py-2 max-w-[80%]">
          {text}
        </div>
      </div>
    );
  }

  // Agent text responses
  if (event.type === "agent.message") {
    const text = getMessageText(event.payload);
    if (!text) return null;
    return (
      <div className="flex justify-start mb-4">
        <div className="bg-gray-100 dark:bg-gray-800 rounded-2xl rounded-bl-md px-4 py-2 max-w-[80%] whitespace-pre-wrap">
          {text}
        </div>
      </div>
    );
  }

  // Agent using a tool — show a subtle indicator
  if (event.type === "agent.tool_use") {
    const name = (event.payload as { name?: string }).name ?? "tool";
    return (
      <div className="flex justify-start mb-2">
        <div className="text-xs text-gray-400 italic px-4">
          Using {name}...
        </div>
      </div>
    );
  }

  // Tool results — collapsed by default
  if (event.type === "agent.tool_result") {
    return (
      <div className="flex justify-start mb-2">
        <div className="text-xs text-gray-400 italic px-4">
          Tool completed
        </div>
      </div>
    );
  }

  // Status events (idle, terminated) — no UI needed
  return null;
}
