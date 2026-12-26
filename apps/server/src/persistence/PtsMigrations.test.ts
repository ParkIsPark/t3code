import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  BUILD_MIGRATION_HEAD,
  checkMigrationHistory,
  checkMigrations,
  runMigrations,
} from "./Migrations.ts";
import { checkPtsMigrations, PTS_BUILD_MIGRATION_HEAD, runPtsMigrations } from "./PtsMigrations.ts";

it.effect("adds PTS to an upstream database without changing its migration history", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    const history = sql<{
      id: number;
      name: string;
    }>`SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id`;
    const before = yield* history;
    const legacyGate =
      'gh run list --limit 1 --json databaseId,conclusion --jq ".[0] | select(.conclusion == \\"failure\\") | .databaseId"';
    yield* sql`INSERT INTO scheduled_tasks(task_id,title,prompt,enabled,schedule_json,project_id,
      workspace_strategy_json,model_selection_json,runtime_mode,interaction_mode,created_by,
      creation_source,created_at,updated_at,last_run_status,run_count,gate_script)
      VALUES ('ci','ci-fail-watcher','My edited analysis prompt',1,'{}','p','{}','{}',
      'approval-required','default','user','web','now','now','never',0,${legacyGate})`;
    assert.strictEqual(yield* checkPtsMigrations(), 0);
    assert.deepStrictEqual(yield* runPtsMigrations(), [
      [1, "PtsTables"],
      [2, "PtsCrossProjectChat"],
      [3, "PtsThreadOptions"],
      [4, "PtsWatchers"],
      [5, "PtsWatcherBindings"],
    ]);
    const [migrated] = yield* sql<{
      prompt: string;
      gate_script: string;
      watcher_id: string;
      project_id: string;
    }>`
      SELECT t.prompt,t.gate_script,b.watcher_id,b.project_id FROM scheduled_tasks t
      JOIN pts_watcher_bindings b USING(task_id) WHERE t.task_id='ci'`;
    assert.deepInclude(migrated!, {
      prompt: "My edited analysis prompt",
      watcher_id: "ci-fail-watcher",
      project_id: "p",
    });
    assert.include(migrated!.gate_script, "--limit 5");
    assert.include(migrated!.gate_script, "// error(");
    assert.lengthOf(
      yield* sql`SELECT name FROM sqlite_master WHERE tbl_name='pts_cross_project_messages' AND name LIKE 'pts_cross_project%'`,
      3,
    );
    yield* sql`INSERT INTO pts_project_items(id,project_id,kind,title,created_at,source_thread_id,source_seq)
      VALUES ('1','p','decision','direct','now',NULL,NULL), ('2','p','decision','direct','now',NULL,NULL),
             ('3','p','decision','post','now','t',1), ('4','p','decision','post','now','t',1)
      ON CONFLICT(project_id,source_thread_id,source_seq) DO NOTHING`;
    assert.lengthOf(yield* sql`SELECT id FROM pts_project_items`, 3);
    yield* sql`PRAGMA query_only = ON`;
    assert.strictEqual(yield* checkPtsMigrations(), PTS_BUILD_MIGRATION_HEAD);
    assert.deepStrictEqual(yield* runPtsMigrations(), []);
    assert.deepStrictEqual(yield* history, before);
    assert.strictEqual((yield* checkMigrations()).latest, BUILD_MIGRATION_HEAD);
    assert.strictEqual(checkMigrationHistory(yield* history).latest, BUILD_MIGRATION_HEAD);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
