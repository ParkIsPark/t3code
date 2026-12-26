import { foldSwarmBoard } from "@t3tools/client-runtime/state/swarmFold";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PtsBoardPost, PtsBoardPostKind } from "@t3tools/contracts/pts";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import {
  ArrowRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PauseIcon,
  PlayIcon,
} from "lucide-react";
import { useEffect, useState, type CSSProperties, type KeyboardEvent } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  activeHiveTargets,
  activeMentionTargets,
  ALL_HANDLE,
  groupHalos,
  hiveEdgePath,
  LABEL_GAP,
  LABEL_LINE,
  layoutHive,
  layoutMentions,
  LEAD_HALF_HEIGHT,
  LEAD_HALF_WIDTH,
  LEAD_HANDLE,
  mentionEdgeShapes,
  mentionHandles,
  mentionSlots,
  NODE_RADIUS,
  orderPosts,
  playbackDelayMs,
  playbackIndex,
  PLAYBACK_SPEEDS,
  postPreview,
  postTargets,
  shortHandle,
  type EdgePath,
  type PlacedNode,
  type PlaybackCadence,
  type PlaybackSpeed,
  type RingLayout,
  type SwarmBoard,
  type SwarmWorker,
} from "./swarmGraphLayout";

export interface SwarmGraphProps {
  readonly posts: readonly PtsBoardPost[];
  readonly showKorean?: boolean;
  readonly onSelectSeq?: (seq: number) => void;
  readonly onSelectWorkerThread?: (childThreadId: ThreadId, handle: string) => void;
  readonly className?: string;
}

type GraphMode = "hive" | "mentions";
type WorkerStatus = SwarmWorker["status"];

const STATUSES = ["working", "waiting", "done", "retired"] as const satisfies WorkerStatus[];

const STATUS_LABELS = {
  working: msg({ context: "swarm worker status" })`Working`,
  waiting: msg({ context: "swarm worker status" })`Waiting`,
  done: msg({ context: "swarm worker status" })`Done`,
  retired: msg({ context: "swarm worker status" })`Retired`,
};

const STATUS_COLORS: Record<WorkerStatus, string> = {
  working: "var(--primary)",
  waiting: "var(--warning)",
  done: "var(--success)",
  retired: "var(--muted-foreground)",
};

const KIND_LABELS = {
  spawn: msg({ context: "swarm board post kind" })`Spawn`,
  message: msg({ context: "swarm board post kind" })`Message`,
  finding: msg({ context: "swarm board post kind" })`Finding`,
  decision: msg({ context: "swarm board post kind" })`Decision`,
  artifact: msg({ context: "swarm board post kind" })`Artifact`,
  wait: msg({ context: "swarm board post kind" })`Wait`,
  done: msg({ context: "swarm board post kind" })`Done`,
  retire: msg({ context: "swarm board post kind" })`Retire`,
} satisfies Record<PtsBoardPostKind, unknown>;

const muted = (color: string, share: number) =>
  `color-mix(in oklab, ${color} ${share}%, var(--muted-foreground))`;

const WORKER_COLORS = [
  muted("var(--destructive)", 55),
  muted("var(--primary)", 50),
  muted("var(--success)", 50),
  muted("var(--warning)", 60),
  muted("color-mix(in oklab, var(--primary) 50%, var(--destructive))", 45),
  muted("color-mix(in oklab, var(--success) 50%, var(--info))", 60),
];

const PULSE_LENGTH = 0.22;

/** Runs once per mounted path. The path is keyed by seq, so each playback step plays it once. */
function playEdgePulse(path: SVGPathElement | null) {
  if (!path) return;
  const view = path.ownerDocument.defaultView;
  if (view?.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  path.animate([{ strokeDashoffset: PULSE_LENGTH }, { strokeDashoffset: -1 }], {
    duration: 620,
    easing: "cubic-bezier(0.32, 0.72, 0, 1)",
  });
}

export function SwarmGraph(props: SwarmGraphProps) {
  const first = props.posts[0];
  if (!first) {
    return (
      <div
        className={cn(
          "flex h-full min-h-56 flex-col items-center justify-center gap-1 bg-background px-6 text-center",
          props.className,
        )}
      >
        <p className="text-sm font-medium text-foreground">
          <T>No swarm activity yet</T>
        </p>
        <p className="max-w-72 text-xs text-balance text-muted-foreground">
          <T>Workers and their mentions appear here once the lead posts to the board.</T>
        </p>
      </div>
    );
  }
  return <SwarmGraphView key={first.threadId} {...props} />;
}

function SwarmGraphView({
  posts,
  showKorean = false,
  onSelectSeq,
  onSelectWorkerThread,
  className,
}: SwarmGraphProps) {
  const gt = useGT();
  const m = useMessages();
  const [mode, setMode] = useState<GraphMode>("hive");
  const [hideInactive, setHideInactive] = useState(false);
  const [expandAll, setExpandAll] = useState(false);
  /** `null` follows the newest post. */
  const [pinnedSeq, setPinnedSeq] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaybackSpeed>(1);
  const [cadence, setCadence] = useState<PlaybackCadence>("uniform");
  const [width, setWidth] = useState(0);

  const ordered = orderPosts(posts);
  const lastIndex = ordered.length - 1;
  const index = playbackIndex(ordered, pinnedSeq);
  const active = ordered[index]!;
  const next = ordered[index + 1];
  const full = foldSwarmBoard(ordered, Infinity, { expandAll });
  const now = foldSwarmBoard(ordered, active.seq, { expandAll });

  const nextSeq = next?.seq;
  const nextIsLast = index + 1 === lastIndex;
  const delay = next ? playbackDelayMs(active, next, cadence, speed) : 0;
  const isPlaying = playing && nextSeq !== undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps one browser timer in step with playback; it must stop when the graph pauses or unmounts.
  useEffect(() => {
    if (!playing || nextSeq === undefined) return;
    const timer = setTimeout(() => {
      setPinnedSeq(nextIsLast ? null : nextSeq);
      if (nextIsLast) setPlaying(false);
    }, delay);
    return () => clearTimeout(timer);
  }, [playing, nextSeq, nextIsLast, delay]);

  const seek = (target: number) => {
    setPlaying(false);
    setPinnedSeq(target >= lastIndex ? null : ordered[Math.max(0, target)]!.seq);
  };
  const togglePlayback = () => {
    if (isPlaying) {
      setPlaying(false);
      return;
    }
    if (next === undefined) setPinnedSeq(ordered[0]!.seq);
    setPlaying(true);
  };

  const measure = (element: HTMLDivElement) =>
    observeResize(element, ([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });

  const progress = lastIndex === 0 ? 1 : index / lastIndex;

  return (
    <div className={cn("flex h-full min-h-0 min-w-0 flex-col bg-background", className)}>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-3 pb-1">
        <ToggleGroup
          variant="segmented"
          aria-label={gt`Graph view`}
          value={[mode]}
          onValueChange={([value]) => {
            if (value === "hive" || value === "mentions") setMode(value);
          }}
        >
          <Toggle value="hive">
            <T context="swarm graph view with the lead in the middle">Hive</T>
          </Toggle>
          <Toggle value="mentions">
            <T context="swarm graph view of who mentions whom">Mentions</T>
          </Toggle>
        </ToggleGroup>
        {mode === "mentions" && (
          <div className="flex items-center gap-1">
            <Toggle
              variant="ghost"
              size="compact"
              pressed={hideInactive}
              onPressedChange={setHideInactive}
            >
              <T>Hide inactive</T>
            </Toggle>
            <Toggle
              variant="ghost"
              size="compact"
              pressed={expandAll}
              onPressedChange={setExpandAll}
            >
              <T>Expand @all</T>
            </Toggle>
          </div>
        )}
        <ul className="ms-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
          {STATUSES.filter((status) => now.counts[status] > 0).map((status) => (
            <li key={status} className="flex items-center gap-1.5">
              <svg aria-hidden className="size-1.5" viewBox="0 0 6 6">
                <StatusDot status={status} radius={3} />
              </svg>
              {m(STATUS_LABELS[status])}
              <span className="tabular-nums text-foreground">{now.counts[status]}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* Measured outside the scroller, so a scrollbar cannot change the width it depends on. */}
      <div ref={measure} className="min-h-0 flex-1">
        <div className="flex h-full overflow-y-auto">
          {width > 0 &&
            (mode === "hive" ? (
              <HiveGraph
                active={active}
                full={full}
                now={now}
                width={width}
                onSelectWorkerThread={onSelectWorkerThread}
              />
            ) : (
              <MentionsGraph
                active={active}
                expandAll={expandAll}
                full={full}
                hideInactive={hideInactive}
                leadPostCount={
                  ordered.slice(0, index + 1).filter((post) => post.fromHandle === LEAD_HANDLE)
                    .length
                }
                now={now}
                width={width}
                onSelectWorkerThread={onSelectWorkerThread}
              />
            ))}
        </div>
      </div>

      <div className="shrink-0 border-t border-border">
        <ActivePostCaption post={active} showKorean={showKorean} onSelectSeq={onSelectSeq} />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pb-3">
          <div className="flex min-w-0 flex-1 basis-80 items-center gap-2">
            <div className="flex shrink-0 items-center">
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={gt`Previous post`}
                disabled={index === 0}
                onClick={() => seek(index - 1)}
              >
                <ChevronLeftIcon className="rtl:-scale-x-100" />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={isPlaying ? gt`Pause playback` : gt`Play board history`}
                disabled={lastIndex === 0}
                onClick={togglePlayback}
              >
                {isPlaying ? <PauseIcon /> : <PlayIcon />}
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={gt`Next post`}
                disabled={next === undefined}
                onClick={() => seek(index + 1)}
              >
                <ChevronRightIcon className="rtl:-scale-x-100" />
              </Button>
            </div>
            <input
              type="range"
              aria-label={gt`Playback position`}
              aria-valuetext={`#${active.seq}`}
              className="settings-slider min-w-0 flex-1 disabled:opacity-64"
              disabled={lastIndex === 0}
              max={Math.max(1, lastIndex)}
              min={0}
              step={1}
              style={
                {
                  "--settings-slider-progress": `${progress * 100}%`,
                  "--settings-slider-fill-offset": `${0.5 - progress}rem`,
                } as CSSProperties
              }
              value={lastIndex === 0 ? 1 : index}
              onChange={(event) => seek(event.currentTarget.valueAsNumber)}
            />
            <span
              className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground"
              dir="ltr"
            >
              <span className="text-foreground">#{active.seq}</span> / #{ordered[lastIndex]!.seq}
            </span>
            <Button
              variant="ghost-muted"
              size="xs"
              disabled={pinnedSeq === null}
              onClick={() => seek(lastIndex)}
            >
              <T context="jump to the newest board post">Latest</T>
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ToggleGroup
              variant="segmented"
              aria-label={gt`Playback speed`}
              value={[String(speed)]}
              onValueChange={([value]) => {
                const chosen = PLAYBACK_SPEEDS.find((option) => String(option) === value);
                if (chosen) setSpeed(chosen);
              }}
            >
              {PLAYBACK_SPEEDS.map((option) => (
                <Toggle key={option} value={String(option)}>
                  {option}x
                </Toggle>
              ))}
            </ToggleGroup>
            <ToggleGroup
              variant="segmented"
              aria-label={gt`Playback timing`}
              value={[cadence]}
              onValueChange={([value]) => {
                if (value === "uniform" || value === "real-time") setCadence(value);
              }}
            >
              <Toggle value="uniform">
                <T context="playback timing, equal gaps between posts">Uniform</T>
              </Toggle>
              <Toggle value="real-time">
                <T context="playback timing, gaps as they happened">Real time</T>
              </Toggle>
            </ToggleGroup>
          </div>
        </div>
      </div>
    </div>
  );
}

function ActivePostCaption({
  post,
  showKorean,
  onSelectSeq,
}: {
  readonly post: PtsBoardPost;
  readonly showKorean: boolean;
  readonly onSelectSeq: SwarmGraphProps["onSelectSeq"];
}) {
  const m = useMessages();
  const targets = postTargets(post);
  const content = (
    <>
      <span className="flex min-w-0 items-center gap-2 text-2xs">
        <span className="shrink-0 font-mono tabular-nums text-muted-foreground">#{post.seq}</span>
        <span className="flex min-w-0 items-center gap-1 font-medium text-foreground" dir="ltr">
          <span className="truncate">@{post.fromHandle}</span>
          {targets.length > 0 && (
            <>
              <ArrowRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              <span className="truncate">{targets.map((handle) => `@${handle}`).join(" ")}</span>
            </>
          )}
        </span>
        <Badge variant="secondary" size="sm" className="shrink-0">
          {m(KIND_LABELS[post.kind])}
        </Badge>
      </span>
      <span className="block truncate text-xs text-muted-foreground" dir="auto">
        {postPreview(post, showKorean)}
      </span>
    </>
  );
  if (!onSelectSeq) return <div className="flex flex-col gap-1 px-4 py-2.5">{content}</div>;
  return (
    <button
      type="button"
      className="flex w-full min-w-0 cursor-pointer flex-col gap-1 px-4 py-2.5 text-start outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      onClick={() => onSelectSeq(post.seq)}
    >
      {content}
    </button>
  );
}

interface GraphProps {
  readonly active: PtsBoardPost;
  /** The whole board, which fixes where nodes sit. */
  readonly full: SwarmBoard;
  /** The board at the playback cursor, which decides what those nodes show. */
  readonly now: SwarmBoard;
  readonly width: number;
  readonly onSelectWorkerThread: SwarmGraphProps["onSelectWorkerThread"];
}

function HiveGraph({ active, full, now, width, onSelectWorkerThread }: GraphProps) {
  const gt = useGT();
  const layout = layoutHive(full.workers, width);
  const workers = new Map(now.workers.map((worker) => [worker.handle, worker]));
  const halos = groupHalos(layout, now.workers);
  const groupLabels = new Map(halos.map((halo) => [halo.labelHandle, halo.name]));
  const colors = workerColors(full);
  const targets = activeHiveTargets(active, now.workers);
  const { center } = layout;

  return (
    <GraphCanvas layout={layout} label={gt`Swarm hive with the lead in the middle`}>
      {halos.map((halo) => (
        <path
          key={halo.name}
          d={halo.d}
          fill="none"
          stroke="var(--muted-foreground)"
          strokeLinecap="round"
          strokeOpacity={0.09}
          strokeWidth={NODE_RADIUS * 2 + 16}
        />
      ))}
      {now.workers.map((worker) => {
        const spoke = hiveEdgePath(layout, LEAD_HANDLE, worker.handle);
        if (!spoke) return null;
        return (
          <path
            key={worker.handle}
            d={spoke.d}
            fill="none"
            stroke="var(--border)"
            strokeDasharray={worker.status === "retired" ? "2 4" : undefined}
          />
        );
      })}
      {targets.map((target) => {
        const edge = hiveEdgePath(layout, active.fromHandle, target);
        return edge && <ActiveEdge key={`${active.seq}:${target}`} edge={edge} />;
      })}
      <g>
        <rect
          x={center.x - LEAD_HALF_WIDTH}
          y={center.y - LEAD_HALF_HEIGHT}
          width={LEAD_HALF_WIDTH * 2}
          height={LEAD_HALF_HEIGHT * 2}
          rx={LEAD_HALF_HEIGHT}
          fill="var(--card)"
          stroke={
            active.fromHandle === LEAD_HANDLE || targets.includes(LEAD_HANDLE)
              ? "var(--primary)"
              : "var(--muted-foreground)"
          }
          strokeOpacity={
            active.fromHandle === LEAD_HANDLE || targets.includes(LEAD_HANDLE) ? 1 : 0.5
          }
        />
        <text
          x={center.x}
          y={center.y}
          className="fill-foreground text-xs font-semibold"
          dominantBaseline="central"
          textAnchor="middle"
        >
          @{LEAD_HANDLE}
        </text>
      </g>
      {layout.nodes.map((node) => {
        const worker = workers.get(node.handle);
        return (
          worker && (
            <GraphNode
              key={node.handle}
              node={node}
              worker={worker}
              color={colors.get(node.handle)}
              count={worker.postCount}
              groupLabel={groupLabels.get(node.handle)}
              emphasized={active.fromHandle === node.handle || targets.includes(node.handle)}
              onSelectWorkerThread={onSelectWorkerThread}
            />
          )
        );
      })}
      {now.workers.length === 0 && (
        <CanvasNote x={center.x} y={center.y + LEAD_HALF_HEIGHT + 18}>
          {gt`No workers spawned yet`}
        </CanvasNote>
      )}
    </GraphCanvas>
  );
}

function MentionsGraph({
  active,
  expandAll,
  full,
  hideInactive,
  leadPostCount,
  now,
  width,
  onSelectWorkerThread,
}: GraphProps & {
  readonly expandAll: boolean;
  readonly hideInactive: boolean;
  readonly leadPostCount: number;
}) {
  const gt = useGT();
  const layout = layoutMentions(mentionSlots(full, now, hideInactive), width);
  const visible = new Set(mentionHandles(now, hideInactive));
  const workers = new Map(now.workers.map((worker) => [worker.handle, worker]));
  const colors = workerColors(full);
  const targets = activeMentionTargets(active, now.workers, expandAll);
  const edges = mentionEdgeShapes(layout, now.mentionEdges);
  const isActive = (edge: { readonly from: string; readonly to: string }) =>
    edge.from === active.fromHandle && targets.includes(edge.to);

  return (
    <GraphCanvas layout={layout} label={gt`Mentions between swarm members`}>
      {edges
        .filter((edge) => !isActive(edge))
        .map((edge) => (
          <g key={edge.key} opacity={0.55}>
            <path
              d={edge.d}
              fill="none"
              stroke="var(--muted-foreground)"
              strokeWidth={edge.strokeWidth}
            />
            <path d={edge.arrow} fill="var(--muted-foreground)" />
          </g>
        ))}
      {edges.filter(isActive).map((edge) => (
        <ActiveEdge key={`${active.seq}:${edge.key}`} edge={edge} />
      ))}
      {layout.nodes
        .filter((node) => visible.has(node.handle))
        .map((node) => {
          const worker = workers.get(node.handle);
          return (
            <GraphNode
              key={node.handle}
              node={node}
              worker={worker}
              color={colors.get(node.handle)}
              count={node.handle === LEAD_HANDLE ? leadPostCount : worker?.postCount}
              emphasized={active.fromHandle === node.handle || targets.includes(node.handle)}
              onSelectWorkerThread={onSelectWorkerThread}
            />
          );
        })}
      {edges.map((edge) => (
        <g key={edge.key}>
          <rect
            x={edge.pill.x - edge.pill.width / 2}
            y={edge.pill.y - edge.pill.height / 2}
            width={edge.pill.width}
            height={edge.pill.height}
            rx={edge.pill.height / 2}
            fill="var(--card)"
            stroke={isActive(edge) ? "var(--primary)" : "var(--border)"}
          />
          <text
            x={edge.pill.x}
            y={edge.pill.y}
            className="fill-foreground text-3xs font-medium tabular-nums"
            dominantBaseline="central"
            textAnchor="middle"
          >
            {edge.count}
          </text>
        </g>
      ))}
      {edges.length === 0 && (
        <CanvasNote x={layout.center.x} y={layout.center.y}>
          {gt`No mentions yet`}
        </CanvasNote>
      )}
    </GraphCanvas>
  );
}

function workerColors(board: SwarmBoard) {
  return new Map(
    board.workers.map(({ handle }, index) => [handle, WORKER_COLORS[index % WORKER_COLORS.length]]),
  );
}

function GraphCanvas({
  layout,
  label,
  children,
}: {
  readonly layout: RingLayout;
  readonly label: string;
  readonly children: React.ReactNode;
}) {
  return (
    <svg
      role="group"
      aria-label={label}
      className="my-auto block h-auto w-full shrink-0 select-none"
      direction="ltr"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
    >
      {children}
    </svg>
  );
}

function CanvasNote({
  x,
  y,
  children,
}: {
  readonly x: number;
  readonly y: number;
  readonly children: string;
}) {
  return (
    <text
      x={x}
      y={y}
      className="fill-muted-foreground text-2xs"
      dominantBaseline="central"
      textAnchor="middle"
    >
      {children}
    </text>
  );
}

function ActiveEdge({ edge }: { readonly edge: EdgePath }) {
  return (
    <g>
      <path d={edge.d} fill="none" stroke="var(--primary)" strokeOpacity={0.6} strokeWidth={1.5} />
      <path d={edge.arrow} fill="var(--primary)" />
      <path
        ref={playEdgePulse}
        d={edge.d}
        fill="none"
        pathLength={1}
        stroke="var(--primary)"
        strokeDasharray={`${PULSE_LENGTH} 2`}
        strokeDashoffset={PULSE_LENGTH}
        strokeWidth={3.5}
      />
    </g>
  );
}

function StatusDot({
  status,
  radius,
  cx = radius,
  cy = radius,
}: {
  readonly status: WorkerStatus;
  readonly radius: number;
  readonly cx?: number;
  readonly cy?: number;
}) {
  if (status !== "retired") {
    return <circle cx={cx} cy={cy} r={radius} fill={STATUS_COLORS[status]} />;
  }
  return (
    <circle
      cx={cx}
      cy={cy}
      r={radius - 0.6}
      fill="var(--background)"
      stroke={STATUS_COLORS[status]}
      strokeWidth={1.2}
    />
  );
}

function GraphNode({
  node,
  worker,
  color = "var(--muted-foreground)",
  count,
  groupLabel,
  emphasized,
  onSelectWorkerThread,
}: {
  readonly node: PlacedNode;
  /** Absent for the lead, `@all` and handles nobody spawned. */
  readonly worker: SwarmWorker | undefined;
  readonly color: string | undefined;
  readonly count: number | undefined;
  readonly groupLabel?: string | undefined;
  readonly emphasized: boolean;
  readonly onSelectWorkerThread: SwarmGraphProps["onSelectWorkerThread"];
}) {
  const gt = useGT();
  const m = useMessages();
  const { handle, x, y, labelSide } = node;
  const waiting = worker?.status === "waiting";
  const lines = [
    {
      id: "handle",
      text: `@${shortHandle(handle)}`,
      className: "fill-foreground text-2xs font-medium",
    },
    ...(waiting
      ? [
          {
            id: "waiting",
            text: gt`waiting · 0 tok`,
            className: "fill-warning-foreground text-3xs tabular-nums",
          },
        ]
      : []),
    ...(groupLabel
      ? [
          {
            id: "group",
            text: shortHandle(groupLabel, 15),
            className: "fill-muted-foreground text-3xs",
          },
        ]
      : []),
  ];
  const outward = labelSide === "above" ? -1 : 1;
  const status = worker ? m(STATUS_LABELS[worker.status]) : undefined;
  const posts = count ?? 0;
  const label = status
    ? gt`@${{ handle }}, ${{ status }}, ${plural({ posts }, { one: part`${{ posts }} post`, other: part`${{ posts }} posts` })}`
    : `@${handle}`;
  const select =
    worker && onSelectWorkerThread
      ? () => onSelectWorkerThread(worker.childThreadId, worker.handle)
      : undefined;

  return (
    <g
      aria-label={label}
      className={cn("group outline-none", select && "cursor-pointer")}
      opacity={worker?.status === "retired" ? 0.55 : 1}
      role={select ? "button" : "img"}
      tabIndex={select ? 0 : undefined}
      transform={`translate(${x} ${y})`}
      onClick={select}
      onKeyDown={
        select &&
        ((event: KeyboardEvent) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          select();
        })
      }
    >
      <circle r={NODE_RADIUS} fill="var(--card)" />
      <circle
        r={NODE_RADIUS}
        fill={color}
        fillOpacity={0.1}
        stroke={emphasized ? "var(--primary)" : color}
        strokeDasharray={handle === ALL_HANDLE ? "3 3" : undefined}
        strokeWidth={emphasized ? 2 : 1.5}
      />
      {select && (
        <>
          <circle
            r={NODE_RADIUS}
            className="opacity-0 transition-opacity duration-150 group-hover:opacity-8"
            fill="var(--foreground)"
          />
          <circle
            r={NODE_RADIUS - 3}
            className="opacity-0 group-focus-visible:opacity-100"
            fill="none"
            stroke="var(--ring)"
            strokeWidth={2}
          />
        </>
      )}
      {count !== undefined && (
        <text
          className="fill-foreground text-2xs font-medium tabular-nums"
          dominantBaseline="central"
          textAnchor="middle"
        >
          {count}
        </text>
      )}
      {worker && (
        <>
          <circle cx={12} cy={12} r={5.5} fill="var(--background)" />
          <StatusDot status={worker.status} radius={3.5} cx={12} cy={12} />
        </>
      )}
      {lines.map((line, index) => (
        <text
          key={line.id}
          y={outward * (NODE_RADIUS + LABEL_GAP + LABEL_LINE * (index + 0.5))}
          className={line.className}
          dominantBaseline="central"
          paintOrder="stroke"
          stroke="var(--background)"
          strokeLinejoin="round"
          strokeWidth={3}
          textAnchor="middle"
        >
          {line.text}
        </text>
      ))}
    </g>
  );
}
