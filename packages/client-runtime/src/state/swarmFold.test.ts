import { expect, it } from "vite-plus/test";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PtsBoardPost } from "@t3tools/contracts/pts";
import { foldSwarmBoard } from "./swarmFold.ts";

it("replays membership, directed mentions and waits at the requested sequence", () => {
  const posts: PtsBoardPost[] = [];
  const add = (
    kind: PtsBoardPost["kind"],
    fromHandle: string,
    toHandles: string[] = [],
    payload: PtsBoardPost["payload"] = {},
  ) =>
    posts.push({
      seq: posts.length + 1,
      threadId: ThreadId.make("parent"),
      kind,
      fromHandle,
      toHandles,
      payload,
      body: "ok",
      summaryKo: null,
      translation: null,
      createdAt: "now",
      lang: "en",
    });
  for (const handle of ["ui", "api"])
    add("spawn", "lead", [], {
      handle,
      childThreadId: ThreadId.make(handle),
      group: "team",
      worktreeMode: "share",
      worktreeName: "wt",
    });
  add("wait", "ui");
  add("message", "api", ["all", "ui"]);
  add("finding", "ui", ["api"]);
  add("message", "api", ["ui"]);
  add("done", "ui");
  add("retire", "lead", [], { handle: "api" });
  const retire = { ...posts[7]!, seq: 4, toHandles: ["all", "ui"] };
  expect(
    foldSwarmBoard([posts[6]!, retire, ...posts.slice(0, 3)], 4, { expandAll: true })
      .waitingHandles,
  ).toEqual(["ui"]);
  expect(foldSwarmBoard(posts, 3).waitingHandles).toEqual(["ui"]);
  expect(foldSwarmBoard(posts, 4).counts.working).toBe(2);
  const board = foldSwarmBoard(posts, 8, { expandAll: true });
  expect(board.groups).toEqual({ team: ["ui", "api"] });
  expect(board.workers[0]).toMatchObject({
    status: "done",
    worktreeMode: "share",
    worktreeName: "wt",
    postCount: 3,
  });
  expect(board.counts.retired).toBe(1);
  expect(board.mentionEdges).toEqual([
    { from: "api", to: "ui", count: 2 },
    { from: "ui", to: "api", count: 1 },
  ]);
});
