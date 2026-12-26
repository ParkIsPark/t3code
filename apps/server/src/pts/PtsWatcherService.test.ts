import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Harness from "../../testkit/PtsWatchersHarness.ts";
import * as Config from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as WorkflowRuntime from "../workflows/WorkflowRuntime.ts";
import * as WorkflowEngine from "../workflows/WorkflowEngine.ts";
import { WorkflowAgents, WorkflowAgentError } from "../workflows/WorkflowAgents.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as Watchers from "./PtsWatcherService.ts";
import * as Renewal from "./PtsRenewalWorkflows.ts";
import * as Settings from "./PtsSettingsService.ts";
import * as Meta from "./PtsProjectMetaService.ts";

const input = { projectId: Harness.projectId, watcherId: "ci-fail-watcher" } as const;
it.effect(
  "opens one real thread with context but no turn, and replaces it only after archive",
  () =>
    Effect.gen(function* () {
      yield* Harness.seed;
      const watchers = yield* Watchers.PtsWatcherService;
      const sql = yield* SqlClient.SqlClient;
      const engine = yield* Orchestrator.OrchestratorV2;
      const [first, again] = yield* Effect.forEach(
        ["build  7", " build 7 "],
        (signalFingerprint) =>
          watchers.testWatcherTrigger({ ...input, signalFingerprint, summary: "unit tests" }),
        { concurrency: 2 },
      );
      assert.equal(first?.outcome, "opened");
      assert.equal(first?.tokensUsed, 0);
      assert.isNotNull(first?.threadId);
      const id = first!.threadId!;
      assert.deepEqual(again, {
        outcome: "deduplicated",
        threadId: id,
        triggerCount: 2,
        tokensUsed: 0,
      });
      assert.lengthOf(
        yield* sql`SELECT * FROM orchestration_v2_projection_threads WHERE project_id=${input.projectId}`,
        1,
      );
      const { messages, runs } = yield* engine.getThreadRecords(id, ["messages", "runs"]);
      assert.equal(messages[0]?.text, "unit tests");
      assert.equal(messages[0]?.role, "system");
      assert.lengthOf(runs, 0);
      yield* engine.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("archive"),
        threadId: id,
      });
      const replacement = yield* watchers.testWatcherTrigger({ ...input, summary: "build 7" });
      assert.equal(replacement.outcome, "opened");
      assert.notEqual(replacement.threadId, id);
      assert.equal(replacement.triggerCount, 1);
      const task = yield* watchers.ensureCiFailWatcher(input.projectId);
      assert.deepEqual(task.schedule, { type: "interval", everyMs: 60000 });
      assert.include(task.gateScript!, "--limit 5");
      assert.include(task.gateScript!, "// error(");
      yield* sql`UPDATE scheduled_tasks SET title='renamed' WHERE task_id=${task.id}`;
      yield* sql`UPDATE pts_watcher_bindings SET project_id='old-project' WHERE task_id=${task.id}`;
      assert.equal((yield* watchers.ensureCiFailWatcher(input.projectId)).id, task.id);
      const renewal = yield* Renewal.PtsRenewalWorkflows;
      const source = { threadId: replacement.threadId!, seq: 1 };
      yield* sql`INSERT INTO pts_board_posts(thread_id,seq,kind,from_handle,to_json,body,created_at)
        VALUES(${source.threadId},1,'finding','lead','[]','Build failure','2026-01-01T00:00:00.000Z')`;
      const promotion = yield* renewal.recordRenewalSnapshot({
        runId: "cleanup",
        cadence: "monthly",
        targetId: input.projectId,
        targetKind: "project-items",
        before: [{ ...source, promoted: true }],
        after: [{ ...source, promoted: false }],
        choice: "Apply A",
        summary: "Review build failures",
      });
      yield* renewal.undoRenewalSnapshot(promotion.id);
      assert.lengthOf(
        yield* sql`SELECT id FROM pts_project_items WHERE removed_at IS NULL AND project_id=${input.projectId}`,
        1,
      );
      const status = yield* watchers.getStatus();
      assert.lengthOf(status.ciFailWatchers, 1);
      assert.deepInclude(status.ciFailWatchers[0]!, { id: task.id, projectId: input.projectId });
      assert.equal(status.recentSignals[0]?.threadId, replacement.threadId);
    }).pipe(Effect.provide(Harness.layer)),
);

it.effect("does no work without a signal or when paused", () =>
  Effect.gen(function* () {
    yield* Harness.seed;
    const service = yield* Watchers.PtsWatcherService;
    const sql = yield* SqlClient.SqlClient;
    const empty = { threadId: null, tokensUsed: 0, triggerCount: 0 } as const;
    for (const fields of [
      { summary: "fail", dryRunNoSignal: true },
      { signalFingerprint: " ", summary: "" },
    ]) {
      assert.deepEqual(yield* service.testWatcherTrigger({ ...input, ...fields }), {
        ...empty,
        outcome: "no_signal",
      });
    }
    yield* sql`INSERT INTO pts_projects(project_id,paused_at) VALUES(${input.projectId},'paused')`;
    assert.deepEqual(yield* service.testWatcherTrigger({ ...input, summary: "fail" }), {
      ...empty,
      outcome: "paused",
    });
    assert.lengthOf(yield* sql`SELECT * FROM orchestration_v2_projection_threads`, 0);
    assert.lengthOf(yield* sql`SELECT * FROM pts_watcher_signals`, 0);
  }).pipe(Effect.provide(Harness.layer)),
);

it.effect.each([false, true])("respects the workflow source override (single file %s)", (single) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "pts-override-" });
    const source = single ? path.join(dir, "only.ts") : dir;
    yield* Effect.gen(function* () {
      const service = yield* Renewal.PtsRenewalWorkflows;
      const { workflowsDir } = yield* Config.ServerConfig;
      if (single) {
        assert.isString((yield* service.getStatus()).installBlockedReason);
        yield* Effect.flip(service.installRenewalWorkflows());
      } else {
        assert.isTrue((yield* service.installRenewalWorkflows()).weeklyInstalled);
      }
      assert.equal(yield* fs.exists(path.join(dir, "pts-weekly-renewal.ts")), !single);
      assert.isFalse(yield* fs.exists(path.join(workflowsDir, "pts-weekly-renewal.ts")));
    }).pipe(
      Effect.provide(
        Harness.layer.pipe(
          Layer.provide(
            ConfigProvider.layer(ConfigProvider.fromUnknown({ T3CODE_WORKFLOWS: source })),
          ),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "loads both templates, applies an approved weekly proposal and undoes settings and instructions",
  () =>
    Effect.gen(function* () {
      yield* Harness.seed;
      const service = yield* Renewal.PtsRenewalWorkflows;
      const settings = yield* Settings.PtsSettingsService;
      const meta = yield* Meta.PtsProjectMetaService;
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const { workflowsDir } = yield* Config.ServerConfig;
      const installed = yield* service.installRenewalWorkflows();
      assert.isTrue(installed.weeklyInstalled && installed.monthlyInstalled);
      const weekly = path.join(workflowsDir, "pts-weekly-renewal.ts");
      const monthly = path.join(workflowsDir, "pts-monthly-retro.ts");
      const definitions = yield* WorkflowRuntime.loadDefinitions(weekly);
      assert.lengthOf(yield* WorkflowRuntime.loadDefinitions(monthly), 1);
      yield* fs.writeFileString(monthly, "// custom");
      yield* service.installRenewalWorkflows();
      assert.equal(yield* fs.readFileString(monthly), "// custom");
      const offline = () =>
        Effect.fail(new WorkflowAgentError({ reason: "Agents unavailable offline." }));
      const engine = WorkflowEngine.layer(definitions).pipe(
        Layer.provide(
          Layer.succeed(WorkflowAgents, {
            start: offline,
            result: offline,
            interrupt: offline,
          }),
        ),
        Layer.provide(Layer.succeed(Renewal.PtsRenewalWorkflows, service)),
      );
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* workflows.start(
          "pts-weekly-renewal",
          { scheduledAt: "2026-01-01T00:00:00Z" },
          { idempotencyKey: "weekly" },
        );
        const run = yield* workflows.waitFor(
          runId,
          (r) => r.detail === "weekly-renewal-ab" || r.status === "paused" || r.endedAt !== null,
        );
        assert.equal(run.status, "waiting", run.detail ?? "");
        const denied = yield* Effect.flip(
          workflows.answer(
            runId,
            "weekly-renewal-ab",
            { choice: "Apply A" },
            { label: "operator", canWriteSettings: false },
          ),
        );
        assert.deepInclude(denied, {
          _tag: "EnvironmentAuthorizationError",
          requiredPermission: "settings:write",
        });
        assert.equal((yield* settings.get()).maxWorking, 4);
        yield* workflows.answer(
          runId,
          "weekly-renewal-ab",
          { choice: "Apply A" },
          { label: "admin", canWriteSettings: true },
        );
        const done = yield* workflows.waitFor(
          runId,
          (r) => r.status === "paused" || r.endedAt !== null,
        );
        assert.equal(done.status, "completed", done.detail ?? "");
        assert.deepEqual((yield* workflows.stored("pts-renewal/"))[0]?.value, { maxWorking: 4 });
      }).pipe(Effect.provide(engine), Effect.scoped);
      assert.equal((yield* settings.get()).maxWorking, 2);
      const snapshot = (yield* service.getStatus()).recentSnapshots[0]!;
      assert.deepEqual(yield* service.getRenewalSnapshotByRun(snapshot.runId), snapshot);
      yield* settings.patch({ maxWorking: 3 });
      yield* Effect.flip(service.undoRenewalSnapshot(snapshot.id));
      assert.equal((yield* settings.get()).maxWorking, 3);
      yield* settings.patch({ maxWorking: 2 });
      const reverted = yield* service.undoRenewalSnapshot(snapshot.id);
      assert.isNotNull(reverted.revertedAt);
      assert.deepEqual(yield* service.undoRenewalSnapshot(snapshot.id), reverted);
      assert.equal((yield* settings.get()).maxWorking, 4);
      const proposal = yield* service.prepare("monthly");
      yield* service.apply("monthly", proposal, "Apply B");
      assert.notEqual((yield* meta.get(input.projectId)).instructions, "");
      yield* service.undoRenewalSnapshot((yield* service.getStatus()).recentSnapshots[0]!.id);
      assert.equal((yield* meta.get(input.projectId)).instructions, "");
    }).pipe(Effect.provide(Harness.layer), Effect.scoped),
);
