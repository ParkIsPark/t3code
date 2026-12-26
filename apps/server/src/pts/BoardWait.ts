import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PtsError } from "@t3tools/contracts/pts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export class PtsStaleBoardWakeError extends Schema.TaggedError<PtsStaleBoardWakeError>()(
  "PtsStaleBoardWakeError",
  {},
) {}

export interface ExpectedBoardWait {
  readonly childThreadId: ThreadId;
  readonly parentThreadId: ThreadId;
  readonly runId: RunId;
  readonly boardSeq: number;
}

export const ExpectedBoardWait = Context.Reference<ExpectedBoardWait | undefined>(
  "t3/pts/ExpectedBoardWait",
  { defaultValue: () => undefined },
);

export const HasExactBoardWait = Context.Reference<
  (expected: ExpectedBoardWait) => Effect.Effect<boolean, PtsError>
>("t3/pts/HasExactBoardWait", { defaultValue: () => () => Effect.succeed(true) });

export const HasActiveBoardWait = Context.Reference<
  (childThreadId: ThreadId, runId: RunId) => Effect.Effect<boolean, PtsError>
>("t3/pts/HasActiveBoardWait", { defaultValue: () => () => Effect.succeed(false) });

export const ClearBoardWait = Context.Reference<
  (childThreadId: ThreadId) => Effect.Effect<boolean, PtsError>
>("t3/pts/ClearBoardWait", { defaultValue: () => () => Effect.succeed(false) });

export const layer = Layer.mergeAll(
  Layer.effect(
    HasExactBoardWait,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return Effect.fn("PtsBoardService.hasExactBoardWait")(
        function* ({ childThreadId, parentThreadId, runId, boardSeq }: ExpectedBoardWait) {
          const rows = yield* sql`SELECT 1 FROM pts_board_waits
            WHERE child_thread_id=${childThreadId} AND parent_thread_id=${parentThreadId}
            AND run_id=${runId} AND board_seq=${boardSeq}`;
          return rows.length > 0;
        },
        Effect.mapError((cause) => new PtsError({ message: "Cannot verify board wait.", cause })),
      );
    }),
  ),
  Layer.effect(
    HasActiveBoardWait,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return Effect.fn("PtsBoardService.hasActiveWait")(
        function* (childThreadId: ThreadId, runId: RunId) {
          const rows =
            yield* sql`SELECT 1 FROM pts_board_waits WHERE child_thread_id=${childThreadId} AND run_id=${runId}`;
          return rows.length > 0;
        },
        Effect.mapError((cause) => new PtsError({ message: "Cannot read board wait.", cause })),
      );
    }),
  ),
  Layer.effect(
    ClearBoardWait,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return Effect.fn("PtsBoardService.clearBoardWait")(
        function* (childThreadId: ThreadId) {
          const rows =
            yield* sql`DELETE FROM pts_board_waits WHERE child_thread_id=${childThreadId} RETURNING run_id`;
          return rows.length > 0;
        },
        Effect.mapError((cause) => new PtsError({ message: "Cannot clear board wait.", cause })),
      );
    }),
  ),
);
