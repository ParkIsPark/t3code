import type { foldSwarmBoard } from "@t3tools/client-runtime/state/swarmFold";
import type { PtsBoardPost } from "@t3tools/contracts/pts";

export type SwarmBoard = ReturnType<typeof foldSwarmBoard>;
export type SwarmWorker = SwarmBoard["workers"][number];
type MentionEdge = SwarmBoard["mentionEdges"][number];

/** The server reserves both handles, so no worker can be registered under them. */
export const LEAD_HANDLE = "lead";
export const ALL_HANDLE = "all";

export const NODE_RADIUS = 17;
export const LABEL_GAP = 5;
export const LABEL_LINE = 13;
export const LEAD_HALF_WIDTH = 32;
export const LEAD_HALF_HEIGHT = 15;

const LABEL_LINES = 3;
const NODE_HALF_WIDTH = 44;
const CANVAS_PADDING = 12;
const MIN_CANVAS_WIDTH = 300;
const MAX_RADIUS_X = 270;
const MIN_RADIUS_Y = 104;
const RADIUS_Y_STEP = 12;
const CLUSTER_GAP = 0.4;
const RING_SAMPLES = 720;
const ARROW_LENGTH = 7;
const ARROW_HALF_WIDTH = 3.5;
const PILL_HEIGHT = 14;
const PILL_POSITIONS = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74];

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export interface PlacedNode extends Point {
  readonly handle: string;
  /** Labels sit on the outer side of the ring, clear of the edges crossing its middle. */
  readonly labelSide: "above" | "below";
  readonly angle: number;
}

export interface RingLayout {
  readonly width: number;
  readonly height: number;
  readonly center: Point;
  readonly radiusX: number;
  readonly radiusY: number;
  readonly nodes: readonly PlacedNode[];
}

export interface EdgePath {
  readonly d: string;
  readonly arrow: string;
}

interface MentionEdgeShape extends EdgePath {
  readonly key: string;
  readonly from: string;
  readonly to: string;
  readonly count: number;
  readonly strokeWidth: number;
  readonly pill: Point & { readonly width: number; readonly height: number };
}

interface GroupHalo {
  readonly name: string;
  readonly d: string;
  readonly labelHandle: string;
}

const round = (value: number) => Math.round(value * 100) / 100;
const at = ({ x, y }: Point) => `${round(x)} ${round(y)}`;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const overlaps = (a: Box, b: Box) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

export function nodeBox({ x, y, labelSide }: Pick<PlacedNode, "x" | "y" | "labelSide">): Box {
  const labels = NODE_RADIUS + LABEL_GAP + LABEL_LINES * LABEL_LINE;
  return {
    left: x - NODE_HALF_WIDTH,
    right: x + NODE_HALF_WIDTH,
    top: y - (labelSide === "above" ? labels : NODE_RADIUS),
    bottom: y + (labelSide === "below" ? labels : NODE_RADIUS),
  };
}

function ringAngles(
  fractions: readonly number[],
  start: number,
  radiusX: number,
  radiusY: number,
): number[] {
  const step = (2 * Math.PI) / RING_SAMPLES;
  const lengths = [0];
  for (let sample = 1; sample <= RING_SAMPLES; sample++) {
    const angle = start + (sample - 0.5) * step;
    lengths.push(
      lengths[sample - 1]! + Math.hypot(radiusX * Math.sin(angle), radiusY * Math.cos(angle)),
    );
  }
  const total = lengths[RING_SAMPLES]!;
  let sample = 0;
  return fractions.map((fraction) => {
    const target = fraction * total;
    while (sample < RING_SAMPLES - 1 && lengths[sample + 1]! <= target) sample++;
    const within = (target - lengths[sample]!) / (lengths[sample + 1]! - lengths[sample]!);
    return start + (sample + within) * step;
  });
}

/** Spaces clusters evenly along an ellipse that grows taller until no two node boxes collide. */
function layoutRing(
  clusters: readonly (readonly string[])[],
  availableWidth: number,
  hasCenterNode: boolean,
): RingLayout {
  const width = Math.max(MIN_CANVAS_WIDTH, availableWidth);
  const handles = clusters.flat();
  const gap = clusters.length > 1 ? CLUSTER_GAP : 0;
  const units = handles.length + clusters.length * gap;
  const fractions = clusters.flatMap((cluster, clusterIndex) => {
    const before = clusters.slice(0, clusterIndex).flat().length + clusterIndex * gap;
    return cluster.map((_, index) => (before + index) / units);
  });
  const radiusX = Math.min(
    width / 2 - NODE_HALF_WIDTH - CANVAS_PADDING,
    MAX_RADIUS_X,
    120 + handles.length * 22,
  );
  const centerBox: Box = {
    left: -LEAD_HALF_WIDTH,
    right: LEAD_HALF_WIDTH,
    top: -LEAD_HALF_HEIGHT,
    bottom: LEAD_HALF_HEIGHT,
  };
  const start = handles.length === 2 ? -Math.PI : -Math.PI / 2;

  const place = (radiusY: number) => {
    const angles = ringAngles(fractions, start, radiusX, radiusY);
    return handles.map((handle, index): PlacedNode => {
      const angle = angles[index]!;
      const y = radiusY * Math.sin(angle);
      return {
        handle,
        angle,
        x: radiusX * Math.cos(angle),
        y,
        labelSide: y < -1 ? "above" : "below",
      };
    });
  };
  const collides = (nodes: readonly PlacedNode[]) => {
    const boxes = nodes.map(nodeBox);
    if (hasCenterNode) boxes.push(centerBox);
    return boxes.some((box, index) => boxes.slice(index + 1).some((other) => overlaps(box, other)));
  };

  // Past this height the two sides alone hold every node, so the search always ends.
  const maxRadiusY = MIN_RADIUS_Y + handles.length * 4 * NODE_HALF_WIDTH;
  let radiusY = MIN_RADIUS_Y;
  let nodes = place(radiusY);
  while (radiusY < maxRadiusY && collides(nodes)) {
    radiusY += RADIUS_Y_STEP;
    nodes = place(radiusY);
  }

  const boxes = [centerBox, ...nodes.map(nodeBox)];
  const top = Math.min(...boxes.map((box) => box.top)) - CANVAS_PADDING;
  const bottom = Math.max(...boxes.map((box) => box.bottom)) + CANVAS_PADDING;
  return {
    width,
    height: round(bottom - top),
    center: { x: width / 2, y: -top },
    radiusX,
    radiusY,
    nodes: nodes.map((node) => ({ ...node, x: node.x + width / 2, y: node.y - top })),
  };
}

/** Members of one group stay adjacent; workers without a group close the ring. */
export function layoutHive(
  workers: readonly Pick<SwarmWorker, "handle" | "group">[],
  width: number,
): RingLayout {
  const clusters = new Map<string | null, string[]>();
  for (const { group, handle } of workers) {
    const members = clusters.get(group);
    if (members) members.push(handle);
    else clusters.set(group, [handle]);
  }
  const ungrouped = clusters.get(null);
  clusters.delete(null);
  return layoutRing([...clusters.values(), ...(ungrouped ? [ungrouped] : [])], width, true);
}

export function layoutMentions(handles: readonly string[], width: number): RingLayout {
  return layoutRing([handles], width, false);
}

/** Arcs along the ring behind each group, covering only the members spawned so far. */
export function groupHalos(
  layout: RingLayout,
  workers: readonly Pick<SwarmWorker, "handle" | "group">[],
): GroupHalo[] {
  const groupOf = new Map(workers.map(({ handle, group }) => [handle, group]));
  const members = new Map<string, PlacedNode[]>();
  for (const node of layout.nodes) {
    const group = groupOf.get(node.handle);
    if (!group) continue;
    const nodes = members.get(group);
    if (nodes) nodes.push(node);
    else members.set(group, [node]);
  }
  return [...members].map(([name, nodes]) => {
    const [first, ...rest] = nodes;
    let previous = first!;
    let d = `M ${at(previous)} h 0.01`;
    if (rest.length > 0) d = `M ${at(previous)}`;
    for (const node of rest) {
      const large = node.angle - previous.angle > Math.PI ? 1 : 0;
      d += ` A ${round(layout.radiusX)} ${round(layout.radiusY)} 0 ${large} 1 ${at(node)}`;
      previous = node;
    }
    return { name, d, labelHandle: nodes[Math.floor((nodes.length - 1) / 2)]!.handle };
  });
}

function direction(from: Point, to: Point): Point {
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  return { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
}

function curve(
  from: Point,
  control: Point,
  to: Point,
  startInset: number,
  endInset: number,
): EdgePath & { readonly pointAt: (t: number) => Point } {
  const out = direction(from, control);
  const into = direction(control, to);
  const start = { x: from.x + out.x * startInset, y: from.y + out.y * startInset };
  const tip = { x: to.x - into.x * endInset, y: to.y - into.y * endInset };
  const base = { x: tip.x - into.x * ARROW_LENGTH, y: tip.y - into.y * ARROW_LENGTH };
  const side = { x: -into.y * ARROW_HALF_WIDTH, y: into.x * ARROW_HALF_WIDTH };
  return {
    d: `M ${at(start)} Q ${at(control)} ${at(base)}`,
    arrow: `M ${at(tip)} L ${at({ x: base.x + side.x, y: base.y + side.y })} L ${at({ x: base.x - side.x, y: base.y - side.y })} Z`,
    pointAt: (t) => ({
      x: (1 - t) ** 2 * start.x + 2 * (1 - t) * t * control.x + t ** 2 * base.x,
      y: (1 - t) ** 2 * start.y + 2 * (1 - t) * t * control.y + t ** 2 * base.y,
    }),
  };
}

/** Distance from the lead pill's middle to its outline along a unit vector. */
function leadInset({ x, y }: Point): number {
  return Math.min(
    LEAD_HALF_WIDTH / Math.max(Math.abs(x), 1e-6),
    LEAD_HALF_HEIGHT / Math.max(Math.abs(y), 1e-6),
  );
}

/** One hive link. Peer links bow around the lead so they never read as passing through it. */
export function hiveEdgePath(layout: RingLayout, from: string, to: string): EdgePath | null {
  const locate = (handle: string): Point | undefined =>
    handle === LEAD_HANDLE ? layout.center : layout.nodes.find((node) => node.handle === handle);
  const source = locate(from);
  const target = locate(to);
  if (!source || !target || from === to) return null;
  const middle = { x: (source.x + target.x) / 2, y: (source.y + target.y) / 2 };
  let control = middle;
  if (from !== LEAD_HANDLE && to !== LEAD_HANDLE) {
    const along = direction(source, target);
    const distance = Math.hypot(middle.x - layout.center.x, middle.y - layout.center.y);
    const away = distance < 1 ? { x: along.y, y: -along.x } : direction(layout.center, middle);
    const push = 2 * Math.max(0, LEAD_HALF_WIDTH + 18 - distance);
    control = { x: middle.x + away.x * push, y: middle.y + away.y * push };
  }
  const inset = (handle: string, toward: Point) =>
    handle === LEAD_HANDLE ? leadInset(toward) + 3 : NODE_RADIUS + 3;
  return curve(
    source,
    control,
    target,
    inset(from, direction(source, control)),
    inset(to, direction(target, control)),
  );
}

/** Opposite directions bow apart, and count pills slide along their edge to stay legible. */
export function mentionEdgeShapes(
  layout: RingLayout,
  edges: readonly MentionEdge[],
): MentionEdgeShape[] {
  const nodes = new Map(layout.nodes.map((node) => [node.handle, node]));
  const taken = layout.nodes.flatMap(({ x, y, labelSide }): Box[] => {
    const reach = NODE_RADIUS + 2;
    const labels = NODE_RADIUS + LABEL_GAP + 2 * LABEL_LINE;
    return [
      { left: x - reach, right: x + reach, top: y - reach, bottom: y + reach },
      {
        left: x - NODE_HALF_WIDTH + 6,
        right: x + NODE_HALF_WIDTH - 6,
        top: labelSide === "above" ? y - labels : y + reach,
        bottom: labelSide === "above" ? y - reach : y + labels,
      },
    ];
  });
  return edges.flatMap(({ from, to, count }) => {
    const source = nodes.get(from);
    const target = nodes.get(to);
    if (!source || !target || from === to) return [];
    const along = direction(source, target);
    const separation = clamp(Math.hypot(target.x - source.x, target.y - source.y) * 0.1, 12, 26);
    const middle = { x: (source.x + target.x) / 2, y: (source.y + target.y) / 2 };
    const control = {
      x: middle.x + (layout.center.x - middle.x) * 0.35 + along.y * separation,
      y: middle.y + (layout.center.y - middle.y) * 0.35 - along.x * separation,
    };
    const { d, arrow, pointAt } = curve(source, control, target, NODE_RADIUS + 3, NODE_RADIUS + 3);
    const width = 9 + String(count).length * 6;
    const boxAt = (t: number): Box => {
      const { x, y } = pointAt(t);
      return {
        left: x - width / 2 - 1,
        right: x + width / 2 + 1,
        top: y - PILL_HEIGHT / 2 - 1,
        bottom: y + PILL_HEIGHT / 2 + 1,
      };
    };
    const position =
      PILL_POSITIONS.find((t) => !taken.some((box) => overlaps(box, boxAt(t)))) ?? 0.5;
    taken.push(boxAt(position));
    return [
      {
        key: `${from}:${to}`,
        from,
        to,
        count,
        d,
        arrow,
        strokeWidth: round(Math.min(2.5, 1 + Math.log2(count) * 0.35)),
        pill: { ...pointAt(position), width, height: PILL_HEIGHT },
      },
    ];
  });
}

/** Lead, workers, then any other edge endpoint, such as `all` while it is not expanded. */
export function mentionHandles(board: SwarmBoard, hideInactive: boolean): string[] {
  const connected = new Set(board.mentionEdges.flatMap(({ from, to }) => [from, to]));
  const workers = board.workers.filter(
    ({ handle, status }) =>
      !hideInactive || (status !== "done" && status !== "retired") || connected.has(handle),
  );
  return [...new Set([LEAD_HANDLE, ...workers.map(({ handle }) => handle), ...connected])];
}

/**
 * Handles that hold a place on the ring at any cursor position: those visible once the whole board
 * has played, plus those visible now. Nodes then keep their place while playback runs.
 */
export function mentionSlots(full: SwarmBoard, now: SwarmBoard, hideInactive: boolean): string[] {
  const shown = new Set([
    ...mentionHandles(full, hideInactive),
    ...mentionHandles(now, hideInactive),
  ]);
  return mentionHandles(full, false).filter((handle) => shown.has(handle));
}

/** The handles a post acts on: its mentions, or the worker a spawn or retire names. */
export function postTargets({ kind, payload, toHandles }: PtsBoardPost): string[] {
  const subject = (kind === "spawn" || kind === "retire") && payload.handle ? [payload.handle] : [];
  return [...new Set(kind === "retire" ? subject : [...subject, ...toHandles])];
}

/** Hive recipients of a post, with `all` fanned out to the workers the fold would wake. */
export function activeHiveTargets(
  post: PtsBoardPost,
  workers: readonly Pick<SwarmWorker, "handle" | "status">[],
): string[] {
  const targets = postTargets(post).flatMap((target) =>
    target === ALL_HANDLE
      ? workers
          .filter(({ status }) => status !== "done" && status !== "retired")
          .map(({ handle }) => handle)
      : [target],
  );
  const known = new Set([LEAD_HANDLE, ...workers.map(({ handle }) => handle)]);
  return [...new Set(targets)].filter((target) => target !== post.fromHandle && known.has(target));
}

/** Mention recipients of a post. A retire post mentions nobody, matching the fold. */
export function activeMentionTargets(
  post: PtsBoardPost,
  workers: readonly Pick<SwarmWorker, "handle" | "status">[],
  expandAll: boolean,
): string[] {
  if (post.kind === "retire") return [];
  if (!expandAll) return post.toHandles.filter((target) => target !== post.fromHandle);
  return activeHiveTargets({ ...post, kind: "message" }, workers);
}

export function orderPosts(posts: readonly PtsBoardPost[]): readonly PtsBoardPost[] {
  return posts.some((post, index) => index > 0 && posts[index - 1]!.seq > post.seq)
    ? posts.toSorted((a, b) => a.seq - b.seq)
    : posts;
}

/** Index of the last post at or before the pinned seq. `null` follows the newest post. */
export function playbackIndex(ordered: readonly PtsBoardPost[], pinnedSeq: number | null): number {
  if (pinnedSeq === null) return ordered.length - 1;
  return Math.max(
    0,
    ordered.findLastIndex((post) => post.seq <= pinnedSeq),
  );
}

export type PlaybackCadence = "uniform" | "real-time";
export const PLAYBACK_SPEEDS = [0.5, 1, 2, 4, 8] as const;
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];

const UNIFORM_STEP_MS = 900;
const MIN_REAL_STEP_MS = 120;
const MAX_REAL_STEP_MS = 3000;

export function playbackDelayMs(
  current: Pick<PtsBoardPost, "createdAt">,
  next: Pick<PtsBoardPost, "createdAt">,
  cadence: PlaybackCadence,
  speed: number,
): number {
  const elapsed = Date.parse(next.createdAt) - Date.parse(current.createdAt);
  const step =
    cadence === "real-time" && Number.isFinite(elapsed)
      ? clamp(elapsed, MIN_REAL_STEP_MS, MAX_REAL_STEP_MS)
      : UNIFORM_STEP_MS;
  return step / speed;
}

export function postPreview(post: PtsBoardPost, showKorean: boolean): string {
  const text = showKorean ? (post.translation?.ko?.body ?? post.summaryKo ?? post.body) : post.body;
  return text.slice(0, 400).replace(/\s+/gu, " ").trim();
}

/** Keeps both ends, so numbered siblings such as `reviewer-1` and `reviewer-2` stay distinct. */
export function shortHandle(handle: string, max = 12): string {
  if (handle.length <= max) return handle;
  const tail = Math.floor((max - 1) / 2);
  return `${handle.slice(0, max - 1 - tail)}…${handle.slice(-tail)}`;
}
