import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE pts_thread_options(thread_id TEXT PRIMARY KEY,work_scale TEXT NOT NULL,updated_at TEXT NOT NULL)`;
});
