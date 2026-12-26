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
    assert.strictEqual(yield* checkPtsMigrations(), 0);
    assert.deepStrictEqual(yield* runPtsMigrations(), [
      [1, "PtsTables"],
      [2, "PtsCrossProjectChat"],
      [3, "PtsThreadOptions"],
      [4, "PtsWatchers"],
    ]);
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
