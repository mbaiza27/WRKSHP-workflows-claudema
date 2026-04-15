"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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

  // Auto-scroll to bottom when new events arrive
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [events]);

  // Connect to the SSE stream for a given workflow run.
  const connectToStream = useCallback((runId: string) => {
    eventSourceRef.current?.close();
    runIdRef.current = runId;

    const es = new EventSource(`/api/readable/${runId}`);
    eventSourceRef.current = es;
    setTailing(true);

    es.onmessage = (msg) => {
      const ev = JSON.parse(msg.data) as TranscriptEvent;

      // Deduplicate — events replay on reconnect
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

  // On mount, connect to the SSE stream.
  useEffect(() => {
    let cancelled = false;

    // If runId was passed via URL (initial session creation),
    // connect immediately. Otherwise fetch it (e.g. page refresh).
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

  // Send a follow-up message
  async function handleSend(text: string) {
    if (!text.trim()) return;
    setInput("");

    // Optimistic update — show the message immediately
    setEvents((prev) => [
      ...prev,
      {
        id: `optimistic-${Date.now()}`,
        type: "user.message",
        payload: { content: [{ type: "text", text }] },
        occurredAt: new Date().toISOString(),
      },
    ]);

    // Resume the workflow with the new message
    await fetch("/api/managed-agents/message", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, text }),
    });

    // Reconnect to the SSE stream — it closes between turns
    // when the workflow pauses at the hook
    if (runIdRef.current) {
      connectToStream(runIdRef.current);
    }
  }

  return (
    <div className="flex flex-col h-full max-w-2xl mx-auto">
      {/* Event list */}
      <div className="flex-1 overflow-y-auto p-4 space-y-1">
        {events.map((ev) => (
          <EventRenderer key={ev.id} event={ev} />
        ))}
        {tailing && (
          <div className="text-sm text-gray-400 animate-pulse px-4">
            Thinking...
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Input bar */}
      <form
        className="border-t p-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          handleSend(input);
        }}
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Send a message..."
          className="flex-1 rounded-lg border px-4 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-900 dark:border-gray-700"
        />
        <button
          type="submit"
          disabled={!input.trim()}
          className="bg-blue-600 text-white rounded-lg px-4 py-2 disabled:opacity-50 hover:bg-blue-700 transition-colors"
        >
          Send
        </button>
      </form>
    </div>
  );
}
