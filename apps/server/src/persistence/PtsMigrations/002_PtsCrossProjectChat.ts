import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE pts_cross_project_messages (
    id TEXT PRIMARY KEY,
    target_project_id TEXT NOT NULL,
    target_thread_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    source_project_id TEXT,
    source_project_title TEXT NOT NULL,
    source_thread_id TEXT NOT NULL,
    source_thread_title TEXT NOT NULL,
    sender_provider_instance_id TEXT,
    sender_model TEXT,
    sender_label TEXT NOT NULL,
    body_preview TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(target_thread_id, message_id)
  )`;
  yield* sql`CREATE INDEX pts_cross_project_target ON pts_cross_project_messages(target_project_id, created_at DESC)`;
  yield* sql`CREATE INDEX pts_cross_project_target_thread ON pts_cross_project_messages(target_thread_id, created_at DESC)`;
});
