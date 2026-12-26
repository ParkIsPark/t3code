import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PtsBoardPost } from "@t3tools/contracts/pts";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { ArrowUpRightIcon, ChevronRightIcon, GitBranchIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  isPromotableKind,
  type LiveWorker,
  POST_KIND_DOTS,
  POST_KIND_LABELS,
  postText,
} from "./ptsPresentation";
import { PtsWorkerStatus } from "./PtsWorkerStatus";

const LATEST_RESULTS = 6;
const LATEST_WORKER_POSTS = 3;

const isFinished = ({ status }: LiveWorker) => status === "done" || status === "retired";

interface OverviewProps {
  readonly workers: readonly LiveWorker[];
  readonly posts: readonly PtsBoardPost[];
  readonly showKorean: boolean;
  readonly onSelectSeq: (seq: number) => void;
  readonly onOpenWorker: (childThreadId: ThreadId) => void;
}

export function PtsSwarmOverview(props: OverviewProps) {
  const { workers, posts } = props;
  const gt = useGT();
  const total = workers.length;
  const finished = workers.filter(isFinished).length;
  const working = workers.filter(({ status }) => status === "working").length;
  const waiting = workers.filter(({ status }) => status === "waiting").length;
  const share = total === 0 ? 0 : Math.round((finished / total) * 100);
  const groups = new Set(workers.flatMap((worker) => worker.group ?? []));
  const ungrouped = workers.filter((worker) => worker.group === null);
  const results = posts.filter((post) => isPromotableKind(post.kind)).slice(-LATEST_RESULTS);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <section className="border-b border-border/60 px-3 pt-2 pb-3">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm font-medium text-foreground tabular-nums">
            {gt`${plural(
              { count: total },
              {
                one: part`${{ finished }} of ${{ count: total }} worker finished`,
                other: part`${{ finished }} of ${{ count: total }} workers finished`,
              },
            )}`}
          </p>
          <p className="shrink-0 text-2xs text-muted-foreground tabular-nums">
            {gt`${{ working }} working · ${{ waiting }} waiting`}
          </p>
        </div>
        <div
          role="progressbar"
          aria-label={gt`Workers finished`}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={finished}
          className="mt-2 h-1 overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-300 motion-reduce:transition-none"
            style={{ width: `${share}%` }}
          />
        </div>
      </section>
      {[...groups].map((name) => (
        <WorkerGroup
          key={name}
          {...props}
          name={name}
          members={workers.filter((worker) => worker.group === name)}
        />
      ))}
      {ungrouped.map((worker) => (
        <WorkerRow key={worker.handle} {...props} worker={worker} />
      ))}
      {results.length > 0 ? (
        <section>
          <h3 className="px-3 pt-4 pb-1 text-2xs font-medium text-muted-foreground">
            <T>Latest results</T>
          </h3>
          <PostLinks {...props} posts={results.toReversed()} />
        </section>
      ) : null}
    </div>
  );
}

const rowButtonClassName =
  "flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function WorkerGroup(
  props: OverviewProps & { readonly name: string; readonly members: readonly LiveWorker[] },
) {
  const { name, members } = props;
  const [open, setOpen] = useState(true);
  const finished = members.filter(isFinished).length;
  return (
    <section>
      <div className="flex border-b border-border/60">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cn(rowButtonClassName, "h-8 px-3 hover:bg-accent/50")}
        >
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-90",
            )}
          />
          <span className="min-w-0 flex-1 truncate text-xs font-medium" dir="auto">
            {name}
          </span>
          <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
            {finished}/{members.length}
          </span>
        </button>
      </div>
      {open
        ? members.map((worker) => (
            <WorkerRow key={worker.handle} {...props} worker={worker} nested />
          ))
        : null}
    </section>
  );
}

function WorkerRow(
  props: OverviewProps & { readonly worker: LiveWorker; readonly nested?: boolean },
) {
  const { worker, nested = false } = props;
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const own = props.posts.filter((post) => post.fromHandle === worker.handle);
  const results = own.filter((post) => isPromotableKind(post.kind));
  const latest = (results.length > 0 ? results : own).slice(-LATEST_WORKER_POSTS).toReversed();
  return (
    <div className="group/worker border-b border-border/60">
      <div className="flex items-center hover:bg-accent/50">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cn(rowButtonClassName, "h-9 pr-1", nested ? "pl-6" : "pl-3")}
        >
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-90",
            )}
          />
          <span className="min-w-0 truncate text-xs text-foreground" dir="ltr">
            @{worker.handle}
          </span>
          {worker.worktreeName !== null ? (
            <span className="inline-flex min-w-0 items-center gap-1 text-2xs text-muted-foreground">
              <GitBranchIcon aria-hidden className="size-3 shrink-0" />
              <span className="truncate" dir="ltr">
                {worker.worktreeName}
              </span>
            </span>
          ) : null}
          <span className="min-w-0 flex-1" />
          <PtsWorkerStatus status={worker.status} />
          <span className="w-14 shrink-0 text-right text-2xs text-muted-foreground tabular-nums">
            {gt`${plural(
              { count: worker.postCount },
              {
                one: part`${{ count: worker.postCount }} post`,
                other: part`${{ count: worker.postCount }} posts`,
              },
            )}`}
          </span>
        </button>
        <span className="flex shrink-0 pr-2 opacity-0 group-hover/worker:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`Open thread of ${{ handle: worker.handle }}`}
                onClick={() => props.onOpenWorker(worker.childThreadId)}
              >
                <ArrowUpRightIcon />
              </Button>
            }
            label={
              <T>
                Open thread of <Var>{worker.handle}</Var>
              </T>
            }
          />
        </span>
      </div>
      {open ? (
        latest.length > 0 ? (
          <PostLinks {...props} posts={latest} nested />
        ) : (
          <p className="pb-2 pl-9 text-2xs text-muted-foreground">
            <T>No posts yet</T>
          </p>
        )
      ) : null}
    </div>
  );
}

function PostLinks(props: OverviewProps & { readonly nested?: boolean }) {
  const m = useMessages();
  return (
    <ul className="m-0 list-none p-0 pb-1">
      {props.posts.map((post) => (
        <li key={post.seq}>
          <button
            type="button"
            onClick={() => props.onSelectSeq(post.seq)}
            className={cn(
              "flex w-full cursor-pointer items-baseline gap-2 py-1.5 pr-3 text-left hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              props.nested ? "pl-9" : "pl-3",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 -translate-y-0.5 rounded-full",
                POST_KIND_DOTS[post.kind],
              )}
            />
            <span className="shrink-0 text-2xs text-muted-foreground">
              {m(POST_KIND_LABELS[post.kind])}
            </span>
            <span className="min-w-0 flex-1 truncate text-xs text-foreground" dir="auto">
              {postText(post, props.showKorean)}
            </span>
            <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
              #{post.seq}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
