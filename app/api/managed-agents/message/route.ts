import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { managedAgentSession } from "@/lib/schema";
import { requireUserId } from "@/lib/session";
import { messageHook } from "@/app/workflows/tail-session";

// Sends a follow-up message in an existing chat session.
// Instead of starting a new workflow, it resumes the existing
// one by calling messageHook.resume() with the deterministic
// token "msg:{sessionId}". The workflow wakes up, processes
// the turn, then pauses again at the hook.
export async function POST(request: Request) {
  const authz = await requireUserId();
  if ("error" in authz) return authz.error;

  const { sessionId, text } = await request.json();

  // Verify the user owns this session
  const [row] = await db
    .select()
    .from(managedAgentSession)
    .where(
      and(
        eq(managedAgentSession.id, sessionId),
        eq(managedAgentSession.userId, authz.userId),
      ),
    )
    .limit(1);

  if (!row) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Update the session's timestamp so it sorts to the top
  await db
    .update(managedAgentSession)
    .set({ updatedAt: new Date() })
    .where(eq(managedAgentSession.id, sessionId));

  // Resume the workflow — this wakes it from the hook pause
  // and delivers the new message text to the for-await loop
  await messageHook.resume(`msg:${sessionId}`, { text });

  return NextResponse.json({ ok: true });
}
