import type { PtsBoardPost, PtsWorktreeMode } from "@t3tools/contracts/pts";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";

interface Worker {
  handle: string;
  childThreadId: ThreadId;
  group: string | null;
  worktreeMode: PtsWorktreeMode;
  worktreeName: string | null;
  status: "working" | "waiting" | "done" | "retired";
  postCount: number;
}

/** Replays posted events, not live run state. Prefer ascending seq to avoid sorting. */
export function foldSwarmBoard(
  posts: readonly PtsBoardPost[],
  upToSeq = Infinity,
  options: { expandAll?: boolean } = {},
) {
  const roster = new Map<string, Worker>();
  const edges = new Map<string, { from: string; to: string; count: number }>();
  const counts = { posts: 0, working: 0, waiting: 0, done: 0, retired: 0 };
  const ordered = posts.some((post, i) => i > 0 && posts[i - 1]!.seq > post.seq)
    ? [...posts].sort((a, b) => a.seq - b.seq)
    : posts;
  for (const post of ordered) {
    if (post.seq > upToSeq) continue;
    counts.posts++;
    const { kind, fromHandle, payload } = post;
    const author = roster.get(fromHandle);
    if (author) {
      author.postCount++;
      if (author.status !== "retired")
        author.status = kind === "wait" ? "waiting" : kind === "done" ? "done" : "working";
    }
    if (kind === "spawn" && payload.handle && payload.childThreadId) {
      roster.set(payload.handle, {
        handle: payload.handle,
        childThreadId: payload.childThreadId,
        group: payload.group ?? null,
        worktreeMode: payload.worktreeMode ?? "inherit",
        worktreeName: payload.worktreeName ?? null,
        status: "working",
        postCount: 0,
      });
    }
    if (kind === "retire") {
      const worker = roster.get(payload.handle ?? fromHandle);
      if (worker) worker.status = "retired";
      continue;
    }
    const targets = new Set(post.toHandles);
    if (targets.has("all")) {
      if (options.expandAll) targets.delete("all");
      for (const worker of roster.values()) {
        if (worker.handle === fromHandle || worker.status === "retired" || worker.status === "done")
          continue;
        if (worker.status === "waiting") worker.status = "working";
        if (options.expandAll) targets.add(worker.handle);
      }
    }
    for (const to of targets) {
      if (to === fromHandle) continue;
      const target = roster.get(to);
      if (target?.status === "waiting") target.status = "working";
      const key = fromHandle + ":" + to;
      const edge = edges.get(key) ?? { from: fromHandle, to, count: 0 };
      edge.count++;
      edges.set(key, edge);
    }
  }
  const workers = [...roster.values()];
  const groups = new Map<string, string[]>();
  const waitingHandles: string[] = [];
  for (const worker of workers) {
    counts[worker.status]++;
    if (worker.status === "waiting") waitingHandles.push(worker.handle);
    if (worker.group) {
      const members = groups.get(worker.group) ?? [];
      members.push(worker.handle);
      groups.set(worker.group, members);
    }
  }
  return {
    workers,
    groups: Object.fromEntries(groups),
    mentionEdges: [...edges.values()],
    waitingHandles,
    counts,
  };
}
