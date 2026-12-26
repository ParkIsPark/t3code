import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Config from "../src/config.ts";
import * as ServerSettings from "../src/serverSettings.ts";
import * as Board from "../src/pts/PtsBoardService.ts";
import * as Meta from "../src/pts/PtsProjectMetaService.ts";
import * as Settings from "../src/pts/PtsSettingsService.ts";
import * as Policy from "../src/pts/ProjectRuntimePolicy.ts";
import * as Monitor from "../src/pts/PtsStallMonitor.ts";
import * as Renewal from "../src/pts/PtsRenewalWorkflows.ts";
import * as Guard from "../src/pts/PtsBusGuardProbe.ts";
import * as Watchers from "../src/pts/PtsWatcherService.ts";
import { makeScheduledTaskServiceLayer } from "./ScheduledTaskHarness.ts";

export const projectId = ProjectId.make("project:ci");
export const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
   VALUES (${projectId},'CI',${process.cwd()},'[]',${now},${now})`;
});
export const layer = Watchers.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      Monitor.layer,
      Renewal.layer,
      Guard.layer.pipe(
        Layer.provide(
          Layer.succeed(Guard.TaskQuery, {
            query: () => Effect.fail("unavailable"),
          }),
        ),
      ),
    ),
  ),
  Layer.provideMerge(Board.layer),
  Layer.provideMerge(Layer.merge(Policy.layer, Meta.layer)),
  Layer.provideMerge(Settings.layer),
  Layer.provideMerge(
    Layer.mergeAll(
      makeScheduledTaskServiceLayer(),
      ServerSettings.layerTest(),
      Config.layerTest(process.cwd(), { prefix: "pts-watchers-" }),
    ),
  ),
  Layer.provideMerge(NodeServices.layer),
);
