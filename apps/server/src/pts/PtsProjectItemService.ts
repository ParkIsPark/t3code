import {
  PtsError,
  PtsProjectItem,
  PtsProjectItemKind,
  type PtsBoardSource,
  type PtsItemKey,
  type PtsListItems,
  type PtsRecordDecision,
} from "@t3tools/contracts/pts";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "./PtsSettingsService.ts";

type ItemResult = Effect.Effect<PtsProjectItem, PtsError>;
export class PtsProjectItemService extends Context.Service<
  PtsProjectItemService,
  {
    readonly promote: (source: typeof PtsBoardSource.Type) => ItemResult;
    readonly unpromote: (source: typeof PtsBoardSource.Type) => ItemResult;
    readonly unpromoteItem: (key: typeof PtsItemKey.Type) => ItemResult;
    readonly restore: (key: typeof PtsItemKey.Type) => ItemResult;
    readonly recordDecision: (input: typeof PtsRecordDecision.Type) => ItemResult;
    readonly listItems: (
      input: typeof PtsListItems.Type,
    ) => Effect.Effect<readonly PtsProjectItem[], PtsError>;
  }
>()("t3/pts/PtsProjectItemService") {}

const isPtsError = Schema.is(PtsError);
const isItemKind = Schema.is(PtsProjectItemKind);
const decodeTitle = Schema.decodeEffect(PtsProjectItem.fields.title);
const decodeItem = Schema.decodeUnknownEffect(PtsProjectItem);
const decodeItems = Schema.decodeUnknownEffect(Schema.Array(PtsProjectItem));
const itemError = (cause: unknown) =>
  isPtsError(cause) ? cause : new PtsError({ message: "Project board operation failed.", cause });
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* Settings.PtsSettingsService;
  const columns = sql`id,project_id AS projectId,kind,title,body,source_thread_id AS sourceThreadId,source_seq AS sourceSeq,created_at AS createdAt,removed_at AS removedAt`;
  const projectOf = Effect.fn("PtsProjectItemService.projectOf")(function* (threadId: ThreadId) {
    const thread = yield* threads.getThreadShell(threadId);
    if (!thread || thread.deletedAt !== null)
      return yield* new PtsError({ message: "Board thread not found." });
    return thread.projectId;
  });
  const item = Effect.fn("PtsProjectItemService.item")(function* (rows: readonly unknown[]) {
    if (!rows.length) return yield* new PtsError({ message: "Project item not found." });
    return yield* decodeItem(rows[0]);
  });
  const promote = Effect.fn("PtsProjectItemService.promote")(
    function* ({ threadId, seq }: typeof PtsBoardSource.Type) {
      const projectId = yield* projectOf(threadId);
      const [post] = yield* sql<{
        kind: string;
        body: string;
        summary: string | null;
        title: string | null;
      }>`
      SELECT kind,body,summary_ko AS summary,json_extract(payload_json,'$.title') AS title FROM pts_board_posts WHERE thread_id=${threadId} AND seq=${seq}`;
      if (
        !post ||
        !isItemKind(post.kind) ||
        !(yield* settings.get()).promotable.includes(post.kind)
      )
        return yield* new PtsError({ message: "This board post cannot be promoted." });
      const body = post.summary?.trim() || post.body;
      const firstLine =
        (post.summary?.trim() || post.title?.trim() || post.body.trim())
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean) ?? post.body.trim();
      const title = yield* decodeTitle(firstLine.slice(0, 256));
      const now = DateTime.formatIso(yield* DateTime.now);
      return yield* item(
        yield* sql`INSERT INTO pts_project_items(id,project_id,kind,title,body,source_thread_id,source_seq,created_at)
      VALUES(lower(hex(randomblob(16))),${projectId},${post.kind},${title},${body},${threadId},${seq},${now})
      ON CONFLICT(project_id,source_thread_id,source_seq) DO UPDATE SET removed_at=NULL,
        title=CASE WHEN trim(title)='' THEN excluded.title ELSE title END RETURNING ${columns}`,
      );
    },
    sql.withTransaction,
    Effect.mapError(itemError),
  );
  const unpromote = Effect.fn("PtsProjectItemService.unpromote")(
    function* ({ threadId, seq }: typeof PtsBoardSource.Type) {
      const projectId = yield* projectOf(threadId);
      const now = DateTime.formatIso(yield* DateTime.now);
      return yield* item(
        yield* sql`UPDATE pts_project_items SET removed_at=COALESCE(removed_at,${now})
      WHERE project_id=${projectId} AND source_thread_id=${threadId} AND source_seq=${seq} RETURNING ${columns}`,
      );
    },
    sql.withTransaction,
    Effect.mapError(itemError),
  );
  const unpromoteItem = Effect.fn("PtsProjectItemService.unpromoteItem")(
    function* ({ projectId, id }: typeof PtsItemKey.Type) {
      const now = DateTime.formatIso(yield* DateTime.now);
      return yield* item(
        yield* sql`UPDATE pts_project_items SET removed_at=COALESCE(removed_at,${now})
        WHERE project_id=${projectId} AND id=${id} RETURNING ${columns}`,
      );
    },
    sql.withTransaction,
    Effect.mapError(itemError),
  );
  const restore = Effect.fn("PtsProjectItemService.restore")(
    function* ({ projectId, id }: typeof PtsItemKey.Type) {
      return yield* item(
        yield* sql`UPDATE pts_project_items SET removed_at=NULL WHERE project_id=${projectId} AND id=${id} RETURNING ${columns}`,
      );
    },
    sql.withTransaction,
    Effect.mapError(itemError),
  );
  const recordDecision = Effect.fn("PtsProjectItemService.recordDecision")(
    function* ({ projectId, title, body }: typeof PtsRecordDecision.Type) {
      const projects =
        yield* sql`SELECT 1 FROM projection_projects WHERE project_id=${projectId} AND deleted_at IS NULL`;
      if (!projects.length) return yield* new PtsError({ message: "Project not found." });
      const now = DateTime.formatIso(yield* DateTime.now);
      return yield* item(
        yield* sql`INSERT INTO pts_project_items(id,project_id,kind,title,body,created_at)
      VALUES(lower(hex(randomblob(16))),${projectId},'decision',${title},${body ?? ""},${now}) RETURNING ${columns}`,
      );
    },
    sql.withTransaction,
    Effect.mapError(itemError),
  );
  const listItems = Effect.fn("PtsProjectItemService.listItems")(function* ({
    projectId,
    includeRemoved,
  }: typeof PtsListItems.Type) {
    return yield* decodeItems(
      yield* sql`SELECT ${columns} FROM pts_project_items
      WHERE project_id=${projectId} AND (${includeRemoved ? 1 : 0}=1 OR removed_at IS NULL) ORDER BY created_at DESC,rowid DESC`,
    );
  }, Effect.mapError(itemError));
  return PtsProjectItemService.of({
    promote,
    unpromote,
    unpromoteItem,
    restore,
    recordDecision,
    listItems,
  });
});
export const layer = Layer.effect(PtsProjectItemService, make);
