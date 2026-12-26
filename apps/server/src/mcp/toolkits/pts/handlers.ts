import { PtsProjectChatService } from "../../../pts/PtsProjectChatService.ts";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { PtsError } from "@t3tools/contracts/pts";
import * as Effect from "effect/Effect";
import * as Board from "../../../pts/PtsBoardService.ts";
import * as Items from "../../../pts/PtsProjectItemService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import { assertLiveCaller, readCaller, unavailable } from "../../threadAccess.ts";
import { PtsToolkit } from "./tools.ts";

const caller = Effect.gen(function* () {
  const context = yield* readCaller();
  if (!context.caller) return yield* unavailable();
  yield* assertLiveCaller(context);
  yield* assertNotLinked(context, "use the local swarm board");
  return context.caller;
});
const failure = (error: PtsError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });
export const layer = McpToolAccess.toLayer(PtsToolkit, {
  pts_project_send: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const thread = yield* caller;
      const chat = yield* PtsProjectChatService;
      return yield* chat.sendToProject({ ...input, caller: thread }).pipe(Effect.mapError(failure));
    }),
  ),
  pts_board_post: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const thread = yield* caller;
      const service = yield* Board.PtsBoardService;
      return yield* service.post(thread, input).pipe(Effect.mapError(failure));
    }),
  ),
  pts_board_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const thread = yield* caller;
      const service = yield* Board.PtsBoardService;
      return yield* service.read(thread, input).pipe(Effect.mapError(failure));
    }),
  ),
  pts_board_wait: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const thread = yield* caller;
      const service = yield* Board.PtsBoardService;
      return yield* service.wait(thread, input).pipe(Effect.mapError(failure));
    }),
  ),
  pts_board_promote: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const thread = yield* caller;
      const board = yield* Board.PtsBoardService;
      const { threadId } = yield* board.authorize(thread, "write").pipe(Effect.mapError(failure));
      const service = yield* Items.PtsProjectItemService;
      return yield* service.promote({ threadId, seq: input.seq }).pipe(Effect.mapError(failure));
    }),
  ),
  pts_board_unpromote: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const thread = yield* caller;
      const board = yield* Board.PtsBoardService;
      const { threadId } = yield* board.authorize(thread, "write").pipe(Effect.mapError(failure));
      const service = yield* Items.PtsProjectItemService;
      return yield* service.unpromote({ threadId, seq: input.seq }).pipe(Effect.mapError(failure));
    }),
  ),
});
