import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE pts_watcher_bindings (
    task_id TEXT PRIMARY KEY,
    watcher_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`;
  // Users could rename the watcher or customize its prompt independently of the generated gate.
  const legacyGate =
    'gh run list --limit 1 --json databaseId,conclusion --jq ".[0] | select(.conclusion == \\"failure\\") | .databaseId"';
  yield* sql`INSERT INTO pts_watcher_bindings(task_id,watcher_id,project_id,created_at)
    SELECT task_id,'ci-fail-watcher',project_id,created_at FROM scheduled_tasks
    WHERE gate_script=${legacyGate}`;
  const gate =
    'gh run list --limit 5 --json databaseId,conclusion --jq "first(.[] | select(.conclusion == \\"failure\\") | .databaseId) // error(\\"no failure\\")"';
  yield* sql`UPDATE scheduled_tasks SET gate_script=${gate}
    WHERE task_id IN (SELECT task_id FROM pts_watcher_bindings)`;
  yield* sql`CREATE INDEX pts_renewal_snapshots_run ON pts_renewal_snapshots(run_id)`;
});
