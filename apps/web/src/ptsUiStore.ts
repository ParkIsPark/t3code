import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

const PTS_UI_STORAGE_KEY = "t3code:pts-ui:v1";

const ThreadSubView = Schema.Literals(["chat", "swarm"]);
export type PtsThreadSubView = typeof ThreadSubView.Type;
const SwarmTab = Schema.Literals(["overview", "board", "members", "graph"]);
export type PtsSwarmTab = typeof SwarmTab.Type;

const ThreadScale = Schema.Literals(["auto", "single", "swarm"]);
export type PtsThreadScale = typeof ThreadScale.Type;

const PersistedPtsUi = Schema.Struct({
  boardShowKorean: Schema.Boolean,
  openThreadByProjectKey: Schema.Record(Schema.String, Schema.NullOr(ThreadId)),
  threadSubViewByKey: Schema.Record(Schema.String, ThreadSubView),
  swarmTabByKey: Schema.Record(Schema.String, SwarmTab),
  // Optional: state saved before this field existed must still load.
  draftScaleByThreadId: Schema.optionalKey(Schema.Record(Schema.String, ThreadScale)),
});
const decodePersisted = Schema.decodeUnknownOption(PersistedPtsUi);

export interface PtsOpenDocument {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly title: string;
  readonly path: string | null;
  readonly content: string;
  /** Set for a pinned artifact, whose saved content then wins over `content`. */
  readonly artifactId: string | null;
  readonly sourceThreadId: ThreadId | null;
}

interface PtsUiState {
  /** One toggle for every board, so the swarm views and the project board never disagree. */
  readonly boardShowKorean: boolean;
  /** By scoped project key: the thread the Threads tab is drilled into. */
  readonly openThreadByProjectKey: Readonly<Record<string, ThreadId | null>>;
  /** By scoped thread key; "chat" when unset. */
  readonly threadSubViewByKey: Readonly<Record<string, PtsThreadSubView>>;
  /** By scoped thread key; "overview" when unset. */
  readonly swarmTabByKey: Readonly<Record<string, PtsSwarmTab>>;
  /**
   * Picked in a draft, by the thread id it will start with, which survives a move to another
   * machine. The server keeps it once the thread starts; see `startWithDraftScale`.
   */
  readonly draftScaleByThreadId: Readonly<Record<string, PtsThreadScale>>;
  /** The post a board scrolls to next; `nonce` tells a repeated request from a handled one. */
  readonly highlightSeq: {
    readonly threadId: ThreadId;
    readonly seq: number;
    readonly nonce: number;
  } | null;
  readonly openDocument: PtsOpenDocument | null;
  readonly setBoardShowKorean: (show: boolean) => void;
  readonly setOpenThread: (projectKey: string, threadId: ThreadId | null) => void;
  readonly setThreadSubView: (threadKey: string, view: PtsThreadSubView) => void;
  readonly setSwarmTab: (threadKey: string, tab: PtsSwarmTab) => void;
  readonly setDraftScale: (threadId: ThreadId, scale: PtsThreadScale | null) => void;
  /** Switches the thread's swarm to its board and scrolls to `seq`. */
  readonly revealSeq: (threadKey: string, threadId: ThreadId, seq: number) => void;
  readonly settleHighlight: (nonce: number) => void;
  readonly setOpenDocument: (document: PtsOpenDocument | null) => void;
}

let lastHighlightNonce = 0;

export const usePtsUiStore = create<PtsUiState>()(
  persist(
    (set) => ({
      boardShowKorean: false,
      openThreadByProjectKey: {},
      threadSubViewByKey: {},
      swarmTabByKey: {},
      draftScaleByThreadId: {},
      highlightSeq: null,
      openDocument: null,
      setBoardShowKorean: (boardShowKorean) => set({ boardShowKorean }),
      setOpenThread: (projectKey, threadId) =>
        set((state) => ({
          openThreadByProjectKey: { ...state.openThreadByProjectKey, [projectKey]: threadId },
        })),
      setThreadSubView: (threadKey, view) =>
        set((state) => ({
          threadSubViewByKey: { ...state.threadSubViewByKey, [threadKey]: view },
        })),
      setSwarmTab: (threadKey, tab) =>
        set((state) => ({ swarmTabByKey: { ...state.swarmTabByKey, [threadKey]: tab } })),
      setDraftScale: (threadId, scale) =>
        set((state) => {
          const { [threadId]: _, ...others } = state.draftScaleByThreadId;
          return {
            draftScaleByThreadId: scale === null ? others : { ...others, [threadId]: scale },
          };
        }),
      revealSeq: (threadKey, threadId, seq) => {
        lastHighlightNonce += 1;
        const highlightSeq = { threadId, seq, nonce: lastHighlightNonce };
        set((state) => ({
          highlightSeq,
          swarmTabByKey: { ...state.swarmTabByKey, [threadKey]: "board" },
        }));
      },
      settleHighlight: (nonce) =>
        set((state) => (state.highlightSeq?.nonce === nonce ? { highlightSeq: null } : state)),
      setOpenDocument: (openDocument) => set({ openDocument }),
    }),
    {
      name: PTS_UI_STORAGE_KEY,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window === "undefined" ? undefined : window.localStorage),
      ),
      partialize: ({
        boardShowKorean,
        openThreadByProjectKey,
        threadSubViewByKey,
        swarmTabByKey,
        draftScaleByThreadId,
      }) => ({
        boardShowKorean,
        openThreadByProjectKey,
        threadSubViewByKey,
        swarmTabByKey,
        draftScaleByThreadId,
      }),
      merge: (persisted, current) => ({
        ...current,
        ...Option.getOrElse(decodePersisted(persisted), () => ({})),
      }),
    },
  ),
);
