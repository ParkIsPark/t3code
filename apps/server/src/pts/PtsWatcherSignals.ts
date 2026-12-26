import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PtsError, type PtsWatcherSignal } from "@t3tools/contracts/pts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

export const watcherId = "ci-fail-watcher";
export const fingerprintOf = (text: string) => text.normalize("NFC").trim().replace(/\s+/g, " ");
export class PtsWatcherSignals extends Context.Service<
  PtsWatcherSignals,
  {
    readonly withLock: KeyedLock.KeyedLock<ProjectId>["withLock"];
    readonly repeat: (
      projectId: ProjectId,
      fingerprint: string,
      trigger: "manual" | "scheduled",
    ) => Effect.Effect<{ threadId: ThreadId; triggerCount: number } | undefined, PtsError>;
    readonly record: (
      projectId: ProjectId,
      fingerprint: string,
      summary: string,
      threadId: ThreadId,
    ) => Effect.Effect<void, PtsError>;
    readonly recent: () => Effect.Effect<readonly PtsWatcherSignal[], PtsError>;
  }
>()("t3/pts/PtsWatcherSignals") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const lock = yield* KeyedLock.make<ProjectId>();
  const error = (cause: unknown) =>
    new PtsError({ message: "Cannot access watcher signals.", cause });
  const repeat = Effect.fn("PtsWatcherSignals.repeat")(function* (
    projectId: ProjectId,
    fingerprint: string,
    trigger: "manual" | "scheduled",
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const [live] = yield* sql<{
      threadId: ThreadId;
      triggerCount: number;
    }>`UPDATE pts_watcher_signals
    SET trigger_count=trigger_count+1,last_seen_at=${now}
    WHERE watcher_id=${watcherId} AND project_id=${projectId} AND fingerprint=${fingerprint}
    AND (${trigger} = 'scheduled' OR EXISTS(SELECT 1 FROM orchestration_v2_projection_threads t WHERE t.thread_id=pts_watcher_signals.thread_id
      AND t.project_id=${projectId} AND t.deleted_at IS NULL AND t.archived_at IS NULL))
    RETURNING thread_id AS threadId,trigger_count AS triggerCount`;
    return live;
  }, Effect.mapError(error));
  const record = Effect.fn("PtsWatcherSignals.record")(function* (
    projectId: ProjectId,
    fingerprint: string,
    summary: string,
    threadId: ThreadId,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`INSERT INTO pts_watcher_signals(id,watcher_id,project_id,fingerprint,summary,thread_id,first_seen_at,last_seen_at)
     VALUES(lower(hex(randomblob(16))),${watcherId},${projectId},${fingerprint},${summary},${threadId},${now},${now})
     ON CONFLICT(watcher_id,project_id,fingerprint) DO UPDATE SET thread_id=excluded.thread_id,
      trigger_count=1,summary=excluded.summary,first_seen_at=excluded.first_seen_at,last_seen_at=excluded.last_seen_at`;
  }, Effect.mapError(error));
  const recent = Effect.fn("PtsWatcherSignals.recent")(() =>
    sql<PtsWatcherSignal>`SELECT id,watcher_id AS watcherId,project_id AS projectId,
  fingerprint,thread_id AS threadId,summary,trigger_count AS triggerCount,first_seen_at AS firstSeenAt,last_seen_at AS lastSeenAt
  FROM pts_watcher_signals ORDER BY last_seen_at DESC LIMIT 20`.pipe(Effect.mapError(error)),
  );
  return PtsWatcherSignals.of({ withLock: lock.withLock, repeat, record, recent });
});
export const layer = Layer.effect(PtsWatcherSignals, make);
