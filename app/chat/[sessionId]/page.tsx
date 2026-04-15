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
