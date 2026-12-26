import { foldSwarmBoard } from "@t3tools/client-runtime/state/swarmFold";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PtsBoardPost } from "@t3tools/contracts/pts";
import { describe, expect, it } from "vite-plus/test";

import {
  activeHiveTargets,
  activeMentionTargets,
  groupHalos,
  hiveEdgePath,
  layoutHive,
  layoutMentions,
  mentionEdgeShapes,
  mentionHandles,
  mentionSlots,
  nodeBox,
  playbackDelayMs,
  playbackIndex,
} from "./swarmGraphLayout";

function post(
  seq: number,
  kind: PtsBoardPost["kind"],
  fromHandle: string,
  toHandles: readonly string[] = [],
  payload: PtsBoardPost["payload"] = {},
): PtsBoardPost {
  return {
    threadId: ThreadId.make("parent"),
    seq,
    kind,
    fromHandle,
    toHandles,
    payload,
    body: "ok",
    lang: "en",
    summaryKo: null,
    translation: null,
    createdAt: "2026-12-26T00:00:00.000Z",
  };
}

const spawn = (seq: number, handle: string, group?: string) =>
  post(seq, "spawn", "lead", [], {
    handle,
    childThreadId: ThreadId.make(handle),
    ...(group ? { group } : {}),
  });

const board: PtsBoardPost[] = [
  spawn(1, "api", "build"),
  spawn(2, "docs"),
  spawn(3, "ui", "build"),
  post(4, "message", "lead", ["all"]),
  post(5, "message", "api", ["ui"]),
  post(6, "message", "ui", ["api"]),
  post(7, "done", "docs"),
];

const workersOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    handle: `worker-${index}`,
    group: index % 3 === 0 ? null : `group-${index % 3}`,
  }));

describe("hive layout", () => {
  it.each([
    [360, 1],
    [360, 8],
    [360, 24],
    [720, 8],
    [1200, 24],
  ])("keeps every node inside a %ipx canvas without overlap for %i workers", (width, count) => {
    const layout = layoutHive(workersOf(count), width);
    const boxes = layout.nodes.map(nodeBox);
    expect(layout.nodes).toHaveLength(count);
    for (const [index, box] of boxes.entries()) {
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(layout.width);
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.bottom).toBeLessThanOrEqual(layout.height);
      const collisions = boxes
        .slice(index + 1)
        .filter(
          (other) =>
            box.left < other.right &&
            other.left < box.right &&
            box.top < other.bottom &&
            other.top < box.bottom,
        );
      expect(collisions).toEqual([]);
    }
  });

  it("clusters groups and draws halos only for spawned members", () => {
    const { workers } = foldSwarmBoard(board);
    const layout = layoutHive(workers, 360);
    expect(layout.nodes.map((node) => node.handle)).toEqual(["api", "ui", "docs"]);
    const [early] = groupHalos(layout, foldSwarmBoard(board, 2).workers);
    const [late] = groupHalos(layout, workers);
    expect(early).toMatchObject({ name: "build", labelHandle: "api" });
    expect(early?.d).not.toContain("A");
    expect(late?.d).toContain("A");
  });

  it("resolves the edges each kind of post lights up", () => {
    const workersAt = (seq: number) => foldSwarmBoard(board, seq).workers;
    const { workers } = foldSwarmBoard(board);
    expect(activeHiveTargets(board[0]!, workersAt(1))).toEqual(["api"]);
    expect(activeHiveTargets(board[3]!, workersAt(4))).toEqual(["api", "docs", "ui"]);
    expect(activeHiveTargets(board[4]!, workersAt(5))).toEqual(["ui"]);
    expect(activeHiveTargets(board[6]!, workers)).toEqual([]);
    expect(activeHiveTargets(post(8, "message", "lead", ["all"]), workers)).toEqual(["api", "ui"]);
    expect(activeHiveTargets(post(8, "message", "api", ["ghost", "lead"]), workers)).toEqual([
      "lead",
    ]);
    const layout = layoutHive(workers, 360);
    expect(hiveEdgePath(layout, "lead", "api")).not.toBeNull();
    expect(hiveEdgePath(layout, "api", "ghost")).toBeNull();
  });
});

describe("mentions graph", () => {
  it("keeps @all as one node until it is expanded", () => {
    const grouped = foldSwarmBoard(board);
    const expanded = foldSwarmBoard(board, Infinity, { expandAll: true });
    expect(mentionHandles(grouped, false)).toEqual(["lead", "api", "docs", "ui", "all"]);
    expect(mentionHandles(expanded, false)).toEqual(["lead", "api", "docs", "ui"]);
    expect(activeMentionTargets(board[3]!, grouped.workers, false)).toEqual(["all"]);
    expect(activeMentionTargets(board[3]!, foldSwarmBoard(board, 4).workers, true)).toEqual([
      "api",
      "docs",
      "ui",
    ]);
  });

  it("hides inactive workers without mentions but keeps slots stable during playback", () => {
    const full = foldSwarmBoard(board);
    const early = foldSwarmBoard(board, 3);
    expect(mentionHandles(full, true)).toEqual(["lead", "api", "ui", "all"]);
    expect(mentionHandles(early, true)).toEqual(["lead", "api", "docs", "ui"]);
    expect(mentionSlots(full, early, true)).toEqual(["lead", "api", "docs", "ui", "all"]);
    const expanded = foldSwarmBoard(board, Infinity, { expandAll: true });
    expect(mentionHandles(expanded, true)).toContain("docs");
  });

  it("draws reciprocal mentions as separate counted curves", () => {
    const full = foldSwarmBoard([...board, post(8, "message", "api", ["ui"])]);
    const layout = layoutMentions(mentionHandles(full, false), 360);
    const shapes = mentionEdgeShapes(layout, full.mentionEdges);
    const there = shapes.find((shape) => shape.key === "api:ui")!;
    const back = shapes.find((shape) => shape.key === "ui:api")!;
    expect([there.count, back.count]).toEqual([2, 1]);
    expect(Math.hypot(there.pill.x - back.pill.x, there.pill.y - back.pill.y)).toBeGreaterThan(
      there.pill.height,
    );
  });
});

describe("playback", () => {
  const start = { createdAt: "2026-12-26T00:00:00.000Z" };
  it.each([
    ["uniform", "2026-12-26T01:00:00.000Z", 2, 450],
    ["real-time", "2026-12-26T00:00:01.000Z", 2, 500],
    ["real-time", "2026-12-26T00:00:00.010Z", 1, 120],
    ["real-time", "2026-12-26T01:00:00.000Z", 4, 750],
    ["real-time", "not a date", 1, 900],
  ] as const)("waits for the %s gap to %s at %fx", (cadence, createdAt, speed, expected) => {
    expect(playbackDelayMs(start, { createdAt }, cadence, speed)).toBe(expected);
  });

  it("resolves a pinned seq across gaps and follows the newest post when live", () => {
    const sparse = [board[1]!, board[3]!, board[6]!];
    expect(playbackIndex(sparse, null)).toBe(2);
    expect(playbackIndex(sparse, 5)).toBe(1);
    expect(playbackIndex(sparse, 1)).toBe(0);
  });
});
