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

// Extracts text content from a message event payload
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
  // User messages — dark pill bubbles, right-aligned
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

  // Agent text responses — plain text, left-aligned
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

  // Tool calls — collapsible with monospace payload
  if (event.type === "agent.tool_use") {
    const name = (event.payload as { name?: string }).name ?? "tool";
    const input = (event.payload as { input?: unknown }).input;
    return <ToolCallRenderer name={name} input={input} />;
  }

  // Tool results — collapsible
  if (event.type === "agent.tool_result") {
    return (
      <div className="flex justify-start mb-2">
        <span className="text-xs text-muted-foreground font-mono px-1">
          Tool completed
        </span>
      </div>
    );
  }

  // Session errors — show prominently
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

function ToolCallRenderer({
  name,
  input,
}: {
  name: string;
  input: unknown;
}) {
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
