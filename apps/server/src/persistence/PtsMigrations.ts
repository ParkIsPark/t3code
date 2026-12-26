import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { checkMigrations, type checkDatabaseFile } from "./Migrations.ts";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

const migrations = [
  [1, "PtsTables", Effect.promise(() => import("./PtsMigrations/001_PtsTables.ts"))],
  [
    2,
    "PtsCrossProjectChat",
    Effect.promise(() => import("./PtsMigrations/002_PtsCrossProjectChat.ts")),
  ],
  [3, "PtsThreadOptions", Effect.promise(() => import("./PtsMigrations/003_PtsThreadOptions.ts"))],
  [4, "PtsWatchers", Effect.promise(() => import("./PtsMigrations/004_PtsWatchers.ts"))],
  [
    5,
    "PtsWatcherBindings",
    Effect.promise(() => import("./PtsMigrations/005_PtsWatcherBindings.ts")),
  ],
] as const;
const loader: Migrator.Loader<never> = Effect.succeed(migrations);
export const PTS_BUILD_MIGRATION_HEAD = Math.max(...migrations.map(([id]) => id));

export const checkPtsMigrations = Effect.fn("checkPtsMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables =
    yield* sql`SELECT name FROM sqlite_master WHERE type='table' AND name='pts_migrations'`;
  if (!tables.length) return 0;
  const rows = yield* sql<{
    migration_id: number;
    name: string;
  }>`SELECT migration_id, name FROM pts_migrations ORDER BY migration_id`;
  if (
    rows.some(
      (row, i) => migrations[i]?.[0] !== row.migration_id || migrations[i]?.[1] !== row.name,
    )
  ) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: "Unsupported PTS migration history.",
    });
  }
  return rows.at(-1)?.migration_id ?? 0;
});

export const checkPtsDatabaseFile = Effect.fn("checkPtsDatabaseFile")(function* (
  ...[filename, options]: Parameters<typeof checkDatabaseFile>
) {
  const clientLayer = options?.sqliteClientLayer ?? NodeSqliteClient.layer;
  yield* checkMigrations().pipe(
    Effect.andThen(checkPtsMigrations()),
    Effect.provide(
      clientLayer({
        ...(options?.writerWorker === undefined ? {} : { writerWorker: options.writerWorker }),
        filename,
        readonly: true,
      }),
    ),
  );
});

export const runPtsMigrations = Effect.fn("runPtsMigrations")(function* () {
  if ((yield* checkPtsMigrations()) === PTS_BUILD_MIGRATION_HEAD) return [];
  return yield* Migrator.make({})({ table: "pts_migrations", loader });
});
