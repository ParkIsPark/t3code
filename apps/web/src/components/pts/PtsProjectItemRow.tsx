import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PtsProjectItem } from "@t3tools/contracts/pts";
import { T, useGT, useMessages } from "gt-react";

import { cn } from "~/lib/utils";

import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { POST_KIND_DOTS, POST_KIND_LABELS } from "./ptsPresentation";

/** One decision, finding, or artifact kept on the project board. */
export function PtsProjectItemRow(props: {
  readonly item: PtsProjectItem;
  readonly onOpenSource: (threadId: ThreadId, seq: number) => void;
  /** Null when this device may not change the board. */
  readonly onUnpromote: ((threadId: ThreadId, seq: number) => void) | null;
}) {
  const { item, onOpenSource, onUnpromote } = props;
  const gt = useGT();
  const m = useMessages();
  const { sourceThreadId, sourceSeq } = item;
  const source =
    sourceThreadId === null || sourceSeq === null
      ? null
      : { threadId: sourceThreadId, seq: sourceSeq };
  const preview = item.body.trim();
  return (
    <li className="group/item flex items-start gap-3 border-b border-border/60 px-3 py-2 last:border-b-0 hover:bg-accent/50">
      <span className="flex h-5 w-18 shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
        <span aria-hidden className={cn("size-1.5 rounded-full", POST_KIND_DOTS[item.kind])} />
        {m(POST_KIND_LABELS[item.kind])}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm leading-5 wrap-anywhere text-foreground" dir="auto">
          {item.title}
        </p>
        {preview !== "" && preview !== item.title ? (
          <p className="mt-0.5 line-clamp-2 text-xs wrap-anywhere text-muted-foreground" dir="auto">
            {preview}
          </p>
        ) : null}
      </div>
      <span className="flex h-5 shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
        {source !== null && onUnpromote !== null ? (
          <span className="opacity-0 group-hover/item:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
            <Button
              variant="ghost-muted"
              size="micro"
              onClick={() => onUnpromote(source.threadId, source.seq)}
            >
              <T context="button: take a post off the project board">Unpromote</T>
            </Button>
          </span>
        ) : null}
        <RelativeTime timestamp={item.createdAt} />
        {source !== null ? (
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="micro"
                aria-label={gt`Open source post #${{ seq: source.seq }}`}
                onClick={() => onOpenSource(source.threadId, source.seq)}
              >
                <span className="tabular-nums">#{source.seq}</span>
              </Button>
            }
            label={<T>Open the source post</T>}
          />
        ) : null}
      </span>
    </li>
  );
}
