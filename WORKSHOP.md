# Build a Claude Managed Agent on Vercel

A hands-on workshop for building a chat interface powered by [Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview) and [Vercel Workflows](https://vercel.com/docs/workflow).

**What you'll build:** A real-time chat app where Claude runs tools, browses the web, and streams responses back to you — all backed by a durable workflow that survives crashes and scales to zero between turns.

**Time:** ~45 minutes

---

## How to use this guide

This workshop is designed to be built **with a coding agent** (Claude Code, Cursor, etc.). Rather than copy-pasting every code block manually, use your agent to build each step:

1. **Go step by step.** Tell your agent to implement one step at a time (e.g., "Let's do Step 6 — create the database schema"). Review what it generates before moving on.
2. **Ask it to explain.** After each step, ask your agent to add comments explaining what each block of code does. Understanding the code is the point of the workshop — not just getting it running.
3. **Test as you go.** Run `pnpm dev` after completing the API routes (Step 9) and UI (Step 10) to verify things work before continuing.
4. **Use the troubleshooting sections.** Each step includes common pitfalls we hit while building this — they'll save you time.

The code blocks below are the **reference implementation**. Your agent may produce slightly different code and that's fine — what matters is the architecture and data flow.

---

## Prerequisites

- [Claude Code](https://docs.anthropic.com/en/docs/claude-code/overview) (or another coding agent like Cursor)
- A [Vercel](https://vercel.com) account
- An [Anthropic](https://console.anthropic.com) account **with credits loaded** (the Managed Agents API requires a funded account — check [Plans & Billing](https://console.anthropic.com/settings/plans))
- Node.js 20+ and pnpm
- A Managed Agent created in the [Anthropic console](https://console.anthropic.com) — note down the **Agent ID** and **Environment ID**

---

## Step 1: Create the project

```bash
pnpm create next-app@latest my-agent --typescript
cd my-agent
vercel link
```

## Step 2: Add a database

Install Neon Postgres from the Vercel Marketplace, then pull the provisioned `DATABASE_URL` into your local environment:

```bash
vercel integration add neon
vercel env pull
```

This creates a `.env.local` file with your `DATABASE_URL`.

## Step 3: Install dependencies

```bash
pnpm add @anthropic-ai/sdk better-auth drizzle-orm \
  @neondatabase/serverless workflow next-themes streamdown
pnpm add -D drizzle-kit @workflow/next dotenv
```

## Step 4: Configure Next.js for Workflows

Replace the contents of `next.config.ts` with:

```ts
// next.config.ts
import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";

const nextConfig: NextConfig = {};

export default withWorkflow(nextConfig);
```

The `withWorkflow` wrapper enables the `"use workflow"` and `"use step"` directives.

## Step 5: Set environment variables

Your `.env.local` already has `DATABASE_URL` from step 2. Add these:

```env
ANTHROPIC_API_KEY=sk-ant-...
ANTHROPIC_AGENT_ID=...
ANTHROPIC_ENVIRONMENT_ID=...
```

| Variable                   | Where to get it                                                                    |
| -------------------------- | ---------------------------------------------------------------------------------- |
| `ANTHROPIC_API_KEY`        | [platform.claude.com/settings/keys](https://platform.claude.com/settings/keys)     |
| `ANTHROPIC_AGENT_ID`       | [https://platform.claude.com/workspaces/default/agents](https://platform.claude.com/workspaces/default/agents) create a "New Agent" then get the Agent ID                             |
| `ANTHROPIC_ENVIRONMENT_ID` | [https://platform.claude.com/workspaces/default/environments](https://platform.claude.com/workspaces/default/environments)  "Add Environment" first then grab the environment ID                                                           |

## Step 6: Database schema

Create the database connection and schema.

```ts
// lib/db.ts
import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";

const sql = neon(process.env.DATABASE_URL!);
export const db = drizzle({ client: sql });
```

```ts
// lib/schema.ts
import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const managedAgentSession = pgTable(
  "managed_agent_session",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    anthropicSessionId: text("anthropic_session_id").notNull().unique(),
    title: text("title").notNull().default("New chat"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    agentId: text("agent_id").notNull(),
    environmentId: text("environment_id").notNull(),
    workflowRunId: text("workflow_run_id"),
  },
);
```

Create the Drizzle config. **Important:** Use `dotenv` to load `.env.local` explicitly — `drizzle-kit` does not load `.env.local` by default, only `.env`.

```ts
// drizzle.config.ts
import { config } from "dotenv";
import { defineConfig } from "drizzle-kit";

config({ path: ".env.local" });

export default defineConfig({
  out: "./drizzle",
  schema: "./lib/schema.ts",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL!,
  },
});
```

Push the schema to your database:

```bash
pnpm drizzle-kit push
```

> **Troubleshooting:** If you get `Either connection "url" or "host", "database" are required`, your `drizzle.config.ts` isn't loading `.env.local`. Make sure you have `config({ path: ".env.local" })` at the top — not `import "dotenv/config"`.

## Step 7: Connect to Anthropic

```ts
// lib/anthropic.ts
import Anthropic from "@anthropic-ai/sdk";

export function getAnthropic(): Anthropic {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY is not set");
  return new Anthropic({ apiKey: key });
}
```

```ts
// lib/managed-agents.ts
import { getAnthropic } from "./anthropic";

export async function createSession(vaultIds: string[]) {
  const client = getAnthropic();
  const agentId = process.env.ANTHROPIC_AGENT_ID!;
  const environmentId = process.env.ANTHROPIC_ENVIRONMENT_ID!;

  const session = await client.beta.sessions.create({
    agent: agentId,
    environment_id: environmentId,
    vault_ids: vaultIds,
  });

  return {
    anthropicSessionId: session.id,
    agentId: session.agent.id,
    environmentId: session.environment_id,
  };
}
```

Create a placeholder auth helper (we skip real auth in this workshop):

```ts
// lib/session.ts
export async function requireUserId(): Promise<
  { userId: string } | { error: Response }
> {
  return { userId: "dev-user" };
}
```

## Step 8: The durable workflow

This is the core of the integration. The workflow sends messages to the Anthropic agent, polls for events, and streams them to the client.

```ts
// app/workflows/tail-session.ts
import { defineHook, sleep, getWritable } from "workflow";
import { getAnthropic } from "@/lib/anthropic";

export type SessionEvent = {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  occurredAt: string;
};

export const messageHook = defineHook<{ text: string }>();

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

async function pollAndStream(input: {
  anthropicSessionId: string;
  lastEventId: string | null;
}): Promise<{ lastEventId: string | null; done: boolean }> {
  "use step";

  const client = getAnthropic();
  const writer = getWritable<SessionEvent>().getWriter();

  let done = false;
  let lastId = input.lastEventId;

  try {
    const page = await client.beta.sessions.events.list(
      input.anthropicSessionId,
      { limit: 100 },
    );

    let seenLast = input.lastEventId === null;
    for (const event of page.data) {
      if (!seenLast) {
        if (event.id === input.lastEventId) seenLast = true;
        continue;
      }

      await writer.write({
        id: event.id,
        type: event.type,
        payload: event as unknown as Record<string, unknown>,
        occurredAt: new Date().toISOString(),
      });
      lastId = event.id;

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

const MAX_POLLS_PER_TURN = 200;

async function processTurn(
  anthropicSessionId: string,
  text: string,
  lastEventId: string | null,
): Promise<string | null> {
  await sendMessage(anthropicSessionId, text);

  let currentLastEventId = lastEventId;
  for (let i = 0; i < MAX_POLLS_PER_TURN; i++) {
    await sleep("3s");
    const result = await pollAndStream({
      anthropicSessionId,
      lastEventId: currentLastEventId,
    });
    currentLastEventId = result.lastEventId;
    if (result.done) break;
  }
  return currentLastEventId;
}

export async function sessionWorkflow(input: {
  internalSessionId: string;
  anthropicSessionId: string;
  initialMessage: string;
}) {
  "use workflow";

  let lastEventId: string | null = null;

  // First message is baked into the workflow input to avoid
  // a race condition with the hook not being created yet
  lastEventId = await processTurn(
    input.anthropicSessionId,
    input.initialMessage,
    lastEventId,
  );

  const hook = messageHook.create({
    token: `msg:${input.internalSessionId}`,
  });

  for await (const { text } of hook) {
    lastEventId = await processTurn(
      input.anthropicSessionId,
      text,
      lastEventId,
    );
  }
}
```

**How it works:**

1. `sendMessage` — a `"use step"` function that forwards your text to Anthropic
2. `pollAndStream` — another step that fetches new events and writes them to the workflow's durable stream
3. `sleep("3s")` — releases the function instance between polls (no wasted compute)
4. `defineHook` + `for await` — pauses the workflow between turns, wakes on `messageHook.resume()`

## Step 9: API routes

### SSE endpoint — stream events to the browser

```ts
// app/api/readable/[runId]/route.ts
import { NextRequest } from "next/server";
import { eq, and } from "drizzle-orm";
import { getRun } from "workflow/api";
import { requireUserId } from "@/lib/session";
import { db } from "@/lib/db";
import { managedAgentSession } from "@/lib/schema";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ runId: string }> },
) {
  const authz = await requireUserId();
  if ("error" in authz) return authz.error;

  const { runId } = await params;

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

  const run = getRun(runId);
  const readable = run.getReadable();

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
```

### Create a session

```ts
// app/api/managed-agents/session/route.ts
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { start } from "workflow/api";
import { db } from "@/lib/db";
import { managedAgentSession } from "@/lib/schema";
import { createSession } from "@/lib/managed-agents";
import { requireUserId } from "@/lib/session";
import { sessionWorkflow } from "@/app/workflows/tail-session";

export async function POST(request: NextRequest) {
  const authz = await requireUserId();
  if ("error" in authz) return authz.error;

  const { text } = await request.json();
  if (!text?.trim()) {
    return NextResponse.json({ error: "text is required" }, { status: 400 });
  }

  const id = crypto.randomUUID();
  const title = text.length > 60 ? `${text.slice(0, 57)}...` : text;

  const anthropic = await createSession([]);

  const run = await start(sessionWorkflow, [
    {
      internalSessionId: id,
      anthropicSessionId: anthropic.anthropicSessionId,
      initialMessage: text.trim(),
    },
  ]);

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
```

### Send a follow-up message

```ts
// app/api/managed-agents/message/route.ts
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { managedAgentSession } from "@/lib/schema";
import { requireUserId } from "@/lib/session";
import { messageHook } from "@/app/workflows/tail-session";

export async function POST(request: Request) {
  const authz = await requireUserId();
  if ("error" in authz) return authz.error;

  const { sessionId, text } = await request.json();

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

  await db
    .update(managedAgentSession)
    .set({ updatedAt: new Date() })
    .where(eq(managedAgentSession.id, sessionId));

  await messageHook.resume(`msg:${sessionId}`, { text });

  return NextResponse.json({ ok: true });
}
```

### Transcript lookup (for page refresh)

```ts
// app/api/managed-agents/transcript/route.ts
import { NextRequest, NextResponse } from "next/server";
import { eq, and } from "drizzle-orm";
import { db } from "@/lib/db";
import { managedAgentSession } from "@/lib/schema";
import { requireUserId } from "@/lib/session";

export async function GET(request: NextRequest) {
  const authz = await requireUserId();
  if ("error" in authz) return authz.error;

  const sessionId = request.nextUrl.searchParams.get("sessionId");
  if (!sessionId) {
    return NextResponse.json({ error: "sessionId required" }, { status: 400 });
  }

  const [row] = await db
    .select({ workflowRunId: managedAgentSession.workflowRunId })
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

  return NextResponse.json({ workflowRunId: row.workflowRunId });
}
```

## Step 10: Set up the UI

Initialize shadcn/ui and add components:

```bash
pnpm dlx shadcn@latest init -d
pnpm dlx shadcn@latest add collapsible
pnpm add lucide-react
```

### UI conventions

Before building the UI, give your coding agent the [UI conventions doc](https://github.com/vercel-labs/claude-managed-agents-starter/blob/main/docs/UI_CONVENTIONS.md) as context. This ensures consistent, polished results:

```
Give this to your agent:
https://github.com/vercel-labs/claude-managed-agents-starter/blob/main/docs/UI_CONVENTIONS.md
```

Key rules from the conventions:
- **Dark mode by default** via `next-themes` (`defaultTheme="dark"`)
- **User messages**: dark pill-shaped bubbles, right-aligned
- **Agent messages**: plain text, left-aligned
- **Tool calls**: collapsible sections with monospace payload
- **Composer**: backdrop-blur bar pinned to the bottom
- **Styling**: use shadcn/ui tokens (`text-foreground`, `bg-muted`, `ring-border`), `lucide-react` for icons
- **Home page heading**: "What do you want Claude to do?" with auto-growing textarea

Tell your agent something like: *"Use these UI conventions to build the chat panel, event renderer, home page, and layout. Add comments explaining each component."*

### Update the layout for dark mode

```tsx
// app/layout.tsx
import type { Metadata } from "next";
import { ThemeProvider } from "next-themes";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Claude Agent",
  description: "Claude Managed Agent on Vercel",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="min-h-full flex flex-col bg-background text-foreground">
        <ThemeProvider attribute="class" defaultTheme="dark">
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
```

### Event renderer

```tsx
// components/chat/event-renderer.tsx
"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";

export type TranscriptEvent = {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  occurredAt: string;
};

function getMessageText(payload: Record<string, unknown>): string {
  const content = payload.content as
    | Array<{ type: string; text?: string }>
    | undefined;
  if (!content) return "";
  return content
    .filter((block) => block.type === "text" && block.text)
    .map((block) => block.text)
    .join("");
}

export function EventRenderer({ event }: { event: TranscriptEvent }) {
  if (event.type === "user.message") {
    const text = getMessageText(event.payload);
    return (
      <div className="flex justify-end mb-3">
        <div className="bg-secondary text-secondary-foreground rounded-2xl rounded-br-sm px-4 py-2.5 max-w-[80%] text-sm">
          {text}
        </div>
      </div>
    );
  }

  if (event.type === "agent.message") {
    const text = getMessageText(event.payload);
    if (!text) return null;
    return (
      <div className="flex justify-start mb-3">
        <div className="text-foreground max-w-[80%] text-sm whitespace-pre-wrap leading-relaxed">
          {text}
        </div>
      </div>
    );
  }

  if (event.type === "agent.tool_use") {
    const name = (event.payload as { name?: string }).name ?? "tool";
    const input = (event.payload as { input?: unknown }).input;
    return <ToolCallRenderer name={name} input={input} />;
  }

  if (event.type === "agent.tool_result") {
    return (
      <div className="flex justify-start mb-2">
        <span className="text-xs text-muted-foreground font-mono px-1">
          Tool completed
        </span>
      </div>
    );
  }

  if (event.type === "session.error") {
    const error = (event.payload as { error?: { message?: string } }).error;
    return (
      <div className="flex justify-start mb-3">
        <div className="text-sm text-destructive bg-destructive/10 rounded-lg px-4 py-2.5 max-w-[80%]">
          {error?.message ?? "An unknown error occurred"}
        </div>
      </div>
    );
  }

  return null;
}

function ToolCallRenderer({ name, input }: { name: string; input: unknown }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="flex justify-start mb-2">
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer px-1 py-0.5 rounded-md hover:bg-muted/50">
          <ChevronRight
            className={`h-3 w-3 transition-transform ${open ? "rotate-90" : ""}`}
          />
          <span className="font-mono">{name}</span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          {input && (
            <pre className="mt-1 ml-5 text-xs text-muted-foreground font-mono bg-muted/50 rounded-md p-2 overflow-x-auto max-w-[80%]">
              {JSON.stringify(input, null, 2)}
            </pre>
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
```

### Chat panel

```tsx
// components/chat/chat-panel.tsx
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Send, Loader2 } from "lucide-react";
import { EventRenderer, type TranscriptEvent } from "./event-renderer";

export function ChatPanel({
  sessionId,
  runId: initialRunId,
}: {
  sessionId: string;
  runId?: string;
}) {
  const [events, setEvents] = useState<TranscriptEvent[]>([]);
  const [tailing, setTailing] = useState(false);
  const [input, setInput] = useState("");
  const eventSourceRef = useRef<EventSource | null>(null);
  const seenIdsRef = useRef(new Set<string>());
  const runIdRef = useRef<string | null>(initialRunId ?? null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [events]);

  const connectToStream = useCallback((runId: string) => {
    eventSourceRef.current?.close();
    runIdRef.current = runId;

    const es = new EventSource(`/api/readable/${runId}`);
    eventSourceRef.current = es;
    setTailing(true);

    es.onmessage = (msg) => {
      const ev = JSON.parse(msg.data) as TranscriptEvent;
      if (seenIdsRef.current.has(ev.id)) return;
      seenIdsRef.current.add(ev.id);
      setEvents((prev) => {
        if (prev.some((e) => e.id === ev.id)) return prev;
        return [...prev, ev];
      });
    };

    es.onerror = () => {
      es.close();
      eventSourceRef.current = null;
      setTailing(false);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    if (runIdRef.current) {
      connectToStream(runIdRef.current);
    } else {
      (async () => {
        const res = await fetch(
          `/api/managed-agents/transcript?sessionId=${sessionId}`,
        );
        const data = await res.json();
        if (cancelled) return;
        if (data.workflowRunId) {
          connectToStream(data.workflowRunId);
        }
      })();
    }

    return () => {
      cancelled = true;
      eventSourceRef.current?.close();
    };
  }, [sessionId, connectToStream]);

  async function handleSend(text: string) {
    if (!text.trim()) return;
    setInput("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";

    setEvents((prev) => [
      ...prev,
      {
        id: `optimistic-${Date.now()}`,
        type: "user.message",
        payload: { content: [{ type: "text", text }] },
        occurredAt: new Date().toISOString(),
      },
    ]);

    await fetch("/api/managed-agents/message", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, text }),
    });

    if (runIdRef.current) connectToStream(runIdRef.current);
  }

  function handleInput(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setInput(e.target.value);
    const el = e.target;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-2xl mx-auto px-4 py-6 space-y-1">
          {events.map((ev) => (
            <EventRenderer key={ev.id} event={ev} />
          ))}
          {tailing && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Thinking...
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      <div className="sticky bottom-0 border-t border-border bg-background/80 backdrop-blur-xl">
        <form
          className="max-w-2xl mx-auto px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            handleSend(input);
          }}
        >
          <div className="relative ring-1 ring-border rounded-lg bg-muted/50 focus-within:ring-2 focus-within:ring-ring transition-colors">
            <textarea
              ref={textareaRef}
              value={input}
              onChange={handleInput}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend(input);
                }
              }}
              placeholder="Send a message..."
              rows={1}
              className="w-full resize-none bg-transparent px-4 pt-3 pb-10 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none font-sans"
            />
            <div className="absolute bottom-2.5 right-2.5">
              <button
                type="submit"
                disabled={!input.trim()}
                className="flex items-center justify-center rounded-md bg-primary text-primary-foreground h-7 w-7 disabled:opacity-30 hover:bg-primary/90 transition-colors"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
```

### Home page

```tsx
// app/page.tsx
"use client";

import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { Send } from "lucide-react";

export default function Home() {
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const router = useRouter();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!input.trim() || loading) return;

    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/managed-agents/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: input.trim() }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? `Request failed (${res.status})`);
      }
      const data = await res.json();
      router.push(`/chat/${data.id}?runId=${data.runId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setLoading(false);
    }
  }

  function handleInput(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setInput(e.target.value);
    const el = e.target;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }

  return (
    <div className="flex flex-1 items-center justify-center px-4">
      <div className="w-full max-w-xl space-y-6">
        <h1 className="text-2xl font-semibold text-center text-foreground">
          What do you want Claude to do?
        </h1>

        <form onSubmit={handleSubmit} className="relative">
          <div className="ring-1 ring-border rounded-lg bg-muted/50 focus-within:ring-2 focus-within:ring-ring transition-colors">
            <textarea
              ref={textareaRef}
              value={input}
              onChange={handleInput}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit(e);
                }
              }}
              placeholder="Ask anything..."
              rows={1}
              className="w-full resize-none bg-transparent px-4 pt-3 pb-12 text-foreground placeholder:text-muted-foreground focus:outline-none font-sans"
              autoFocus
            />
            <div className="absolute bottom-3 right-3">
              <button
                type="submit"
                disabled={!input.trim() || loading}
                className="flex items-center justify-center rounded-md bg-primary text-primary-foreground h-8 w-8 disabled:opacity-30 hover:bg-primary/90 transition-colors"
              >
                <Send className="h-4 w-4" />
              </button>
            </div>
          </div>
        </form>

        {error && (
          <p className="text-destructive text-sm text-center">{error}</p>
        )}

        <p className="text-sm text-muted-foreground text-center">
          Powered by Claude Managed Agents
        </p>
      </div>
    </div>
  );
}
```

### Chat page

```tsx
// app/chat/[sessionId]/page.tsx
import { ChatPanel } from "@/components/chat/chat-panel";

export default async function ChatPage({
  params,
  searchParams,
}: {
  params: Promise<{ sessionId: string }>;
  searchParams: Promise<{ runId?: string }>;
}) {
  const { sessionId } = await params;
  const { runId } = await searchParams;

  return (
    <div className="flex flex-col flex-1">
      <ChatPanel sessionId={sessionId} runId={runId} />
    </div>
  );
}
```

## Step 11: Run it

```bash
pnpm dev
```

Open http://localhost:3000, type a message, and hit send. You should see:

1. The page navigates to `/chat/{id}`
2. A "Thinking..." spinner appears
3. The agent's response streams in
4. You can send follow-up messages in the same session

### Debugging

```bash
# Check workflow health
npx workflow health

# See all workflow runs
npx workflow inspect runs

# Inspect a specific run
npx workflow inspect run <run_id>

# Visual dashboard
npx workflow web
```

> **Troubleshooting: "Thinking..." hangs forever**
>
> Check the terminal output for errors. Common causes:
> - **`ANTHROPIC_API_KEY is not set`** — add it to `.env.local` and restart the dev server
> - **Billing error** — your Anthropic account needs credits. Check [Plans & Billing](https://console.anthropic.com/settings/plans)
> - **No `GET /api/readable/...` in logs** — the SSE stream didn't connect. Make sure the `runId` is passed via the URL query param

---

## How it all fits together

```
Browser                          Next.js                        Anthropic
  │                                │                               │
  │ POST /api/session              │                               │
  │ ──────────────────────────────>│                               │
  │                                │  sessions.create()            │
  │                                │ ─────────────────────────────>│
  │                                │                               │
  │                                │  start(sessionWorkflow)       │
  │                                │  (workflow begins)            │
  │                                │                               │
  │  { id, runId }                 │                               │
  │ <──────────────────────────────│                               │
  │                                │                               │
  │ GET /api/readable/{runId}      │  "use step" sendMessage()     │
  │ ──────────────────────────────>│ ─────────────────────────────>│
  │  (SSE connection opens)        │                               │
  │                                │  sleep("3s")                  │
  │                                │  (function released)          │
  │                                │                               │
  │                                │  "use step" pollAndStream()   │
  │                                │ ─────────────────────────────>│
  │                                │  (fetches events)             │
  │                                │                               │
  │  data: { agent.message ... }   │  writer.write(event)          │
  │ <──────────────────────────────│  (durable stream + SSE)       │
  │                                │                               │
  │                                │  session.status_idle          │
  │                                │  (turn complete)              │
  │                                │                               │
  │                                │  hook.create()                │
  │                                │  (workflow pauses)            │
  │                                │                               │
  │ POST /api/message              │                               │
  │ ──────────────────────────────>│  messageHook.resume()         │
  │                                │  (workflow wakes up)          │
  │                                │  ... next turn ...            │
```

---

## Bonus: Next steps

- **Auth**: Add [Sign in with Vercel](https://vercel.com/docs/sign-in-with-vercel/getting-started) + better-auth to replace the placeholder `requireUserId()`
- **Credential vaults & MCP**: Give the agent access to GitHub, Notion, Slack via per-user [credential vaults](https://platform.claude.com/docs/en/managed-agents/vaults)
- **Deploy**: Push to GitHub and deploy via Vercel — the workflow runs on Vercel's infrastructure automatically

See the [full guide](https://vercel.com/docs/guides/claude-managed-agents) and [starter repo](https://github.com/vercel-labs/claude-managed-agents-starter) for the complete implementation.
