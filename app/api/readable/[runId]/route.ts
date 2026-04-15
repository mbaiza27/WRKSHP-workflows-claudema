import { NextRequest } from "next/server";
import { eq, and } from "drizzle-orm";
import { getRun } from "workflow/api";
import { requireUserId } from "@/lib/session";
import { db } from "@/lib/db";
import { managedAgentSession } from "@/lib/schema";

// SSE endpoint that streams workflow events to the client.
// getRun().getReadable() replays all events from the beginning,
// then keeps the connection open for new ones. On page refresh,
// the client reconnects and gets full history automatically.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ runId: string }> },
) {
  const authz = await requireUserId();
  if ("error" in authz) return authz.error;

  const { runId } = await params;

  // Verify the user owns this session before streaming events
  const [row] = await db
    .select({ id: managedAgentSession.id })
    .from(managedAgentSession)
    .where(
      and(
        eq(managedAgentSession.workflowRunId, runId),
        eq(managedAgentSession.userId, authz.userId),
      ),
    )
    .limit(1);

  if (!row) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  // Get the workflow run's durable readable stream.
  // This replays all past events, then stays open for new ones.
  const run = getRun(runId);
  const readable = run.getReadable();

  // Transform each chunk into SSE "data:" lines
  const encoder = new TextEncoder();
  const sseStream = readable.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`),
        );
      },
    }),
  );

  return new Response(sseStream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
