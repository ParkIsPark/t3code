import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ModelSelection } from "./modelSelection.ts";
import { EnvironmentId, MessageId, ProjectId, RunId, ThreadId } from "./baseSchemas.ts";

export const PtsBoardPostKind = Schema.Literals([
  "spawn",
  "message",
  "finding",
  "decision",
  "artifact",
  "wait",
  "done",
  "retire",
]);
export type PtsBoardPostKind = typeof PtsBoardPostKind.Type;
export const PtsProjectItemKind = Schema.Literals(["decision", "finding", "artifact"]);
export type PtsProjectItemKind = typeof PtsProjectItemKind.Type;
export const PtsWorktreeMode = Schema.Literals(["inherit", "branch", "share"]);
export type PtsWorktreeMode = typeof PtsWorktreeMode.Type;

const handle = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,64}$/));
const seq = Schema.Int.check(Schema.isGreaterThan(0));
const body = Schema.NonEmptyString.check(Schema.isMaxLength(8000));
const title = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const payload = Schema.Struct({
  handle: Schema.optionalKey(handle),
  childThreadId: Schema.optionalKey(ThreadId),
  group: Schema.optionalKey(title),
  worktreeMode: Schema.optionalKey(PtsWorktreeMode),
  worktreeName: Schema.optionalKey(title),
  title: Schema.optionalKey(title),
  path: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048))),
});
export const PtsBoardPost = Schema.Struct({
  threadId: ThreadId,
  seq,
  kind: PtsBoardPostKind,
  fromHandle: handle,
  toHandles: Schema.Array(handle),
  body,
  payload,
  lang: Schema.String,
  summaryKo: Schema.NullOr(body),
  translation: Schema.NullOr(
    Schema.Record(
      Schema.String,
      Schema.Struct({ body: Schema.String, model: Schema.String, at: Schema.String }),
    ),
  ),
  createdAt: Schema.String,
});
export type PtsBoardPost = typeof PtsBoardPost.Type;

export const PtsListProjectSwarms = Schema.Struct({ projectId: ProjectId });
export type PtsListProjectSwarms = typeof PtsListProjectSwarms.Type;
export const PtsProjectSwarmSummary = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  postCount: Schema.Int,
  totalWorkers: Schema.Int,
  workingWorkers: Schema.Int,
  waitingWorkers: Schema.Int,
  activeWaitChildThreadIds: Schema.Array(ThreadId),
  workerStatuses: Schema.Record(
    ThreadId,
    Schema.Literals(["working", "waiting", "done", "retired"]),
  ),
  doneWorkers: Schema.Int,
  retiredWorkers: Schema.Int,
  hasActiveSwarm: Schema.Boolean,
  latestPost: Schema.NullOr(PtsBoardPost),
  updatedAt: Schema.String,
});
export type PtsProjectSwarmSummary = typeof PtsProjectSwarmSummary.Type;

export const PtsTranslatePostsInput = Schema.Struct({
  threadId: ThreadId,
  seqs: Schema.optionalKey(Schema.Array(seq).check(Schema.isMaxLength(200))),
  targetLang: Schema.optionalKey(Schema.Literals(["ko"])),
  modelOverride: Schema.optionalKey(title),
});
export type PtsTranslatePostsInput = typeof PtsTranslatePostsInput.Type;
export const PtsTranslatePostsResult = Schema.Struct({
  posts: Schema.Array(PtsBoardPost),
  translatedCount: Schema.Int,
  cachedCount: Schema.Int,
  skippedCount: Schema.Int,
  unavailableReason: Schema.NullOr(Schema.String),
});
export type PtsTranslatePostsResult = typeof PtsTranslatePostsResult.Type;

export const PtsPinnedFile = Schema.Struct({
  path: Schema.NonEmptyString.check(Schema.isMaxLength(2048)),
  label: Schema.optionalKey(title),
});
export type PtsPinnedFile = typeof PtsPinnedFile.Type;
export const PtsPinnedArtifact = Schema.Struct({
  id: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  title,
  path: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(2048)))),
  content: Schema.String.check(Schema.isMaxLength(65536)),
  sourceThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  createdAt: Schema.String,
});
export type PtsPinnedArtifact = typeof PtsPinnedArtifact.Type;
const notificationMode = Schema.Literals(["all", "mentions", "off"]);
const threadNotificationMode = Schema.Literals(["approval", "all", "off"]);
export const PtsProjectNotifications = Schema.Struct({
  project: notificationMode.pipe(Schema.withDecodingDefault(Effect.succeed("all" as const))),
  coordinator: notificationMode.pipe(Schema.withDecodingDefault(Effect.succeed("all" as const))),
  threads: threadNotificationMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("approval" as const)),
  ),
});
export type PtsProjectNotifications = typeof PtsProjectNotifications.Type;
export const PtsProjectOptions = Schema.Struct({
  coordinatorModel: Schema.NullOr(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  notifications: PtsProjectNotifications.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  autoResumeOnLimitReset: Schema.NullOr(Schema.Boolean).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  allowCrossProjectChat: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  defaultWorktreeMode: PtsWorktreeMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("share" as const)),
  ),
});
export type PtsProjectOptions = typeof PtsProjectOptions.Type;
export const PtsProjectOptionsPatch = Schema.Struct({
  coordinatorModel: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  notifications: Schema.optionalKey(
    Schema.Struct({
      project: Schema.optionalKey(notificationMode),
      coordinator: Schema.optionalKey(notificationMode),
      threads: Schema.optionalKey(threadNotificationMode),
    }),
  ),
  autoResumeOnLimitReset: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  allowCrossProjectChat: Schema.optionalKey(Schema.Boolean),
  defaultWorktreeMode: Schema.optionalKey(PtsWorktreeMode),
});
export type PtsProjectOptionsPatch = typeof PtsProjectOptionsPatch.Type;

export const PtsProjectMeta = Schema.Struct({
  options: PtsProjectOptions,
  projectId: ProjectId,
  coordinatorThreadId: Schema.NullOr(ThreadId),
  instructions: Schema.String,
  initialGoal: Schema.String,
  pinnedFiles: Schema.Array(PtsPinnedFile),
  pinnedArtifacts: Schema.Array(PtsPinnedArtifact),
  pausedAt: Schema.NullOr(Schema.String),
});
export type PtsProjectMeta = typeof PtsProjectMeta.Type;
export const PtsGetProjectMeta = Schema.Struct({ projectId: ProjectId });
export type PtsGetProjectMeta = typeof PtsGetProjectMeta.Type;
export const PtsPatchProjectMeta = Schema.Struct({
  options: Schema.optionalKey(PtsProjectOptionsPatch),
  projectId: ProjectId,
  coordinatorThreadId: Schema.optionalKey(PtsProjectMeta.fields.coordinatorThreadId),
  instructions: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32768))),
  initialGoal: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8000))),
  pinnedFiles: Schema.optionalKey(PtsProjectMeta.fields.pinnedFiles.check(Schema.isMaxLength(100))),
  pinnedArtifacts: Schema.optionalKey(
    PtsProjectMeta.fields.pinnedArtifacts.check(Schema.isMaxLength(50)),
  ),
  addPinnedFile: Schema.optionalKey(PtsPinnedFile),
  removePinnedFilePath: Schema.optionalKey(PtsPinnedFile.fields.path),
  upsertPinnedArtifact: Schema.optionalKey(PtsPinnedArtifact),
  removePinnedArtifactId: Schema.optionalKey(PtsPinnedArtifact.fields.id),
  updatePinnedArtifactContent: Schema.optionalKey(
    Schema.Struct({ id: PtsPinnedArtifact.fields.id, content: PtsPinnedArtifact.fields.content }),
  ),
  togglePinnedArtifactTask: Schema.optionalKey(
    Schema.Struct({
      id: PtsPinnedArtifact.fields.id,
      markerOffset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      checked: Schema.Boolean,
      expectedLabel: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
    }),
  ),
  pausedAt: Schema.optionalKey(PtsProjectMeta.fields.pausedAt),
});
export type PtsPatchProjectMeta = typeof PtsPatchProjectMeta.Type;

export const PtsCrossProjectMessage = Schema.Struct({
  id: Schema.String,
  targetProjectId: ProjectId,
  targetThreadId: ThreadId,
  messageId: MessageId,
  sourceProjectId: Schema.NullOr(ProjectId),
  sourceEnvironmentId: Schema.NullOr(EnvironmentId).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  sourceProjectTitle: Schema.String,
  sourceThreadId: ThreadId,
  sourceThreadTitle: Schema.String,
  senderProviderInstanceId: Schema.NullOr(Schema.String),
  senderModel: Schema.NullOr(Schema.String),
  senderLabel: Schema.String,
  bodyPreview: Schema.String,
  createdAt: Schema.String,
});
export type PtsCrossProjectMessage = typeof PtsCrossProjectMessage.Type;
export const PtsListCrossProjectMessages = Schema.Struct({
  projectId: ProjectId,
  targetThreadId: Schema.optionalKey(ThreadId),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export type PtsListCrossProjectMessages = typeof PtsListCrossProjectMessages.Type;
export const PtsSendCrossProjectMessage = Schema.Struct({
  targetProjectId: ProjectId,
  sourceProjectId: ProjectId,
  sourceThreadId: ThreadId,
  message: body,
});
export type PtsSendCrossProjectMessage = typeof PtsSendCrossProjectMessage.Type;
export const PtsRestartCoordinator = Schema.Struct({ projectId: ProjectId });
export type PtsRestartCoordinator = typeof PtsRestartCoordinator.Type;
export const PtsRestartCoordinatorResult = Schema.Struct({
  coordinatorThreadId: ThreadId,
  meta: PtsProjectMeta,
});
export type PtsRestartCoordinatorResult = typeof PtsRestartCoordinatorResult.Type;
export const PtsProjectSendInput = Schema.Struct({
  targetProjectId: Schema.optionalKey(ProjectId),
  targetProjectName: Schema.optionalKey(title),
  message: body,
  mode: Schema.optionalKey(Schema.Literals(["auto", "steer", "queue", "restart"])),
  clientRequestId: Schema.optionalKey(title),
});
export type PtsProjectSendInput = typeof PtsProjectSendInput.Type;
export const PtsProjectSendResult = Schema.Struct({
  targetProjectId: ProjectId,
  threadId: ThreadId,
  messageId: MessageId,
  runId: RunId,
  delivery: Schema.Literals(["started", "queued", "steered", "restarted"]),
});
export type PtsProjectSendResult = typeof PtsProjectSendResult.Type;
export const PtsGetProjectUsage = Schema.Struct({ projectId: ProjectId });
export type PtsGetProjectUsage = typeof PtsGetProjectUsage.Type;
export const PtsProjectUsageSummary = Schema.Struct({
  projectWeeklyTokens: Schema.Number,
  totalWeeklyTokens: Schema.Number,
  weeklySharePercent: Schema.Number,
  topThreads: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      title: Schema.String,
      tokens: Schema.Number,
      updatedAt: Schema.String,
    }),
  ),
});
export type PtsProjectUsageSummary = typeof PtsProjectUsageSummary.Type;

export const PtsProjectItem = Schema.Struct({
  id: Schema.String,
  projectId: ProjectId,
  kind: PtsProjectItemKind,
  title,
  body: Schema.String,
  sourceThreadId: Schema.NullOr(ThreadId),
  sourceSeq: Schema.NullOr(seq),
  createdAt: Schema.String,
  removedAt: Schema.NullOr(Schema.String),
});
export type PtsProjectItem = typeof PtsProjectItem.Type;

const translationFields = {
  when: Schema.Literals(["demand", "auto", "off"]),
  model: title,
  targets: Schema.Array(Schema.Literals(["board", "activity"])),
  keepKoreanArtifacts: Schema.Boolean,
};
export const PtsWorkScale = Schema.Literals(["auto", "single", "swarm"]);
export type PtsWorkScale = typeof PtsWorkScale.Type;
export const PtsGetThreadScale = Schema.Struct({ threadId: ThreadId });
export const PtsThreadScale = Schema.Struct({ threadId: ThreadId, scale: PtsWorkScale });
export type PtsThreadScale = typeof PtsThreadScale.Type;
export const PtsSetThreadScale = PtsThreadScale;
export const PtsLockSummary = Schema.Struct({
  status: Schema.Literals(["connected", "offline", "unavailable"]),
  activeLockCount: Schema.Int,
  lockResources: Schema.Array(Schema.String),
  overBudget: Schema.Boolean,
});
export type PtsLockSummary = typeof PtsLockSummary.Type;
const settingsFields = {
  language: Schema.Literals(["en", "user"]),
  defaultScale: PtsWorkScale,
  maxWorking: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 8 })),
  retireAfterMinutes: Schema.Literals([5, 10, 30]),
  pingPongLimit: Schema.Literals([2, 3, 5]),
  review: Schema.Literals(["cross", "single", "skip-small"]),
  worktree: Schema.Literals(["share", "branch"]),
  promotable: Schema.Array(PtsProjectItemKind),
  boardRetention: Schema.Literals(["thread", "summary-30d"]),
};

const translate = Schema.Struct({
  when: translationFields.when.pipe(Schema.withDecodingDefault(Effect.succeed("demand" as const))),
  model: translationFields.model.pipe(
    Schema.withDecodingDefault(Effect.succeed("gemma-26b" as const)),
  ),
  targets: translationFields.targets.pipe(
    Schema.withDecodingDefault(Effect.succeed(["board", "activity"] as const)),
  ),
  keepKoreanArtifacts: translationFields.keepKoreanArtifacts.pipe(
    Schema.withDecodingDefault(Effect.succeed(true as const)),
  ),
});
const intRange = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
export const PtsAgentBusAddress = Schema.String.check(
  Schema.isPattern(/^(codex|claude|gemini|gemini-cli):[a-zA-Z0-9._-]{1,128}$/),
);
const resourceFields = {
  enforcementMode: Schema.Literals(["observe", "block"]),
  maxRamPercent: intRange(20, 95),
  maxVramPercent: intRange(20, 95),
  maxCpuPercent: intRange(20, 100),
  estimatedSessionRamMb: intRange(128, 16384),
  estimatedLocalModelVramMb: intRange(512, 49152),
};
const optionalMetricStatus = Schema.Literals(["ok", "warn", "exceeded", "unavailable"]);
const resource = Schema.NonEmptyString.check(Schema.isMaxLength(64));
export const PtsResourceBudgetSettings = Schema.Struct({
  enforcementMode: resourceFields.enforcementMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("observe" as const)),
  ),
  maxRamPercent: resourceFields.maxRamPercent.pipe(Schema.withDecodingDefault(Effect.succeed(85))),
  maxVramPercent: resourceFields.maxVramPercent.pipe(
    Schema.withDecodingDefault(Effect.succeed(90)),
  ),
  maxCpuPercent: resourceFields.maxCpuPercent.pipe(Schema.withDecodingDefault(Effect.succeed(90))),
  estimatedSessionRamMb: resourceFields.estimatedSessionRamMb.pipe(
    Schema.withDecodingDefault(Effect.succeed(1024)),
  ),
  estimatedLocalModelVramMb: resourceFields.estimatedLocalModelVramMb.pipe(
    Schema.withDecodingDefault(Effect.succeed(8192)),
  ),
});
export type PtsResourceBudgetSettings = typeof PtsResourceBudgetSettings.Type;
export const PtsGpuDevice = Schema.Struct({
  index: Schema.Int,
  name: Schema.String,
  vramUsedMb: Schema.Int,
  vramTotalMb: Schema.Int,
  utilizationPercent: Schema.NullOr(Schema.Number),
  temperatureC: Schema.NullOr(Schema.Number),
});
export type PtsGpuDevice = typeof PtsGpuDevice.Type;
export const PtsGpuProcess = Schema.Struct({
  pid: Schema.Int,
  name: Schema.String,
  vramUsedMb: Schema.NullOr(Schema.Int),
});
export type PtsGpuProcess = typeof PtsGpuProcess.Type;
export const PtsBusLockHolder = Schema.Struct({
  address: Schema.String,
  name: Schema.String,
  note: Schema.String,
  since: Schema.String,
  renewedAt: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.String),
  state: Schema.NullOr(Schema.Literals(["active", "offered"])),
  offeredAt: Schema.NullOr(Schema.String),
  acceptBy: Schema.NullOr(Schema.String),
});
export type PtsBusLockHolder = typeof PtsBusLockHolder.Type;
export const PtsBusLockQueueEntry = Schema.Struct({
  address: Schema.String,
  name: Schema.String,
  note: Schema.String,
  queuedAt: Schema.String,
});
export type PtsBusLockQueueEntry = typeof PtsBusLockQueueEntry.Type;
export const PtsBusLockEntry = Schema.Struct({
  resource: Schema.String,
  holder: PtsBusLockHolder,
  queue: Schema.Array(PtsBusLockQueueEntry),
});
export type PtsBusLockEntry = typeof PtsBusLockEntry.Type;
export const PtsPreSpawnDecision = Schema.Struct({
  at: Schema.String,
  threadId: Schema.NullOr(ThreadId),
  driver: Schema.String,
  model: Schema.String,
  outcome: Schema.Literals(["allowed", "warned", "blocked"]),
  reason: Schema.String,
  projectedRamPercent: Schema.Number,
  projectedVramPercent: Schema.NullOr(Schema.Number),
});
export type PtsPreSpawnDecision = typeof PtsPreSpawnDecision.Type;
export const PtsResourceSnapshot = Schema.Struct({
  sampledAt: Schema.String,
  host: Schema.Struct({
    cpuPercent: Schema.NullOr(Schema.Number),
    cpuCount: Schema.Int,
    ramUsedMb: Schema.Int,
    ramTotalMb: Schema.Int,
    ramPercent: Schema.Number,
  }),
  gpu: Schema.Struct({
    available: Schema.Boolean,
    reason: Schema.NullOr(Schema.String),
    gpus: Schema.Array(PtsGpuDevice),
    totalVramUsedMb: Schema.Int,
    totalVramMb: Schema.Int,
    vramPercent: Schema.NullOr(Schema.Number),
    processes: Schema.Array(PtsGpuProcess),
  }),
  budget: Schema.Struct({
    settings: PtsResourceBudgetSettings,
    ramStatus: Schema.Literals(["ok", "warn", "exceeded"]),
    vramStatus: optionalMetricStatus,
    cpuStatus: optionalMetricStatus,
    projectedNewSessionRamPercent: Schema.Number,
    wouldBlockNewSession: Schema.Boolean,
    warnings: Schema.Array(Schema.String),
  }),
  locks: Schema.Struct({
    status: Schema.Literals(["connected", "offline", "unavailable"]),
    reason: Schema.NullOr(Schema.String),
    selfAddress: Schema.String,
    locks: Schema.Array(PtsBusLockEntry),
  }),
  recentDecisions: Schema.Array(PtsPreSpawnDecision).check(Schema.isMaxLength(20)),
});
export type PtsResourceSnapshot = typeof PtsResourceSnapshot.Type;
export const PtsAcquireLock = Schema.Struct({
  resource,
  note: body,
  leaseMinutes: Schema.optionalKey(intRange(1, 240)),
});
export type PtsAcquireLock = typeof PtsAcquireLock.Type;
export const PtsAcquireLockResult = Schema.Struct({
  granted: Schema.Boolean,
  renewed: Schema.Boolean,
  queued: Schema.Boolean,
  position: Schema.NullOr(Schema.Int),
  resource: Schema.String,
  expiresAt: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String),
  holder: Schema.NullOr(PtsBusLockHolder),
});
export type PtsAcquireLockResult = typeof PtsAcquireLockResult.Type;
export const PtsReleaseLock = Schema.Struct({
  resource,
});
export type PtsReleaseLock = typeof PtsReleaseLock.Type;
export const PtsReleaseLockResult = Schema.Struct({
  released: Schema.Boolean,
  resource: Schema.String,
  queued: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
});
export type PtsReleaseLockResult = typeof PtsReleaseLockResult.Type;
export const PtsRequestLockRelease = Schema.Struct({
  resource,
  reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8000))),
});
export type PtsRequestLockRelease = typeof PtsRequestLockRelease.Type;
export const PtsRequestLockReleaseResult = Schema.Struct({
  outcome: Schema.Literals(["released", "notified_holder", "not_locked", "non_deliverable_holder"]),
  resource: Schema.String,
  holderAddress: Schema.NullOr(Schema.String),
  holderAlive: Schema.NullOr(Schema.Boolean),
  message: Schema.String,
});
export type PtsRequestLockReleaseResult = typeof PtsRequestLockReleaseResult.Type;

export const PtsSwarmSettings = Schema.Struct({
  resources: PtsResourceBudgetSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  language: settingsFields.language.pipe(Schema.withDecodingDefault(Effect.succeed("en" as const))),
  translate: translate.pipe(Schema.withDecodingDefault(Effect.succeed({} as const))),
  defaultScale: settingsFields.defaultScale.pipe(
    Schema.withDecodingDefault(Effect.succeed("auto" as const)),
  ),
  maxWorking: settingsFields.maxWorking.pipe(
    Schema.withDecodingDefault(Effect.succeed(4 as const)),
  ),
  retireAfterMinutes: settingsFields.retireAfterMinutes.pipe(
    Schema.withDecodingDefault(Effect.succeed(10 as const)),
  ),
  pingPongLimit: settingsFields.pingPongLimit.pipe(
    Schema.withDecodingDefault(Effect.succeed(3 as const)),
  ),
  review: settingsFields.review.pipe(Schema.withDecodingDefault(Effect.succeed("cross" as const))),
  worktree: settingsFields.worktree.pipe(
    Schema.withDecodingDefault(Effect.succeed("share" as const)),
  ),
  promotable: settingsFields.promotable.pipe(
    Schema.withDecodingDefault(Effect.succeed(["decision", "finding", "artifact"] as const)),
  ),
  boardRetention: settingsFields.boardRetention.pipe(
    Schema.withDecodingDefault(Effect.succeed("thread" as const)),
  ),
});
export type PtsSwarmSettings = typeof PtsSwarmSettings.Type;
export const PtsSettingsPatch = Schema.Struct({
  resources: Schema.optionalKey(
    Schema.Struct({
      enforcementMode: Schema.optionalKey(resourceFields.enforcementMode),
      maxRamPercent: Schema.optionalKey(resourceFields.maxRamPercent),
      maxVramPercent: Schema.optionalKey(resourceFields.maxVramPercent),
      maxCpuPercent: Schema.optionalKey(resourceFields.maxCpuPercent),
      estimatedSessionRamMb: Schema.optionalKey(resourceFields.estimatedSessionRamMb),
      estimatedLocalModelVramMb: Schema.optionalKey(resourceFields.estimatedLocalModelVramMb),
    }),
  ),
  language: Schema.optionalKey(settingsFields.language),
  translate: Schema.optionalKey(
    Schema.Struct({
      when: Schema.optionalKey(translationFields.when),
      model: Schema.optionalKey(translationFields.model),
      targets: Schema.optionalKey(translationFields.targets),
      keepKoreanArtifacts: Schema.optionalKey(translationFields.keepKoreanArtifacts),
    }),
  ),
  defaultScale: Schema.optionalKey(settingsFields.defaultScale),
  maxWorking: Schema.optionalKey(settingsFields.maxWorking),
  retireAfterMinutes: Schema.optionalKey(settingsFields.retireAfterMinutes),
  pingPongLimit: Schema.optionalKey(settingsFields.pingPongLimit),
  review: Schema.optionalKey(settingsFields.review),
  worktree: Schema.optionalKey(settingsFields.worktree),
  promotable: Schema.optionalKey(settingsFields.promotable),
  boardRetention: Schema.optionalKey(settingsFields.boardRetention),
});
export type PtsSettingsPatch = typeof PtsSettingsPatch.Type;

export const PtsPostInput = Schema.Struct({
  kind: Schema.Literals(["spawn", "message", "finding", "decision", "artifact", "done", "retire"]),
  body,
  toHandles: Schema.optionalKey(Schema.Array(handle).check(Schema.isMaxLength(32))),
  payload: Schema.optionalKey(payload),
  summaryKo: Schema.optionalKey(body),
  lang: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(32))),
});
export const PtsPostResult = Schema.Struct({
  seq,
  escalated: Schema.Boolean,
  warning: Schema.NullOr(Schema.String),
  woken: Schema.Array(handle),
});
export const PtsReadInput = Schema.Struct({
  seqs: Schema.optionalKey(Schema.Array(seq).check(Schema.isMaxLength(100))),
  sinceSeq: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  maxTokens: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 128, maximum: 2000 })),
  ),
});
export const PtsReadResult = Schema.Struct({
  posts: Schema.Array(PtsBoardPost),
  truncated: Schema.Boolean,
});
export const PtsWaitInput = Schema.Struct({
  body: Schema.optionalKey(body),
  sinceSeq: PtsReadInput.fields.sinceSeq,
});
export const PtsWaitResult = Schema.Struct({
  waited: Schema.Boolean,
  unreadMentions: Schema.Int,
  seq: Schema.NullOr(seq),
  message: Schema.String,
});
export const PtsSource = Schema.Struct({ seq });
export const PtsBoardSource = Schema.Struct({ threadId: ThreadId, seq });
export const PtsListPosts = Schema.Struct({
  threadId: ThreadId,
  sinceSeq: PtsReadInput.fields.sinceSeq,
});
export const PtsListItems = Schema.Struct({
  projectId: ProjectId,
  includeRemoved: Schema.optionalKey(Schema.Boolean),
});
export const PtsItemKey = Schema.Struct({ projectId: ProjectId, id: Schema.NonEmptyString });
export const PtsRecordDecision = Schema.Struct({
  projectId: ProjectId,
  title,
  body: Schema.optionalKey(body),
});
export class PtsError extends Schema.TaggedError<PtsError>()("PtsError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export const PtsStallMonitorStatus = Schema.Struct({
  status: Schema.Literals(["running", "idle"]),
  retireAfterMinutes: settingsFields.retireAfterMinutes,
  lastTickAt: Schema.NullOr(Schema.String),
  checkedSwarms: Schema.Int,
  retiredCount: Schema.Int,
  pausedProjectsSkipped: Schema.Int,
});
export type PtsStallMonitorStatus = typeof PtsStallMonitorStatus.Type;

const taskStatus = Schema.Literals([
  "not_installed",
  "unavailable",
  "disabled",
  "running",
  "ready",
]);
export const PtsBusGuardStatus = Schema.Struct({
  status: taskStatus,
  taskName: Schema.Literal("bus-guard"),
  detail: Schema.String,
  agentBusStatus: taskStatus,
  checkedAt: Schema.String,
});
export type PtsBusGuardStatus = typeof PtsBusGuardStatus.Type;

export const PtsRenewalSnapshot = Schema.Struct({
  id: Schema.String,
  runId: Schema.String,
  cadence: Schema.Literals(["weekly", "monthly"]),
  targetKind: Schema.Literals(["pts-settings", "project-instructions", "project-items"]),
  targetId: Schema.String,
  choice: Schema.String,
  summary: Schema.String,
  appliedAt: Schema.String,
  revertedAt: Schema.NullOr(Schema.String),
});
export type PtsRenewalSnapshot = typeof PtsRenewalSnapshot.Type;
export const PtsRenewalWorkflowsStatus = Schema.Struct({
  installBlockedReason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  weeklyInstalled: Schema.Boolean,
  monthlyInstalled: Schema.Boolean,
  workflowsEnabled: Schema.Boolean,
  recentSnapshots: Schema.Array(PtsRenewalSnapshot),
});
export type PtsRenewalWorkflowsStatus = typeof PtsRenewalWorkflowsStatus.Type;

export const PtsWatcherSignal = Schema.Struct({
  id: Schema.String,
  watcherId: Schema.String,
  projectId: ProjectId,
  fingerprint: Schema.String,
  threadId: Schema.NullOr(ThreadId),
  summary: Schema.String,
  triggerCount: Schema.Int,
  firstSeenAt: Schema.String,
  lastSeenAt: Schema.String,
});
export type PtsWatcherSignal = typeof PtsWatcherSignal.Type;
export const PtsWatchersStatus = Schema.Struct({
  ciFailWatchers: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      projectId: ProjectId,
      enabled: Schema.Boolean,
      lastRunStatus: Schema.String,
      lastRunAt: Schema.NullOr(Schema.String),
      nextRunAt: Schema.NullOr(Schema.String),
    }),
  ),
  stallMonitor: PtsStallMonitorStatus,
  busGuard: PtsBusGuardStatus,
  recentSignals: Schema.Array(PtsWatcherSignal),
  renewalWorkflows: PtsRenewalWorkflowsStatus,
});
export type PtsWatchersStatus = typeof PtsWatchersStatus.Type;
const signalText = Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(4096))));
export const PtsTestWatcherTriggerInput = Schema.Struct({
  watcherId: Schema.Literal("ci-fail-watcher"),
  projectId: ProjectId,
  signalFingerprint: signalText,
  summary: signalText,
  dryRunNoSignal: Schema.optionalKey(Schema.Boolean),
});
export type PtsTestWatcherTriggerInput = typeof PtsTestWatcherTriggerInput.Type;
export const PtsTestWatcherTriggerResult = Schema.Struct({
  outcome: Schema.Literals(["paused", "no_signal", "deduplicated", "opened"]),
  threadId: Schema.NullOr(ThreadId),
  triggerCount: Schema.Int,
  tokensUsed: Schema.Literal(0),
});
export type PtsTestWatcherTriggerResult = typeof PtsTestWatcherTriggerResult.Type;
