import { CommandId, MessageId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL } from "@t3tools/contracts/model";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  PtsError,
  type PtsTestWatcherTriggerInput,
  type PtsTestWatcherTriggerResult,
  type PtsWatchersStatus,
} from "@t3tools/contracts/pts";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as Tasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Policy from "./ProjectRuntimePolicy.ts";
import * as Guard from "./PtsBusGuardProbe.ts";
import * as Renewal from "./PtsRenewalWorkflows.ts";
import * as Monitor from "./PtsStallMonitor.ts";
import * as Signals from "./PtsWatcherSignals.ts";

export class PtsWatcherService extends Context.Service<
  PtsWatcherService,
  {
    readonly getStatus: () => Effect.Effect<PtsWatchersStatus, PtsError>;
    readonly testWatcherTrigger: (
      input: PtsTestWatcherTriggerInput,
    ) => Effect.Effect<PtsTestWatcherTriggerResult, PtsError>;
    readonly ensureCiFailWatcher: (projectId: ProjectId) => Effect.Effect<ScheduledTask, PtsError>;
  }
>()("t3/pts/PtsWatcherService") {}

const decodeModel = Schema.decodeEffect(Schema.fromJsonString(ModelSelection));
const isPtsError = Schema.is(PtsError);
const watcherError = (cause: unknown) =>
  isPtsError(cause) ? cause : new PtsError({ message: "CI watcher operation failed.", cause });
const make = Effect.gen(function* () {
  const tasks = yield* Tasks.ScheduledTaskService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const signals = yield* Signals.PtsWatcherSignals;
  const monitor = yield* Monitor.PtsStallMonitor;
  const renewal = yield* Renewal.PtsRenewalWorkflows;
  const guard = yield* Guard.PtsBusGuardProbe;
  const sql = yield* SqlClient.SqlClient;
  const paused = yield* Policy.IsProjectPaused;
  const server = yield* ServerSettings.ServerSettingsService;
  const modelFor = Effect.fn("PtsWatcherService.modelFor")(function* (projectId: ProjectId) {
    const [project] = yield* sql<{
      selection: string | null;
    }>`SELECT default_model_selection_json AS selection FROM projection_projects WHERE project_id=${projectId} AND deleted_at IS NULL`;
    if (!project) return yield* new PtsError({ message: "Project not found." });
    if (project.selection) return yield* decodeModel(project.selection);
    const settings = resolveProjectSettings(yield* server.getSettings, projectId).settings;
    return (
      settings.defaultModelSelection ??
      settings.fallbackModelSelection ?? {
        instanceId: ProviderInstanceId.make("codex"),
        model: DEFAULT_MODEL,
      }
    );
  });
  const ciWatchers = Effect.fn("PtsWatcherService.ciWatchers")(function* () {
    const bindings = yield* sql<{
      task_id: string;
    }>`SELECT task_id FROM pts_watcher_bindings WHERE watcher_id=${Signals.watcherId}`;
    const bound = new Set(bindings.map((row) => row.task_id));
    return (yield* tasks.list()).tasks.filter((task) => bound.has(task.id));
  });
  const getStatus = Effect.fn("PtsWatcherService.getStatus")(function* () {
    const watchers = yield* ciWatchers();
    return {
      ciFailWatchers: watchers.map(
        ({ id, title, projectId, enabled, lastRunStatus, lastRunAt, nextRunAt }) => ({
          id,
          title,
          projectId,
          enabled,
          lastRunStatus,
          lastRunAt,
          nextRunAt,
        }),
      ),
      stallMonitor: yield* monitor.getStatus(),
      recentSignals: yield* signals.recent(),
      renewalWorkflows: yield* renewal.getStatus(),
      busGuard: yield* guard.getStatus(),
    };
  }, Effect.mapError(watcherError));
  const testWatcherTrigger = Effect.fn("PtsWatcherService.testWatcherTrigger")(
    function* (input: PtsTestWatcherTriggerInput) {
      const { projectId } = input;
      const empty = { threadId: null, triggerCount: 0, tokensUsed: 0 } as const;
      if (yield* paused(projectId)) return { ...empty, outcome: "paused" } as const;
      const summary = input.summary?.trim() || input.signalFingerprint?.trim() || "";
      const fingerprint = Signals.fingerprintOf(input.signalFingerprint?.trim() || summary);
      if (input.dryRunNoSignal || !fingerprint) return { ...empty, outcome: "no_signal" } as const;
      const existing = yield* signals.repeat(projectId, fingerprint, "manual");
      if (existing) return { ...existing, outcome: "deduplicated", tokensUsed: 0 } as const;
      const [row] = yield* sql<{ id: string }>`SELECT lower(hex(randomblob(16))) AS id`;
      const threadId = ThreadId.make("pts-ci:" + row!.id);
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create:" + threadId),
        threadId,
        projectId,
        title: "[CI Fail] " + Array.from(Signals.fingerprintOf(summary)).slice(0, 240).join(""),
        modelSelection: yield* modelFor(projectId),
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "system",
        creationSource: "server",
        initialContext: { messageId: MessageId.make("signal:" + threadId), text: summary },
      });
      yield* signals.record(projectId, fingerprint, summary, threadId);
      return { outcome: "opened", threadId, triggerCount: 1, tokensUsed: 0 } as const;
    },
    (effect, input) => signals.withLock(input.projectId, effect),
    Effect.mapError(watcherError),
  );
  const ensureCiFailWatcher = Effect.fn("PtsWatcherService.ensureCiFailWatcher")(
    function* (projectId: ProjectId) {
      const existing = (yield* ciWatchers()).find((t) => t.projectId === projectId);
      if (existing) return existing;
      const task = (yield* tasks.upsert({
        projectId,
        title: Signals.watcherId,
        enabled: true,
        workspaceStrategy: { type: "root" },
        threadMode: "new_thread",
        schedule: { type: "interval", everyMs: 60000 },
        runtimeMode: "approval-required",
        interactionMode: "default",
        modelSelection: yield* modelFor(projectId),
        gateScript:
          'gh run list --limit 5 --json databaseId,conclusion --jq "first(.[] | select(.conclusion == \\"failure\\") | .databaseId) // error(\\"no failure\\")"',
        prompt:
          "Inspect the latest failed GitHub Actions run for this project and summarize the failure.",
      })).task;
      yield* sql`INSERT INTO pts_watcher_bindings(task_id,watcher_id,project_id,created_at)
        VALUES(${task.id},${Signals.watcherId},${task.projectId},${task.createdAt})`;
      return task;
    },
    sql.withTransaction,
    (effect, projectId) => signals.withLock(projectId, effect),
    Effect.mapError(watcherError),
  );
  return PtsWatcherService.of({ getStatus, testWatcherTrigger, ensureCiFailWatcher });
});
export const layer = Layer.effect(PtsWatcherService, make).pipe(Layer.provide(Signals.layer));
