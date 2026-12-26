import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  PtsBoardPost,
  PtsError,
  type PtsPostInput,
  type PtsPostResult,
  type PtsWaitInput,
  type PtsWaitResult,
  type PtsReadInput,
  type PtsReadResult,
} from "@t3tools/contracts/pts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { DispatchModeLimit } from "../orchestration-v2/DispatchModeLimit.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as BoardWait from "./BoardWait.ts";
import * as Settings from "./PtsSettingsService.ts";

type Caller = Pick<
  OrchestrationV2ThreadShell,
  "id" | "projectId" | "lineage" | "activeRunId" | "runtimeMode" | "interactionMode"
>;
interface Membership {
  threadId: ThreadId;
  from: string;
}
const boardThreadId = (caller: Caller) =>
  caller.lineage.relationshipToParent === "subagent"
    ? (caller.lineage.parentThreadId ?? caller.id)
    : caller.id;
const postRow = Schema.Struct({
  ...PtsBoardPost.fields,
  payload: Schema.fromJsonString(PtsBoardPost.fields.payload),
  toHandles: Schema.fromJsonString(PtsBoardPost.fields.toHandles),
  translation: Schema.NullOr(Schema.fromJsonString(PtsBoardPost.fields.translation)),
});
const decodePosts = Schema.decodeUnknownEffect(Schema.Array(postRow));
interface WaitRow {
  childThreadId: ThreadId;
  runId: RunId;
  seq: number;
  handle: string;
}
const isPtsError = Schema.is(PtsError);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const jsonBytes = (value: unknown) => Buffer.byteLength(encodeJson(value), "utf8");
const boardError = (cause: unknown) =>
  isPtsError(cause) ? cause : new PtsError({ message: "Board operation failed.", cause });

export class PtsBoardService extends Context.Service<
  PtsBoardService,
  {
    readonly authorize: (
      caller: Caller,
      access: "read" | "write",
    ) => Effect.Effect<Membership, PtsError>;
    readonly post: (
      caller: Caller,
      input: typeof PtsPostInput.Type,
    ) => Effect.Effect<typeof PtsPostResult.Type, PtsError>;
    readonly wait: (
      caller: Caller,
      input: typeof PtsWaitInput.Type,
    ) => Effect.Effect<typeof PtsWaitResult.Type, PtsError>;
    readonly read: (
      caller: Caller,
      input: typeof PtsReadInput.Type,
    ) => Effect.Effect<typeof PtsReadResult.Type, PtsError>;
    readonly listPosts: (
      threadId: ThreadId,
      sinceSeq?: number,
    ) => Effect.Effect<readonly PtsBoardPost[], PtsError>;
    readonly hasActiveWait: (
      childThreadId: ThreadId,
      runId: RunId,
    ) => Effect.Effect<boolean, PtsError>;
    readonly clearWait: (childThreadId: ThreadId) => Effect.Effect<void, PtsError>;
  }
>()("t3/pts/PtsBoardService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* Settings.PtsSettingsService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const hasActiveWait = yield* BoardWait.HasActiveBoardWait;
  const clearBoardWait = yield* BoardWait.ClearBoardWait;
  const wakes = yield* KeyedLock.make<ThreadId>();
  const columns = sql`thread_id AS threadId,seq,kind,from_handle AS fromHandle,to_json AS toHandles,body,
    payload_json AS payload,lang,summary_ko AS summaryKo,translation_json AS translation,created_at AS createdAt`;
  const listPosts = Effect.fn("PtsBoardService.listPosts")(function* (
    threadId: ThreadId,
    sinceSeq = 0,
  ) {
    return yield* decodePosts(
      yield* sql`SELECT ${columns} FROM pts_board_posts WHERE thread_id=${threadId} AND seq>${sinceSeq} ORDER BY seq`,
    );
  }, Effect.mapError(boardError));

  const authorize = Effect.fn("PtsBoardService.authorize")(function* (
    caller: Caller,
    access: "read" | "write",
  ) {
    const threadId = boardThreadId(caller);
    const board = yield* threads.getThreadShell(threadId);
    if (
      !board ||
      board.deletedAt !== null ||
      board.archivedAt !== null ||
      board.projectId !== caller.projectId
    )
      return yield* new PtsError({ message: "Board unavailable in this project." });
    if (threadId === caller.id && caller.lineage.relationshipToParent !== "subagent")
      return { threadId, from: "lead" };
    const [row] = yield* sql<{
      handle: string;
    }>`SELECT json_extract(payload_json,'$.handle') AS handle
      FROM pts_board_posts WHERE thread_id=${threadId} AND kind='spawn'
      AND json_extract(payload_json,'$.childThreadId')=${caller.id} ORDER BY seq DESC LIMIT 1`;
    if (!row)
      return yield* new PtsError({
        message: "Ask the parent to register this child with a spawn post first.",
      });
    if (
      access === "write" &&
      (yield* sql`SELECT 1 FROM pts_board_posts WHERE thread_id=${threadId} AND kind='retire' AND json_extract(payload_json,'$.handle')=${row.handle} LIMIT 1`)
        .length
    )
      return yield* new PtsError({ message: "This worker has retired." });
    return { threadId, from: row.handle };
  }, Effect.mapError(boardError));

  const clearWait = Effect.fn("PtsBoardService.clearWait")(function* (childThreadId: ThreadId) {
    yield* wakes.withLock(
      childThreadId,
      clearBoardWait(childThreadId).pipe(
        Effect.andThen(orchestrator.recoverDelegatedTask(childThreadId)),
      ),
    );
  }, Effect.mapError(boardError));

  const append = Effect.fn("PtsBoardService.append")(function* (
    caller: Caller,
    { threadId, from }: Membership,
    input: typeof PtsPostInput.Type | { kind: "wait"; body: string },
  ) {
    if (!input.body.trim() || input.body.length > 8000)
      return yield* new PtsError({ message: "Post bodies must be 1–8000 characters." });
    const payload = input.kind === "wait" ? {} : (input.payload ?? {});
    if (input.kind === "spawn") {
      const { handle, childThreadId } = payload;
      if (
        threadId !== caller.id ||
        !handle ||
        handle === "all" ||
        handle === "lead" ||
        !childThreadId
      )
        return yield* new PtsError({
          message:
            "Only the parent can register a child. Supply payload.handle and payload.childThreadId.",
        });
      const child = yield* threads.getThreadShell(childThreadId);
      if (
        !child ||
        child.deletedAt !== null ||
        child.archivedAt !== null ||
        child.projectId !== caller.projectId ||
        child.lineage.parentThreadId !== threadId ||
        child.lineage.relationshipToParent !== "subagent" ||
        child.creationSource === "provider"
      )
        return yield* new PtsError({ message: "Register a live, delegated child of this thread." });
      const matches =
        yield* sql`SELECT 1 FROM pts_board_posts WHERE thread_id=${threadId} AND kind='spawn'
        AND (json_extract(payload_json,'$.handle')=${handle} OR json_extract(payload_json,'$.childThreadId')=${childThreadId}) LIMIT 1`;
      if (matches.length)
        return yield* new PtsError({ message: "This handle or child is already registered." });
    }
    const to = input.kind === "wait" ? [] : [...new Set(input.toHandles)];
    const now = DateTime.formatIso(yield* DateTime.now);
    const [row] = yield* sql<{ seq: number }>`INSERT INTO pts_board_posts
      (thread_id,seq,kind,from_handle,to_json,body,payload_json,lang,summary_ko,created_at)
      SELECT ${threadId},COALESCE(MAX(seq),0)+1,${input.kind},${from},${encodeJson(to)},${input.body},${encodeJson(payload)},
        ${input.kind === "wait" ? "en" : (input.lang ?? "en")},${input.kind === "wait" ? null : (input.summaryKo ?? null)},${now}
      FROM pts_board_posts WHERE thread_id=${threadId} RETURNING seq`;
    const seq = row!.seq;
    if (input.kind === "wait") {
      yield* sql`INSERT INTO pts_board_waits(child_thread_id,parent_thread_id,run_id,board_seq,created_at)
        VALUES(${caller.id},${threadId},${caller.activeRunId!},${seq},${now})
        ON CONFLICT(child_thread_id) DO UPDATE SET parent_thread_id=excluded.parent_thread_id,run_id=excluded.run_id,board_seq=excluded.board_seq,created_at=excluded.created_at`;
    } else {
      yield* sql`DELETE FROM pts_board_waits WHERE child_thread_id=${caller.id}`;
    }
    return { from, to, threadId, seq };
  });

  const wait = Effect.fn("PtsBoardService.wait")(
    function* (caller: Caller, input: typeof PtsWaitInput.Type) {
      const member = yield* authorize(caller, "write");
      if (member.threadId === caller.id || !caller.activeRunId)
        return yield* new PtsError({ message: "Only a running delegated worker can wait." });
      if (input.sinceSeq !== undefined) {
        const [row] = yield* sql<{ count: number }>`SELECT COUNT(*) AS count FROM pts_board_posts
      WHERE thread_id=${member.threadId} AND seq>${input.sinceSeq} AND from_handle<>${member.from} AND kind<>'retire'
      AND EXISTS (SELECT 1 FROM json_each(to_json) WHERE value IN (${member.from},'all'))`;
        if (row && row.count > 0)
          return {
            waited: false,
            unreadMentions: row.count,
            seq: null,
            message: "Read new mentions now with pts_board_read.",
          };
      }
      const { seq } = yield* append(caller, member, {
        kind: "wait",
        body: input.body ?? "Waiting for a mention.",
      });
      return {
        waited: true,
        unreadMentions: 0,
        seq,
        message: "End your turn now. A board mention will start a new turn. Do not poll.",
      };
    },
    sql.withTransaction,
    Effect.mapError(boardError),
  );

  const retire = Effect.fn("PtsBoardService.retire")(function* (
    caller: Caller,
    input: typeof PtsPostInput.Type,
  ) {
    const handle = input.payload?.handle;
    if (boardThreadId(caller) !== caller.id || !handle)
      return yield* new PtsError({
        message: "Only the parent can retire a worker. Supply payload.handle.",
      });
    // Spawn bindings are immutable. Take the worker lock before opening the write
    // transaction so an earlier wake can commit while retirement waits.
    const [worker] = yield* sql<{
      childThreadId: ThreadId;
    }>`SELECT json_extract(payload_json,'$.childThreadId') AS childThreadId
      FROM pts_board_posts WHERE thread_id=${caller.id} AND kind='spawn' AND json_extract(payload_json,'$.handle')=${handle} LIMIT 1`;
    if (!worker) return yield* new PtsError({ message: "Unknown worker handle." });
    const { childThreadId } = worker;
    return yield* wakes.withLock(
      childThreadId,
      Effect.gen(function* () {
        const { seq, released } = yield* sql.withTransaction(
          Effect.gen(function* () {
            const { seq } = yield* append(caller, yield* authorize(caller, "write"), input);
            return { seq, released: yield* clearBoardWait(childThreadId) };
          }),
        );
        if (released) yield* orchestrator.recoverDelegatedTask(childThreadId);
        return { seq, escalated: false, woken: [], warning: null };
      }),
    );
  });
  const claim = Effect.fn("PtsBoardService.claim")(function* (
    caller: Caller,
    input: typeof PtsPostInput.Type,
    limit: number,
  ) {
    const { threadId, from, to, seq } = yield* append(
      caller,
      yield* authorize(caller, "write"),
      input,
    );
    let escalated = false;
    const peer = to[0];
    if (
      input.kind === "message" &&
      to.length === 1 &&
      peer &&
      peer !== from &&
      peer !== "lead" &&
      from !== "lead" &&
      peer !== "all"
    ) {
      const rounds = 2 * limit;
      const recent = yield* sql<{
        sender: string;
        target: string;
        kind: string;
      }>`SELECT from_handle AS sender,to_json AS target,kind FROM pts_board_posts
        WHERE thread_id=${threadId} AND seq<${seq} AND from_handle IN (${from},${peer})
          AND (kind IN ('finding','decision','artifact','done') OR
            (kind='message' AND ((from_handle=${from} AND to_json=${encodeJson([peer])}) OR
                                  (from_handle=${peer} AND to_json=${encodeJson([from])}))))
          ORDER BY seq DESC LIMIT ${rounds}`;
      escalated =
        recent.length === rounds &&
        recent.every(
          (post, i) =>
            post.kind === "message" &&
            post.sender === (i % 2 ? from : peer) &&
            post.target === encodeJson([i % 2 ? peer : from]),
        );
    }
    const waiting = to.length
      ? yield* sql<WaitRow>`SELECT w.child_thread_id AS childThreadId,w.run_id AS runId,w.board_seq AS seq,p.from_handle AS handle
      FROM pts_board_waits w JOIN pts_board_posts p ON p.thread_id=w.parent_thread_id AND p.seq=w.board_seq
      WHERE w.parent_thread_id=${threadId}`
      : [];
    const targets = waiting.filter((w) => to.includes("all") || to.includes(w.handle));
    return { targets, seq, from, threadId, escalated };
  });
  const post = Effect.fn("PtsBoardService.post")(
    function* (caller: Caller, input: typeof PtsPostInput.Type) {
      if (input.kind === "retire") return yield* retire(caller, input);
      const pingPongLimit = input.kind === "message" ? (yield* settings.get()).pingPongLimit : 0;
      const { targets, seq, from, threadId, escalated } = yield* sql.withTransaction(
        claim(caller, input, pingPongLimit),
      );
      const woken: string[] = [];
      const warnings: string[] = [];
      if (escalated)
        warnings.push("Repeated exchanges without a finding or decision. Escalate to the parent.");
      for (const target of targets) {
        const { childThreadId, runId, handle } = target;
        const key = `pts:${threadId}:${seq}:${childThreadId}`;
        const release = sql`DELETE FROM pts_board_waits WHERE child_thread_id=${childThreadId} AND run_id=${runId} AND board_seq=${target.seq} RETURNING run_id`;
        yield* wakes.withLock(
          childThreadId,
          Effect.gen(function* () {
            const child = yield* threads.getThreadShell(childThreadId);
            const current =
              yield* sql`SELECT 1 FROM pts_board_waits WHERE child_thread_id=${childThreadId} AND parent_thread_id=${threadId}
                AND run_id=${runId} AND board_seq=${target.seq}
                AND NOT EXISTS (SELECT 1 FROM pts_board_posts WHERE thread_id=${threadId}
                  AND kind='retire' AND json_extract(payload_json,'$.handle')=${handle})`;
            if (!current.length) return;
            if (
              !child ||
              child.deletedAt !== null ||
              child.archivedAt !== null ||
              child.projectId !== caller.projectId ||
              child.latestRunId !== runId ||
              child.status === "failed" ||
              child.status === "interrupted" ||
              child.status === "cancelled"
            ) {
              if ((yield* release).length) yield* orchestrator.recoverDelegatedTask(childThreadId);
              return;
            }
            yield* threads
              .sendToThread({
                projectId: caller.projectId,
                threadId: childThreadId,
                senderThreadId: caller.id,
                commandId: CommandId.make(key),
                messageId: MessageId.make(key),
                text: `Board #${seq} from @${from} mentions you. Use pts_board_read to read it.`,
                attachments: [],
                mode: "queue",
                createdBy: "agent",
                creationSource: "server",
              })
              .pipe(
                Effect.provideService(BoardWait.ExpectedBoardWait, {
                  childThreadId,
                  parentThreadId: threadId,
                  runId,
                  boardSeq: target.seq,
                }),
                Effect.provideService(DispatchModeLimit, {
                  runtimeMode: caller.runtimeMode,
                  interactionMode: caller.interactionMode,
                }),
              );
            yield* release;
            woken.push(handle);
          }).pipe(
            Effect.catch((error) =>
              Effect.gen(function* () {
                if (error._tag === "PtsStaleBoardWakeError") return;
                if (error._tag === "OrchestratorThreadAboveModeLimitError") {
                  warnings.push(`Could not wake @${handle}. Permission denied.`);
                  return;
                }
                if (
                  error._tag === "ThreadManagementThreadArchivedError" ||
                  error._tag === "ThreadManagementThreadNotFoundError" ||
                  error._tag === "OrchestratorRuntimeModeAboveCeilingError" ||
                  error._tag === "OrchestratorSubagentThreadReadOnlyError"
                ) {
                  if ((yield* release).length)
                    yield* orchestrator.recoverDelegatedTask(childThreadId);
                  warnings.push(
                    `Could not wake @${handle}. Worker unavailable or permission denied.`,
                  );
                  return;
                }
                warnings.push(`Could not wake @${handle}. Mention them again to retry.`);
              }),
            ),
          ),
        );
      }
      return { seq, escalated, woken, warning: warnings.join(" ") || null };
    },
    Effect.uninterruptible,
    Effect.mapError(boardError),
  );

  const cursors = new Map<ThreadId, number>();
  const read = Effect.fn("PtsBoardService.read")(function* (
    caller: Caller,
    input: typeof PtsReadInput.Type,
  ) {
    const { threadId, from: handle } = yield* authorize(caller, "read");
    const cursor = input.sinceSeq ?? cursors.get(caller.id) ?? 0;
    const rows = yield* decodePosts(
      input.seqs
        ? input.seqs.length
          ? yield* sql`SELECT ${columns} FROM pts_board_posts WHERE thread_id=${threadId} AND ${sql.in("seq", input.seqs)} ORDER BY seq`
          : []
        : yield* sql`SELECT ${columns} FROM pts_board_posts WHERE thread_id=${threadId} AND seq>${cursor}
      AND from_handle<>${handle} AND (
        seq IN (SELECT seq FROM pts_board_posts WHERE thread_id=${threadId} AND kind='decision' ORDER BY seq DESC LIMIT 3)
        OR EXISTS (SELECT 1 FROM json_each(to_json) WHERE value IN (${handle},'all'))
      )
      ORDER BY seq LIMIT 51`,
    );
    const posts: PtsBoardPost[] = [];
    let remaining = (input.maxTokens ?? 2000) * 4 - jsonBytes({ posts: [], truncated: false });
    let truncated = !input.seqs && rows.length > 50;
    for (const post of input.seqs ? rows : rows.slice(0, 50)) {
      const size = jsonBytes(post) + 1;
      if (size > remaining) {
        truncated = true;
        if (!posts.length) {
          const preview = {
            ...post,
            body: "",
            translation: null,
            summaryKo: null,
            payload: {},
            toHandles: [],
          };
          const available = remaining - jsonBytes(preview) - 1;
          let length = Math.min(available, post.body.length);
          while (length > 0 && jsonBytes(post.body.slice(0, length)) - 2 > available) {
            length = Math.floor(length / 2);
          }
          if (length > 0) posts.push({ ...preview, body: post.body.slice(0, length) });
        }
        break;
      }
      posts.push(post);
      remaining -= size;
    }
    const last = posts.at(-1);
    if (!input.seqs && last)
      cursors.set(caller.id, Math.max(last.seq, cursors.get(caller.id) ?? 0));
    return { posts, truncated };
  }, Effect.mapError(boardError));

  return PtsBoardService.of({ authorize, post, wait, read, listPosts, hasActiveWait, clearWait });
});
export const layer = Layer.effect(PtsBoardService, make).pipe(Layer.provide(BoardWait.layer));
