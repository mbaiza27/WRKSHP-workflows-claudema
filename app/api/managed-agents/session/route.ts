import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { start } from "workflow/api";
import { db } from "@/lib/db";
import { managedAgentSession } from "@/lib/schema";
import { createSession } from "@/lib/managed-agents";
import { requireUserId } from "@/lib/session";
import { sessionWorkflow } from "@/app/workflows/tail-session";

// Creates a new chat session:
// 1. Creates an Anthropic managed agent session
// 2. Starts a durable workflow that polls for agent events
// 3. Saves session metadata to the database
// Returns the session ID and workflow run ID so the client
// can connect to the SSE stream.
export async function POST(request: NextRequest) {
  const authz = await requireUserId();
  if ("error" in authz) return authz.error;

  const { text } = await request.json();
  if (!text?.trim()) {
    return NextResponse.json({ error: "text is required" }, { status: 400 });
  }

  const id = crypto.randomUUID();
  const title = text.length > 60 ? `${text.slice(0, 57)}...` : text;

  // Create the Anthropic session.
  // Pass empty vault IDs for now — the vault/MCP section of
  // the guide covers per-user credential integration later.
  const anthropic = await createSession([]);

  // Start the durable workflow with the first message baked in.
  // The workflow begins processing immediately — no separate
  // message send needed for the initial turn.
  const run = await start(sessionWorkflow, [
    {
      internalSessionId: id,
      anthropicSessionId: anthropic.anthropicSessionId,
      initialMessage: text.trim(),
    },
  ]);

  // Save session metadata to the database.
  // Agent events live in the workflow run, not here.
  await db.insert(managedAgentSession).values({
    id,
    userId: authz.userId,
    anthropicSessionId: anthropic.anthropicSessionId,
    title,
    agentId: anthropic.agentId,
    environmentId: anthropic.environmentId,
    workflowRunId: run.runId,
  });

  return NextResponse.json({ id, runId: run.runId });
}
