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

  // Auto-scroll to bottom when new events arrive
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

    // Reset textarea height
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }

    // Optimistic update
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

    if (runIdRef.current) {
      connectToStream(runIdRef.current);
    }
  }

  // Auto-grow textarea
  function handleInput(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setInput(e.target.value);
    const el = e.target;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }

  return (
    <div className="flex flex-col h-full">
      {/* Scrollable transcript */}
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

      {/* Sticky composer with backdrop blur */}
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
