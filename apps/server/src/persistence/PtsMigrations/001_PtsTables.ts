import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE pts_projects (
      project_id            TEXT PRIMARY KEY,
      coordinator_thread_id TEXT,
      instructions          TEXT NOT NULL DEFAULT '',
      pinned_files_json     TEXT NOT NULL DEFAULT '[]',
      pinned_artifacts_json TEXT NOT NULL DEFAULT '[]',
      initial_goal          TEXT NOT NULL DEFAULT '',
      options_json          TEXT NOT NULL DEFAULT '{}',
      paused_at             TEXT
    );
  `;
  yield* sql`
    CREATE TABLE pts_board_posts (
      thread_id    TEXT NOT NULL,
      seq          INTEGER NOT NULL,
      kind         TEXT NOT NULL,
      from_handle  TEXT NOT NULL,
      to_json      TEXT NOT NULL,
      body         TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      lang         TEXT NOT NULL DEFAULT 'en',
      summary_ko   TEXT,
      translation_json TEXT,
      created_at   TEXT NOT NULL,
      PRIMARY KEY (thread_id, seq)
    );
  `;
  yield* sql`
    CREATE TABLE pts_project_items (
      id                TEXT PRIMARY KEY,
      project_id        TEXT NOT NULL,
      kind              TEXT NOT NULL,
      title             TEXT NOT NULL,
      body              TEXT NOT NULL DEFAULT '',
      source_thread_id  TEXT,
      source_seq        INTEGER,
      created_at        TEXT NOT NULL,
      removed_at        TEXT,
      UNIQUE (project_id, source_thread_id, source_seq)
    );
  `;
  yield* sql`
    CREATE TABLE pts_board_waits (
      child_thread_id TEXT PRIMARY KEY,
      parent_thread_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      board_seq INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
  `;
  yield* sql`
    CREATE INDEX pts_board_waits_parent ON pts_board_waits(parent_thread_id);
  `;
  yield* sql`
    CREATE INDEX pts_board_decisions ON pts_board_posts(thread_id, seq) WHERE kind = 'decision';
  `;
  yield* sql`
    CREATE INDEX pts_board_spawns ON pts_board_posts(thread_id, seq) WHERE kind = 'spawn';
  `;
});
