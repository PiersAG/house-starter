// An AI reply on a page (app-business-core issue 1122): the same place and the same shape for
// an answer, a refusal, a limit and a fault, so a refusal reads as a reply and never as a
// broken page. The text is shown as plain text: no HTML, no link, no image from the AI's words
// is ever made live, so an answer cannot carry someone off to another site.

import type { AiReply } from "@/lib/ai/types";
import { cn } from "@/lib/utils";

export function AiReplyMessage({ reply, className }: { reply: AiReply; className?: string }) {
  return (
    <div
      role="status"
      data-ai-reply={reply.kind}
      className={cn(
        "whitespace-pre-wrap break-words rounded-md border border-border p-4 text-sm",
        reply.kind === "answer" ? "bg-card text-card-foreground" : "bg-muted text-muted-foreground",
        className,
      )}
    >
      {reply.text}
    </div>
  );
}
