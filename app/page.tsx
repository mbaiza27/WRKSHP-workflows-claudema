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

  // Auto-grow textarea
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
