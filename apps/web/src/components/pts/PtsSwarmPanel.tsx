import { foldSwarmBoard } from "@t3tools/client-runtime/state/swarmFold";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PtsBoardPost } from "@t3tools/contracts/pts";
import { T, useGT } from "gt-react";

import { type PtsSwarmTab, usePtsUiStore } from "../../ptsUiStore";
import { ptsBoardPostsAtom, ptsProjectSwarmsAtom } from "../../state/pts";
import { useEnvironmentQuery, useEnvironmentQueryData } from "../../state/query";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { type LiveWorker, liveWorkers } from "./ptsPresentation";
import { PtsSwarmBoard } from "./PtsSwarmBoard";
import { PtsSwarmMembers } from "./PtsSwarmMembers";
import { PtsSwarmOverview } from "./PtsSwarmOverview";
import { PtsTranslatorBar } from "./PtsTranslatorBar";
import { SwarmGraph } from "./SwarmGraph";

const NO_POSTS: readonly PtsBoardPost[] = [];

/** One thread's swarm: its overview, board, members, and graph over the same posts. */
export function PtsSwarmPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId | null;
  readonly onOpenWorker: (childThreadId: ThreadId) => void;
  /** Off where the page around it already shows the bar for this board. */
  readonly showTranslator?: boolean;
}) {
  const { threadRef, projectId, onOpenWorker, showTranslator = true } = props;
  const { environmentId, threadId } = threadRef;
  const threadKey = scopedThreadKey(threadRef);
  const gt = useGT();
  const tab = usePtsUiStore((state) => state.swarmTabByKey[threadKey] ?? "overview");
  const setSwarmTab = usePtsUiStore((state) => state.setSwarmTab);
  const revealSeq = usePtsUiStore((state) => state.revealSeq);
  const showKorean = usePtsUiStore((state) => state.boardShowKorean);
  const postsAtom = ptsBoardPostsAtom(environmentId, threadId);
  const loadedPosts = useEnvironmentQueryData(postsAtom);
  const posts = loadedPosts ?? NO_POSTS;
  const swarms = useEnvironmentQueryData(
    projectId === null ? null : ptsProjectSwarmsAtom(environmentId, projectId),
  );
  const board = foldSwarmBoard(posts);
  const summary = swarms?.find((swarm) => swarm.threadId === threadId) ?? null;
  const workers: readonly LiveWorker[] =
    projectId === null ? board.workers : liveWorkers(board.workers, posts, summary);

  return (
    <div data-pts-swarm-panel={threadId} className="flex h-full min-h-0 flex-col bg-background">
      {showTranslator ? (
        <PtsTranslatorBar environmentId={environmentId} threadId={threadId} />
      ) : null}
      <div className="flex shrink-0 items-center px-2 py-1.5">
        <ToggleGroup
          aria-label={gt`Swarm view`}
          value={[tab]}
          onValueChange={([value]) => {
            if (value !== undefined) setSwarmTab(threadKey, value as PtsSwarmTab);
          }}
        >
          <Toggle value="overview">
            <T context="swarm view">Overview</T>
          </Toggle>
          <Toggle value="board">
            <T context="swarm view: the feed of posts">Board</T>
          </Toggle>
          <Toggle value="members">
            <T context="swarm view: the workers">Members</T>
          </Toggle>
          <Toggle value="graph">
            <T context="swarm view: who mentions whom">Graph</T>
          </Toggle>
        </ToggleGroup>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {loadedPosts === null ? (
          <PostsStatus threadRef={threadRef} />
        ) : tab === "graph" ? (
          <SwarmGraph
            className="min-h-0 flex-1"
            posts={posts}
            showKorean={showKorean}
            onSelectSeq={(seq) => revealSeq(threadKey, threadId, seq)}
            onSelectWorkerThread={(childThreadId) => onOpenWorker(childThreadId)}
          />
        ) : posts.length === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
            <p className="text-sm font-medium text-foreground">
              <T>No swarm activity yet</T>
            </p>
            <p className="max-w-72 text-xs text-balance text-muted-foreground">
              <T>Workers and their posts appear here once this thread starts a swarm.</T>
            </p>
          </div>
        ) : tab === "board" ? (
          <PtsSwarmBoard
            key={threadKey}
            threadRef={threadRef}
            projectId={projectId}
            posts={posts}
            showKorean={showKorean}
          />
        ) : tab === "members" ? (
          <PtsSwarmMembers
            environmentId={environmentId}
            projectId={projectId}
            workers={workers}
            activeWaits={projectId === null ? null : (summary?.activeWaitChildThreadIds ?? [])}
            onOpenWorker={onOpenWorker}
          />
        ) : (
          <PtsSwarmOverview
            workers={workers}
            posts={posts}
            showKorean={showKorean}
            onSelectSeq={(seq) => revealSeq(threadKey, threadId, seq)}
            onOpenWorker={onOpenWorker}
          />
        )}
      </div>
    </div>
  );
}

// Reads the whole query, whose refetches change it every few seconds, only while nothing has loaded.
function PostsStatus(props: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = props.threadRef;
  const query = useEnvironmentQuery(ptsBoardPostsAtom(environmentId, threadId));
  if (query.error === null) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      <p className="max-w-80 text-xs text-pretty text-muted-foreground" dir="auto">
        {query.error}
      </p>
      <Button variant="outline" size="xs" onClick={query.refresh}>
        <T>Try again</T>
      </Button>
    </div>
  );
}
