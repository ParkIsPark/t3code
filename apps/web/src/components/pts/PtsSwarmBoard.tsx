import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PtsBoardPost } from "@t3tools/contracts/pts";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";

import { usePtsUiStore } from "../../ptsUiStore";
import { ptsProjectItemsAtom } from "../../state/pts";
import { useEnvironmentQueryData } from "../../state/query";
import { RelativeTime } from "../RelativeTime";
import { Button, InlineButton } from "../ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { Toggle } from "../ui/toggle";
import { isPromotableKind, POST_KIND_DOTS, POST_KIND_LABELS, postText } from "./ptsPresentation";
import { usePtsPromotion } from "./usePtsActions";

const EVERYONE = "";
const LONG_POST_LENGTH = 700;

const uniqueHandles = (handles: readonly string[]) => [...new Set(handles)];

export function PtsSwarmBoard(props: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId | null;
  readonly posts: readonly PtsBoardPost[];
  readonly showKorean: boolean;
}) {
  const { threadRef, projectId, posts, showKorean } = props;
  const { environmentId, threadId } = threadRef;
  const gt = useGT();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [from, setFrom] = useState(EVERYONE);
  const [to, setTo] = useState(EVERYONE);
  const [follow, setFollow] = useState(true);
  const highlight = usePtsUiStore((state) =>
    state.highlightSeq?.threadId === threadId ? state.highlightSeq : null,
  );
  const settleHighlight = usePtsUiStore((state) => state.settleHighlight);
  const [seenNonce, setSeenNonce] = useState<number | null>(null);
  if (highlight !== null && highlight.nonce !== seenNonce) {
    // A filter could hide the requested post, and following would scroll away from it.
    setSeenNonce(highlight.nonce);
    setFrom(EVERYONE);
    setTo(EVERYONE);
    setFollow(false);
  }
  const items = useEnvironmentQueryData(
    projectId === null ? null : ptsProjectItemsAtom(environmentId, projectId),
  );
  const promotedSeqs = new Set(
    items?.flatMap((item) =>
      item.sourceThreadId === threadId && item.sourceSeq !== null ? [item.sourceSeq] : [],
    ),
  );
  const { canPromote, promote, unpromote } = usePtsPromotion(environmentId);

  const authors = uniqueHandles(posts.map((post) => post.fromHandle));
  const recipients = uniqueHandles(posts.flatMap((post) => post.toHandles));
  const shown = posts.filter(
    (post) =>
      (from === EVERYONE || post.fromHandle === from) &&
      (to === EVERYONE || post.toHandles.includes(to)),
  );
  const lastShownSeq = shown.at(-1)?.seq ?? 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the scroll position on the newest post while following
  useEffect(() => {
    const scroller = scrollRef.current;
    if (follow && scroller !== null && lastShownSeq > 0) scroller.scrollTop = scroller.scrollHeight;
  }, [follow, lastShownSeq]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the DOM to a post another view asked for, then marks the request handled
  useEffect(() => {
    if (highlight === null) return;
    const post = scrollRef.current?.querySelector<HTMLElement>(
      `[data-board-seq="${highlight.seq}"]`,
    );
    if (post) {
      const reduceMotion = post.ownerDocument.defaultView?.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      post.scrollIntoView({ block: "center", behavior: reduceMotion ? "auto" : "smooth" });
      post.animate(
        [
          { backgroundColor: "color-mix(in oklab, var(--primary) 14%, transparent)" },
          { backgroundColor: "color-mix(in oklab, var(--primary) 14%, transparent)", offset: 0.5 },
          { backgroundColor: "transparent" },
        ],
        { duration: 1800, easing: "ease-out" },
      );
    }
    settleHighlight(highlight.nonce);
  }, [highlight, settleHighlight]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-border/60 px-2 pb-1.5">
        <div className="flex items-center gap-1">
          <HandleFilter
            label={gt({ context: "board filter: who wrote the post" })`From`}
            handles={authors}
            value={from}
            onChange={setFrom}
          />
          <HandleFilter
            label={gt({ context: "board filter: who the post mentions" })`To`}
            handles={recipients}
            value={to}
            onChange={setTo}
          />
          <span className="min-w-0 flex-1" />
          <Toggle variant="ghost" size="compact" pressed={follow} onPressedChange={setFollow}>
            <span className="px-1">
              <T context="toggle: keep scrolling to the newest post">Follow</T>
            </span>
          </Toggle>
        </div>
        <div className="flex gap-1 overflow-x-auto pt-1" role="group" aria-label={gt`Participants`}>
          {authors.map((handle) => (
            <Toggle
              key={handle}
              variant="ghost"
              size="xs"
              pressed={from === handle}
              onPressedChange={(pressed) => setFrom(pressed ? handle : EVERYONE)}
            >
              <span className="px-1 text-2xs" dir="ltr">
                @{handle}
              </span>
              <span className="pr-1 text-2xs text-muted-foreground tabular-nums">
                {posts.filter((post) => post.fromHandle === handle).length}
              </span>
            </Toggle>
          ))}
        </div>
      </div>
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto"
        onWheel={(event) => {
          if (event.deltaY < 0) setFollow(false);
        }}
        onTouchMove={() => setFollow(false)}
      >
        {shown.length === 0 ? (
          <p className="px-3 py-4 text-xs text-muted-foreground">
            <T>No posts match these filters.</T>
          </p>
        ) : (
          shown.map((post) => (
            <BoardPost
              key={post.seq}
              post={post}
              showKorean={showKorean}
              promoted={promotedSeqs.has(post.seq)}
              onPromote={canPromote ? () => void promote(threadId, post.seq) : null}
              onUnpromote={canPromote ? () => void unpromote(threadId, post.seq) : null}
            />
          ))
        )}
      </div>
    </div>
  );
}

function HandleFilter(props: {
  readonly label: string;
  readonly handles: readonly string[];
  readonly value: string;
  readonly onChange: (handle: string) => void;
}) {
  const { label, value } = props;
  return (
    <Menu>
      <MenuTrigger render={<Button variant="ghost-muted" size="xs" />}>
        <span>{label}</span>
        <span className="max-w-24 truncate text-foreground" dir="ltr">
          {value === EVERYONE ? (
            <T context="board filter: every participant">Anyone</T>
          ) : (
            `@${value}`
          )}
        </span>
        <ChevronDownIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuRadioGroup value={value} onValueChange={(next: string) => props.onChange(next)}>
          <MenuRadioItem value={EVERYONE}>
            <T context="board filter: every participant">Anyone</T>
          </MenuRadioItem>
          {props.handles.map((handle) => (
            <MenuRadioItem key={handle} value={handle}>
              @{handle}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function BoardPost(props: {
  readonly post: PtsBoardPost;
  readonly showKorean: boolean;
  readonly promoted: boolean;
  readonly onPromote: (() => void) | null;
  readonly onUnpromote: (() => void) | null;
}) {
  const { post, promoted } = props;
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const text = postText(post, props.showKorean);
  const long = text.length > LONG_POST_LENGTH;
  const act = promoted ? props.onUnpromote : props.onPromote;
  return (
    <article
      data-board-seq={post.seq}
      className="group/post border-b border-border px-3 py-2.5 last:border-b-0"
    >
      <header className="flex h-5 items-center gap-1.5 text-2xs text-muted-foreground">
        <span
          aria-hidden
          className={cn("size-1.5 shrink-0 rounded-full", POST_KIND_DOTS[post.kind])}
        />
        <span className="shrink-0">{m(POST_KIND_LABELS[post.kind])}</span>
        <span className="min-w-0 truncate" dir="ltr">
          <span className="font-medium text-foreground">@{post.fromHandle}</span>
          {post.toHandles.length > 0
            ? ` → ${post.toHandles.map((handle) => `@${handle}`).join(", ")}`
            : null}
        </span>
        <span className="min-w-0 flex-1" />
        {isPromotableKind(post.kind) && act !== null ? (
          <span
            className={cn(
              "shrink-0",
              !promoted &&
                "opacity-0 group-hover/post:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100",
            )}
          >
            <Button variant="ghost-muted" size="micro" onClick={act}>
              {promoted ? (
                <T context="button: take a post off the project board">Unpromote</T>
              ) : (
                <T context="button: add a post to the project board">Promote</T>
              )}
            </Button>
          </span>
        ) : null}
        <span className="shrink-0">
          <RelativeTime timestamp={post.createdAt} />
        </span>
        <span className="shrink-0 tabular-nums">#{post.seq}</span>
      </header>
      <p
        className={cn(
          "mt-1 text-sm wrap-anywhere whitespace-pre-wrap text-foreground",
          long && !expanded && "line-clamp-6",
        )}
        dir="auto"
      >
        {text}
      </p>
      {long ? (
        <InlineButton
          tone="muted"
          className="mt-1"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <span className="text-2xs">{expanded ? <T>Show less</T> : <T>Show more</T>}</span>
        </InlineButton>
      ) : null}
    </article>
  );
}
