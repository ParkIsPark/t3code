import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE pts_watcher_signals (
    id TEXT PRIMARY KEY,
    watcher_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    thread_id TEXT,
    summary TEXT NOT NULL DEFAULT '',
    trigger_count INTEGER NOT NULL DEFAULT 1,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE (watcher_id, project_id, fingerprint)
  )`;
  yield* sql`CREATE INDEX pts_watcher_signals_recent ON pts_watcher_signals(last_seen_at DESC)`;
  yield* sql`CREATE TABLE pts_renewal_snapshots (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    cadence TEXT NOT NULL CHECK(cadence IN ('weekly','monthly')),
    target_kind TEXT NOT NULL CHECK(target_kind IN ('pts-settings','project-instructions','project-items')),
    target_id TEXT NOT NULL,
    choice TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    before_json TEXT NOT NULL,
    after_json TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    reverted_at TEXT
  )`;
  yield* sql`CREATE INDEX pts_renewal_snapshots_recent ON pts_renewal_snapshots(applied_at DESC)`;
});
