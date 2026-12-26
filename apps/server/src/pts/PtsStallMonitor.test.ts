import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as Harness from "../../testkit/PtsWatchersHarness.ts";
import * as Monitor from "./PtsStallMonitor.ts";
import * as Watchers from "./PtsWatcherService.ts";
import * as Board from "./PtsBoardService.ts";
import * as Settings from "./PtsSettingsService.ts";

it.effect(
  "protects paused projects, live work and parked waits and retires stale workers only once",
  () =>
    Effect.gen(function* () {
      yield* Harness.seed;
      const sql = yield* SqlClient.SqlClient;
      const monitor = yield* Monitor.PtsStallMonitor;
      const board = yield* Board.PtsBoardService;
      const watchers = yield* Watchers.PtsWatcherService;
      yield* (yield* Settings.PtsSettingsService).patch({ retireAfterMinutes: 5 });
      const open = Effect.fn("test.open")(function* (summary: string) {
        const result = yield* watchers.testWatcherTrigger({
          watcherId: "ci-fail-watcher",
          projectId: Harness.projectId,
          summary,
        });
        return ThreadId.make(result.threadId!);
      });
      const parent = yield* open("parent");
      const stale = yield* open("stale");
      const waiting = yield* open("waiting");
      const recent = yield* open("recent");
      const running = yield* open("running");
      const approval = yield* open("approval");
      for (const [i, child] of [stale, waiting, recent, running, approval].entries()) {
        yield* sql`INSERT INTO pts_board_posts(thread_id,seq,kind,from_handle,to_json,body,payload_json,created_at)
     VALUES (${parent},${i + 1},'spawn','lead','[]','launch',json_object('handle',${"worker" + i},'childThreadId',${child}),'1970-01-01T00:00:00.000Z')`;
      }
      yield* sql`INSERT INTO pts_board_waits VALUES(${waiting},${parent},'run',2,'1970-01-01T00:00:00.000Z')`;
      yield* sql`INSERT INTO pts_projects(project_id,paused_at) VALUES(${Harness.projectId},'paused')`;
      yield* TestClock.setTime(360000);
      yield* sql`INSERT INTO orchestration_v2_projection_provider_turns(provider_turn_id,thread_id,provider_thread_id,node_id,ordinal,status,started_at,payload_json) VALUES('turn',${recent},'provider','node',1,'running','1970-01-01T00:00:00.000Z','{}')`;
      const candidate = (yield* board.activeWorkers()).find((w) => w.childThreadId === running)!;
      yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json)
        VALUES('busy',${running},1,'codex','running','1970-01-01T00:00:00.000Z','{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests(runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json)
        VALUES('ask',${approval},'node','approval','pending','1970-01-01T00:00:00.000Z','{}')`;
      const paused = yield* monitor.runTickNow();
      assert.equal(paused.pausedProjectsSkipped, 1);
      assert.equal(paused.retiredCount, 0);
      yield* sql`UPDATE pts_projects SET paused_at=NULL`;
      assert.isFalse(yield* board.retireStalled(candidate, "1970-01-01T00:01:00.000Z"));
      assert.equal((yield* monitor.runTickNow()).retiredCount, 1);
      assert.equal((yield* monitor.runTickNow()).retiredCount, 0);
      const posts = (yield* board.listPosts(parent)).filter((p) => p.kind === "retire");
      assert.lengthOf(posts, 1);
      assert.equal(posts[0]?.fromHandle, "stall-monitor");
      assert.equal(posts[0]?.payload.handle, "worker0");
      assert.lengthOf(yield* sql`SELECT * FROM pts_board_waits`, 1);
    }).pipe(Effect.provide(Harness.layer)),
);
