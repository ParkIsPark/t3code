import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import type {
  PtsBoardPost,
  PtsBoardPostKind,
  PtsProjectItemKind,
  PtsProjectSwarmSummary,
  PtsSwarmSettings,
} from "@t3tools/contracts/pts";
import type { WorkflowQuestionView } from "@t3tools/client-runtime/workflows";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { msg, type Msg } from "gt-react";

import type { SwarmWorker } from "./swarmGraphLayout";

export const SCALE_LABELS: Record<PtsSwarmSettings["defaultScale"], string | Msg> = {
  auto: msg({ context: "swarm work scale: the agent decides" })`Auto`,
  single: msg({ context: "swarm work scale: one agent" })`Single`,
  swarm: msg({ context: "swarm work scale: a lead with workers" })`Swarm`,
};

/** A weekly renewal changes the swarm settings, so the server takes only "Defer" without that right. */
export const renewalChoiceWritesSettings = (
  { abProposal }: Pick<WorkflowQuestionView, "abProposal">,
  choice: string,
) => abProposal?.cadence === "weekly" && choice !== "Defer";

/** The translation models the machine runs itself; any other model is typed in. */
export const LOCAL_TRANSLATION_MODELS = ["gemma-26b", "qwen-9b"];

export type WorkerStatus = SwarmWorker["status"];

/** A board's worker as the server sees it now; null while only an old wait post speaks for it. */
export type LiveWorker = Omit<SwarmWorker, "status"> & { readonly status: WorkerStatus | null };

/**
 * Takes each worker's status from the project's `summary`, which knows of stops, failures, and
 * waits that ended; posts do not. The two are polled apart, so a worker that posts newer than the
 * summary concern goes by those until the next one. `summary` is null while it loads.
 */
export function liveWorkers(
  workers: readonly SwarmWorker[],
  posts: readonly PtsBoardPost[],
  summary: Pick<PtsProjectSwarmSummary, "postCount" | "workerStatuses"> | null,
): readonly LiveWorker[] {
  const newer = summary === null ? [] : posts.slice(summary.postCount);
  return workers.map((worker) => {
    const moved = newer.some(
      ({ fromHandle, toHandles, payload }) =>
        fromHandle === worker.handle ||
        payload.handle === worker.handle ||
        toHandles.includes(worker.handle) ||
        toHandles.includes("all"),
    );
    const known = moved ? undefined : summary?.workerStatuses[worker.childThreadId];
    return { ...worker, status: known ?? (worker.status === "waiting" ? null : worker.status) };
  });
}

export const WORKER_STATUS_LABELS: Record<WorkerStatus, string | Msg> = {
  working: msg({ context: "swarm worker status" })`Working`,
  waiting: msg({ context: "swarm worker status" })`Waiting`,
  done: msg({ context: "swarm worker status" })`Done`,
  retired: msg({ context: "swarm worker status" })`Retired`,
};

export const WORKER_STATUS_DOTS: Record<WorkerStatus, string> = {
  working: "bg-primary",
  waiting: "bg-warning",
  done: "bg-success",
  retired: "bg-muted-foreground/40",
};

export const POST_KIND_LABELS: Record<PtsBoardPostKind, string | Msg> = {
  spawn: msg({ context: "swarm board post kind" })`Spawn`,
  message: msg({ context: "swarm board post kind" })`Message`,
  finding: msg({ context: "swarm board post kind" })`Finding`,
  decision: msg({ context: "swarm board post kind" })`Decision`,
  artifact: msg({ context: "swarm board post kind" })`Artifact`,
  wait: msg({ context: "swarm board post kind" })`Wait`,
  done: msg({ context: "swarm board post kind" })`Done`,
  retire: msg({ context: "swarm board post kind" })`Retire`,
};

/** Filled marks for posts that carry a result, hollow ones for the traffic between them. */
export const POST_KIND_DOTS: Record<PtsBoardPostKind, string> = {
  decision: "bg-primary",
  finding: "bg-info",
  artifact: "bg-success",
  wait: "bg-warning",
  spawn: "bg-muted-foreground/40",
  message: "bg-muted-foreground/40",
  done: "bg-muted-foreground/40",
  retire: "bg-muted-foreground/40",
};

export const isPromotableKind = (kind: PtsBoardPostKind): kind is PtsProjectItemKind =>
  kind === "decision" || kind === "finding" || kind === "artifact";

export const postText = (post: PtsBoardPost, showKorean: boolean) =>
  showKorean ? (post.translation?.ko?.body ?? post.summaryKo ?? post.body) : post.body;

/** Posts a Korean view still shows in English; ones the server would skip are not counted. */
export function untranslatedPosts(
  posts: readonly PtsBoardPost[],
  settings: Pick<PtsSwarmSettings, "translate"> | null,
) {
  const keepKorean = settings?.translate.keepKoreanArtifacts ?? true;
  return posts.filter((post) => !post.translation?.ko?.body && !(keepKorean && post.lang === "ko"));
}

export type ThreadTone = "attention" | "failed" | "working" | "waiting" | "idle";

export const THREAD_TONE_DOTS: Record<ThreadTone, string> = {
  attention: "bg-warning",
  failed: "bg-error",
  working: "bg-info",
  waiting: "bg-muted-foreground",
  idle: "bg-muted-foreground/40",
};

export const THREAD_TONE_LABELS: Record<ThreadTone, string | Msg> = {
  attention: msg({ context: "project thread status" })`Needs you`,
  failed: msg({ context: "project thread status" })`Failed`,
  working: msg({ context: "project thread status" })`Working`,
  waiting: msg({ context: "project thread status" })`Waiting`,
  idle: msg({ context: "project thread status" })`Idle`,
};

export const THREAD_TONES = ["attention", "failed", "working", "waiting", "idle"] as const;

export function threadTone(thread: EnvironmentThreadShell): ThreadTone {
  switch (resolveThreadListStatus(thread)) {
    case "approval":
    case "input":
    case "action":
    case "request":
      return "attention";
    case "failed":
    case "limited":
      return "failed";
    case "preparing":
    case "working":
      return "working";
    case "waiting":
      return "waiting";
    case "connecting":
    case "reconnecting":
    case "offline":
    case "ready":
      return "idle";
  }
}

/** A thread that stands on its own in its project: live, and not another thread's helper. */
export const isProjectThread = (thread: EnvironmentThreadShell) =>
  thread.archivedAt === null && thread.deletedAt === null && isListedThreadLineage(thread.lineage);

export const activeSwarmCount = (swarms: readonly PtsProjectSwarmSummary[] | null) =>
  swarms?.filter((swarm) => swarm.hasActiveSwarm).length ?? 0;
