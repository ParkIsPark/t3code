import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  PtsBoardSource,
  PtsError,
  PtsSettingsPatch,
  PtsRenewalSnapshot,
  type PtsRenewalWorkflowsStatus,
} from "@t3tools/contracts/pts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Config from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { definitionLocation, workflowSource } from "../workflows/WorkflowSource.ts";
import * as Items from "./PtsProjectItemService.ts";
import * as Meta from "./PtsProjectMetaService.ts";
import * as Settings from "./PtsSettingsService.ts";

type Cadence = PtsRenewalSnapshot["cadence"];
const filenames = { weekly: "pts-weekly-renewal.ts", monthly: "pts-monthly-retro.ts" };
function definition(cadence: Cadence) {
  const weekly = cadence === "weekly";
  const name = weekly ? "weekly-renewal" : "monthly-retro";
  return `const { workflow, daily, Tick, step, ask, skip, store, ptsRenewal } = T3;
workflow("pts-${name}", {
  version: 1, payload: Tick, concurrency: 1,
  triggers: [${weekly ? 'daily("09:00", { weekdays: [1] })' : 'daily("09:00")'}],
  asks: { "pts-renewal-ab": "PTS renewal" }
}, (_, run) => Effect.gen(function* () {
  ${weekly ? "" : 'if (!(yield* step("first-day", { returns: Schema.Boolean }, Effect.sync(() => new Date().getDate() === 1)))) return yield* skip("Not the first day of the month.");'}
  const needsYou = yield* step("open-questions", { returns: Schema.Number }, ptsRenewal.needsYou);
  if (needsYou >= 5) return yield* skip("Five reviews are already waiting.");
  const proposal = yield* step("measure", { returns: Schema.Json }, ptsRenewal.prepare("${cadence}"));
  if (!proposal) return yield* skip("No active project to review.");
  const { body, optionA, optionB, evidenceSummary, before } = proposal;
  const answer = yield* ask("${name}-ab", {
    title: "${weekly ? "Weekly swarm settings" : "Monthly project instructions"}",
    kind: "pts-renewal-ab", choices: ["Apply A", "Apply B", "Defer"],
    data: { body, proposalKind: "ab-comparison", renewalCadence: "${cadence}", optionA, optionB, evidenceSummary }
  });
  if (Option.isNone(answer) || answer.value.choice === "Defer") return;
  yield* step("apply", { returns: Schema.Void }, Effect.gen(function* () {
    yield* store.entry("pts-renewal/" + run.id, Schema.Json).set(before);
    yield* ptsRenewal.apply(run.id, proposal, answer.value.choice);
  }));
}));
`;
}

const instructions = Schema.Struct({
  instructions: Schema.String.check(Schema.isMaxLength(32768)),
});
const promotions = Schema.Array(
  Schema.Struct({ ...PtsBoardSource.fields, promoted: Schema.Boolean }),
);
const proposalSchema = Schema.Struct({
  cadence: PtsRenewalSnapshot.fields.cadence,
  targetId: Schema.String,
  body: Schema.String,
  optionA: Schema.String,
  optionB: Schema.String,
  evidenceSummary: Schema.String,
  before: Schema.Struct({
    instructions: Schema.optionalKey(Schema.String),
    maxWorking: Schema.optionalKey(Schema.Int),
  }),
});
type Proposal = typeof proposalSchema.Type;
type RecordInput = Omit<PtsRenewalSnapshot, "id" | "appliedAt" | "revertedAt"> & {
  readonly before: unknown;
  readonly after: unknown;
};
type Stored = PtsRenewalSnapshot & { beforeJson: string; afterJson: string };
const decodeProposal = Schema.decodeUnknownEffect(proposalSchema);
const validateInstructions = Schema.decodeEffect(instructions);
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeSettings = Schema.decodeEffect(Schema.fromJsonString(PtsSettingsPatch));
const decodeInstructions = Schema.decodeEffect(Schema.fromJsonString(instructions));
const decodePromotions = Schema.decodeEffect(Schema.fromJsonString(promotions));
const isPtsError = Schema.is(PtsError);
const error = (cause: unknown) =>
  isPtsError(cause) ? cause : new PtsError({ message: "Renewal operation failed.", cause });
const monthlyA = "Review promoted items for relevance before reusing them.";
const monthlyB = "Cite the source of each promoted item used in a decision.";
const stale = () => new PtsError({ message: "The renewal target has changed since review." });

export class PtsRenewalWorkflows extends Context.Service<
  PtsRenewalWorkflows,
  {
    readonly getStatus: () => Effect.Effect<PtsRenewalWorkflowsStatus, PtsError>;
    readonly getRenewalSnapshotByRun: (
      runId: string,
    ) => Effect.Effect<PtsRenewalSnapshot | null, PtsError>;
    readonly installRenewalWorkflows: () => Effect.Effect<PtsRenewalWorkflowsStatus, PtsError>;
    readonly recordRenewalSnapshot: (
      input: RecordInput,
    ) => Effect.Effect<PtsRenewalSnapshot, PtsError>;
    readonly undoRenewalSnapshot: (
      snapshotId: string,
    ) => Effect.Effect<PtsRenewalSnapshot, PtsError>;
    readonly prepare: (cadence: Cadence) => Effect.Effect<Proposal | null, PtsError>;
    readonly apply: (
      runId: string,
      proposal: unknown,
      choice: "Apply A" | "Apply B",
    ) => Effect.Effect<void, PtsError>;
  }
>()("t3/pts/PtsRenewalWorkflows") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* Settings.PtsSettingsService;
  const meta = yield* Meta.PtsProjectMetaService;
  const items = yield* Items.PtsProjectItemService;
  const server = yield* ServerSettings.ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* Config.ServerConfig;
  const {
    target,
    single,
    directory: workflowsDir,
  } = definitionLocation(path, yield* workflowSource(config.workflowsDir).pipe(Effect.orDie));
  const installBlockedReason = single
    ? "T3CODE_WORKFLOWS points to a single file. Select a directory to install renewal workflows."
    : null;
  const lock = yield* Semaphore.make(1);
  const file = (cadence: Cadence) => path.join(workflowsDir, filenames[cadence]);
  const columns = sql`id,run_id AS runId,cadence,target_kind AS targetKind,target_id AS targetId,choice,summary,applied_at AS appliedAt,reverted_at AS revertedAt`;
  const installed = (cadence: Cadence) =>
    single && target !== file(cadence) ? Effect.succeed(false) : fs.exists(file(cadence));
  const getRenewalSnapshotByRun = Effect.fn("PtsRenewalWorkflows.getRenewalSnapshotByRun")(
    function* (runId: string) {
      const [snapshot] =
        yield* sql<PtsRenewalSnapshot>`SELECT ${columns} FROM pts_renewal_snapshots WHERE run_id=${runId} ORDER BY applied_at DESC,rowid DESC LIMIT 1`;
      return snapshot ?? null;
    },
    Effect.mapError(error),
  );
  const getStatus = Effect.fn("PtsRenewalWorkflows.getStatus")(function* () {
    return {
      installBlockedReason,
      weeklyInstalled: yield* installed("weekly"),
      monthlyInstalled: yield* installed("monthly"),
      workflowsEnabled: (yield* server.getSettings).workflowsEnabled,
      recentSnapshots:
        yield* sql<PtsRenewalSnapshot>`SELECT ${columns} FROM pts_renewal_snapshots ORDER BY applied_at DESC,rowid DESC LIMIT 10`,
    };
  }, Effect.mapError(error));
  const installRenewalWorkflows = Effect.fn("PtsRenewalWorkflows.installRenewalWorkflows")(
    function* () {
      if (installBlockedReason) return yield* new PtsError({ message: installBlockedReason });
      yield* fs.makeDirectory(workflowsDir, { recursive: true });
      for (const cadence of ["weekly", "monthly"] as const) {
        yield* fs.writeFileString(file(cadence), definition(cadence), { flag: "wx" }).pipe(
          Effect.catchIf(
            (cause) => cause.reason._tag === "AlreadyExists",
            () => Effect.void,
          ),
        );
      }
      return yield* getStatus();
    },
    lock.withPermits(1),
    Effect.mapError(error),
  );
  const recordRenewalSnapshot = Effect.fn("PtsRenewalWorkflows.recordRenewalSnapshot")(function* (
    input: RecordInput,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const [snapshot] =
      yield* sql<PtsRenewalSnapshot>`INSERT INTO pts_renewal_snapshots(id,run_id,cadence,target_kind,target_id,choice,summary,before_json,after_json,applied_at)
    VALUES(lower(hex(randomblob(16))),${input.runId},${input.cadence},${input.targetKind},${input.targetId},${input.choice},${input.summary},${yield* encode(input.before)},${yield* encode(input.after)},${now})
    RETURNING ${columns}`;
    return snapshot!;
  }, Effect.mapError(error));
  const undoRenewalSnapshot = Effect.fn("PtsRenewalWorkflows.undoRenewalSnapshot")(
    function* (snapshotId: string) {
      const [row] =
        yield* sql<Stored>`SELECT ${columns},before_json AS beforeJson,after_json AS afterJson FROM pts_renewal_snapshots WHERE id=${snapshotId}`;
      if (!row) return yield* new PtsError({ message: "Renewal snapshot not found." });
      const { beforeJson, afterJson, ...snapshot } = row;
      if (snapshot.revertedAt) return snapshot;
      if (row.targetKind === "pts-settings") {
        const after = yield* decodeSettings(afterJson);
        yield* settings.compareAndPatch(after, yield* decodeSettings(beforeJson));
      } else {
        const projectId = ProjectId.make(row.targetId);
        if (row.targetKind === "project-instructions") {
          if (
            (yield* meta.get(projectId)).instructions !==
            (yield* decodeInstructions(afterJson)).instructions
          )
            return yield* stale();
          yield* meta.patch({ projectId, ...(yield* decodeInstructions(beforeJson)) });
        } else {
          for (const source of yield* decodePromotions(beforeJson)) {
            const updated = yield* source.promoted
              ? items.promote(source)
              : items.unpromote(source);
            if (updated.projectId !== projectId) return yield* stale();
          }
        }
      }
      const revertedAt = DateTime.formatIso(yield* DateTime.now);
      yield* sql`UPDATE pts_renewal_snapshots SET reverted_at=${revertedAt} WHERE id=${snapshotId}`;
      return { ...snapshot, revertedAt };
    },
    sql.withTransaction,
    lock.withPermits(1),
    Effect.mapError(error),
  );
  const prepare = Effect.fn("PtsRenewalWorkflows.prepare")(function* (cadence: Cadence) {
    const now = DateTime.formatIso(yield* DateTime.now);
    if (cadence === "weekly") {
      const samples = yield* sql<{ card: number; model: string; seconds: number; samples: number }>`
       WITH measured AS (
         SELECT m.thread_id,json_extract(m.payload_json,'$.text') AS prompt,
           json_extract(r.payload_json,'$.modelSelection.model') AS model,
           r.completed_at, (julianday(r.completed_at)-julianday(r.requested_at))*86400 AS seconds
         FROM orchestration_v2_projection_runs r
         JOIN orchestration_v2_projection_messages m ON m.message_id=json_extract(r.payload_json,'$.userMessageId')
         JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id
         WHERE r.status='completed' AND t.deleted_at IS NULL AND m.role='user'
           AND julianday(r.completed_at) BETWEEN julianday(${now},'-7 days') AND julianday(${now})
         ORDER BY r.completed_at DESC LIMIT 1000
       ), ranked AS (
         SELECT *,row_number() OVER(PARTITION BY prompt,model ORDER BY completed_at DESC) AS attempt
         FROM measured WHERE model IS NOT NULL AND length(prompt)>0
       ), pairs AS (
         SELECT prompt,model,avg(seconds) AS seconds,count(*) AS samples,max(completed_at) AS latest
         FROM ranked WHERE attempt<=2 GROUP BY prompt,model
       ), cards AS (
         SELECT prompt,row_number() OVER(ORDER BY count(*) DESC,sum(samples) DESC,max(latest) DESC) AS card
         FROM pairs GROUP BY prompt LIMIT 2
       ), models AS (
         SELECT model FROM pairs JOIN cards USING(prompt) GROUP BY model ORDER BY sum(samples) DESC,model LIMIT 3
       )
       SELECT card,model,round(seconds,1) AS seconds,samples FROM pairs JOIN cards USING(prompt)
         JOIN models USING(model) ORDER BY card,model`;
      const maxWorking = (yield* settings.get()).maxWorking;
      const count = samples.reduce((n, row) => n + Number(row.samples), 0);
      const evidenceSummary =
        "2 task cards × 3 models × 2 runs · " +
        count +
        "/12 measured runs in 7 days. " +
        samples
          .map(
            (s) => "Card " + s.card + " / " + s.model + " (" + s.samples + ") " + s.seconds + "s",
          )
          .join(", ");
      return {
        cadence,
        targetId: "global",
        before: { maxWorking },
        evidenceSummary,
        body: "Mean elapsed time for repeated prompts. Current worker limit is " + maxWorking + ".",
        optionA: "Limit concurrent workers to 2.",
        optionB: "Allow up to 4 concurrent workers.",
      };
    }
    const [project] = yield* sql<{ id: ProjectId; title: string; unused: number }>`
     SELECT p.project_id AS id,p.title,count(i.id) AS unused FROM projection_projects p
     LEFT JOIN pts_projects x ON x.project_id=p.project_id
     LEFT JOIN pts_project_items i ON i.project_id=p.project_id AND i.removed_at IS NULL AND i.source_seq IS NOT NULL
       AND julianday(i.created_at)<julianday(${now},'-30 days')
       AND NOT EXISTS(SELECT 1 FROM pts_board_posts b JOIN orchestration_v2_projection_threads t ON t.thread_id=b.thread_id
         WHERE t.project_id=p.project_id AND b.created_at>i.created_at AND instr(b.body,i.title)>0)
     WHERE p.deleted_at IS NULL AND x.paused_at IS NULL GROUP BY p.project_id ORDER BY unused DESC,p.updated_at DESC LIMIT 1`;
    if (!project) return null;
    const { instructions } = yield* meta.get(project.id);
    return {
      cadence,
      targetId: project.id,
      before: { instructions },
      evidenceSummary:
        project.unused + " promotions older than 30 days without a later board mention by title.",
      body: "Append one instruction to " + project.title + ".",
      optionA: monthlyA,
      optionB: monthlyB,
    } satisfies Proposal;
  }, Effect.mapError(error));
  const apply = Effect.fn("PtsRenewalWorkflows.apply")(
    function* (runId: string, raw: unknown, choice: "Apply A" | "Apply B") {
      const proposal = yield* decodeProposal(raw);
      const { cadence, targetId, before } = proposal;
      if ((yield* sql`SELECT 1 FROM pts_renewal_snapshots WHERE run_id=${runId} LIMIT 1`).length)
        return;
      const input = {
        runId,
        cadence,
        targetId,
        choice,
        before,
        summary: choice === "Apply A" ? proposal.optionA : proposal.optionB,
      };
      if (cadence === "weekly") {
        if (before.maxWorking === undefined) return yield* stale();
        const after = { maxWorking: choice === "Apply A" ? 2 : 4 };
        yield* recordRenewalSnapshot({ ...input, targetKind: "pts-settings", after });
        yield* settings.compareAndPatch({ maxWorking: before.maxWorking }, after);
      } else {
        const projectId = ProjectId.make(targetId);
        const current = yield* meta.get(projectId);
        if (current.pausedAt || current.instructions !== before.instructions) return yield* stale();
        const line = choice === "Apply A" ? monthlyA : monthlyB;
        const after = yield* validateInstructions({
          instructions: current.instructions.split("\n").includes(line)
            ? current.instructions
            : [current.instructions, line].filter(Boolean).join("\n"),
        });
        yield* recordRenewalSnapshot({ ...input, targetKind: "project-instructions", after });
        yield* meta.patch({ projectId, ...after });
      }
    },
    sql.withTransaction,
    lock.withPermits(1),
    Effect.mapError(error),
  );
  return PtsRenewalWorkflows.of({
    getStatus,
    getRenewalSnapshotByRun,
    installRenewalWorkflows,
    recordRenewalSnapshot,
    undoRenewalSnapshot,
    prepare,
    apply,
  });
});
export const layer = Layer.effect(PtsRenewalWorkflows, make).pipe(
  Layer.provide(Layer.merge(Meta.layer, Items.layer)),
  Layer.provide(Settings.layer),
);
