import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { msg, part, plural, T, useGT, useMessages, type Msg } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  ClockIcon,
  ListFilterIcon,
  PinIcon,
  PlusIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { readNewThreadProjectRef } from "../../lib/newThreadProject";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { type PtsThreadSubView, usePtsUiStore } from "../../ptsUiStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { useProject, useQuietThreadShell, useQuietThreadShells } from "../../state/entities";
import { ptsProjectSwarmsAtom } from "../../state/pts";
import { useEnvironmentQueryData } from "../../state/query";
import { buildThreadRouteParams } from "../../threadRoutes";
import SideThreadPane from "../chat/SideThreadPane";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { PtsPanelNote } from "./PtsPanelSection";
import {
  isProjectThread,
  THREAD_TONE_DOTS,
  THREAD_TONE_LABELS,
  THREAD_TONES,
  threadTone,
} from "./ptsPresentation";
import { PtsSwarmPanel } from "./PtsSwarmPanel";

type GroupBy = "status" | "scale";
type SortBy = "recent" | "created";

const SCALE_LABELS = {
  swarm: msg({ context: "project threads group: threads that run workers" })`Swarms`,
  single: msg({ context: "project threads group: threads without workers" })`Single threads`,
};

interface ThreadsPanelProps {
  /** The center thread, whose panel shows this tab. */
  readonly hostRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly parentPanel: SideChatParentPanel;
}

export function PtsProjectThreadsPanel(props: ThreadsPanelProps) {
  const { hostRef, projectId } = props;
  const { environmentId } = hostRef;
  const projectKey = scopedProjectKey(scopeProjectRef(environmentId, projectId));
  const openThreadId = usePtsUiStore((state) => state.openThreadByProjectKey[projectKey] ?? null);
  const setOpenThread = usePtsUiStore((state) => state.setOpenThread);
  const openShell = useQuietThreadShell(
    openThreadId === null ? null : scopeThreadRef(environmentId, openThreadId),
  );
  const [groupBy, setGroupBy] = useState<GroupBy>("status");
  const [sortBy, setSortBy] = useState<SortBy>("recent");
  // The remembered thread can have been deleted, archived, or moved since; the list then shows.
  if (openShell !== null && isProjectThread(openShell) && openShell.projectId === projectId) {
    return (
      <OpenProjectThread
        {...props}
        key={openShell.id}
        thread={openShell}
        onBack={() => setOpenThread(projectKey, null)}
      />
    );
  }
  return (
    <ProjectThreadList
      {...props}
      groupBy={groupBy}
      sortBy={sortBy}
      onGroupBy={setGroupBy}
      onSortBy={setSortBy}
      onOpen={(threadId) => setOpenThread(projectKey, threadId)}
    />
  );
}

function OpenProjectThread(
  props: ThreadsPanelProps & {
    readonly thread: EnvironmentThreadShell;
    readonly onBack: () => void;
  },
) {
  const { hostRef, projectId, thread } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const threadRef = scopeThreadRef(hostRef.environmentId, thread.id);
  const threadKey = scopedThreadKey(threadRef);
  const view = usePtsUiStore((state) => state.threadSubViewByKey[threadKey] ?? "chat");
  const setThreadSubView = usePtsUiStore((state) => state.setThreadSubView);
  const isCenterThread = thread.id === hostRef.threadId;
  const header = (
    <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border/60 pr-1.5 pl-2">
      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt`Back to project threads`}
            onClick={props.onBack}
          >
            <ArrowLeftIcon />
          </Button>
        }
        label={<T>Back to project threads</T>}
        side="bottom"
      />
      <h2
        className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
        dir={textDirection(thread.title)}
      >
        {thread.title}
      </h2>
      <ToggleGroup
        aria-label={gt`Thread view`}
        value={[view]}
        onValueChange={([value]) => {
          if (value !== undefined) setThreadSubView(threadKey, value as PtsThreadSubView);
        }}
      >
        <Toggle value="chat">
          <T context="thread view: its conversation">Chat</T>
        </Toggle>
        <Toggle value="swarm">
          <T context="thread view: its workers and board">Swarm</T>
        </Toggle>
      </ToggleGroup>
      {isCenterThread ? null : (
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Open in center`}
              onClick={() =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(threadRef),
                })
              }
            >
              <ArrowUpRightIcon />
            </Button>
          }
          label={<T>Open in center</T>}
          side="bottom"
        />
      )}
    </div>
  );
  if (view === "swarm") {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {header}
        <div className="min-h-0 flex-1">
          <PtsSwarmPanel
            threadRef={threadRef}
            projectId={projectId}
            onOpenWorker={(childThreadId) =>
              useRightPanelStore.getState().openThread(hostRef, childThreadId)
            }
          />
        </div>
      </div>
    );
  }
  if (isCenterThread) {
    // Two live chats of one thread would share a composer draft and fight over the scroll position.
    return (
      <div className="flex h-full min-h-0 flex-col">
        {header}
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-sm font-medium text-foreground">
            <T>Already open in center</T>
          </p>
          <Button variant="outline" size="xs" onClick={() => setThreadSubView(threadKey, "swarm")}>
            <T>Show its swarm</T>
          </Button>
        </div>
      </div>
    );
  }
  return (
    <SideThreadPane
      parentRef={hostRef}
      surface={{ id: `thread:${thread.id}`, kind: "thread", threadId: thread.id }}
      parentPanel={props.parentPanel}
      headerSlot={header}
      onClose={props.onBack}
    />
  );
}

function ProjectThreadList(
  props: ThreadsPanelProps & {
    readonly groupBy: GroupBy;
    readonly sortBy: SortBy;
    readonly onGroupBy: (groupBy: GroupBy) => void;
    readonly onSortBy: (sortBy: SortBy) => void;
    readonly onOpen: (threadId: ThreadId) => void;
  },
) {
  const { hostRef, projectId, groupBy, sortBy } = props;
  const { environmentId } = hostRef;
  const gt = useGT();
  const m = useMessages();
  const newThread = useNewThreadHandler();
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const swarms = useEnvironmentQueryData(ptsProjectSwarmsAtom(environmentId, projectId));
  const workersByThread = new Map(swarms?.map((swarm) => [swarm.threadId, swarm.totalWorkers]));
  const changedAt = (thread: EnvironmentThreadShell) =>
    sortBy === "created" ? thread.createdAt : thread.updatedAt;
  const threads = useQuietThreadShells()
    .filter(
      (thread) =>
        thread.environmentId === environmentId &&
        thread.projectId === projectId &&
        isProjectThread(thread),
    )
    .toSorted((left, right) => changedAt(right).localeCompare(changedAt(left)));
  const isSwarm = (thread: EnvironmentThreadShell) => (workersByThread.get(thread.id) ?? 0) > 0;
  const groups: ReadonlyArray<{
    readonly key: string;
    readonly label: string | Msg;
    readonly threads: readonly EnvironmentThreadShell[];
  }> =
    groupBy === "status"
      ? THREAD_TONES.map((tone) => ({
          key: tone,
          label: THREAD_TONE_LABELS[tone],
          threads: threads.filter((thread) => threadTone(thread) === tone),
        }))
      : [
          { key: "swarm", label: SCALE_LABELS.swarm, threads: threads.filter(isSwarm) },
          {
            key: "single",
            label: SCALE_LABELS.single,
            threads: threads.filter((thread) => !isSwarm(thread)),
          },
        ];
  const openTab = (kind: "pts-scheduled" | "pts-view") =>
    useRightPanelStore.getState().open(hostRef, kind);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/60 pr-1.5 pl-3">
        <h2 className="min-w-0 flex-1 truncate text-xs font-medium text-foreground" dir="auto">
          {project?.title}
        </h2>
        <Button
          variant="ghost-muted"
          size="xs"
          onClick={() =>
            void newThread(readNewThreadProjectRef(scopeProjectRef(environmentId, projectId)))
          }
        >
          <PlusIcon />
          <T>New thread</T>
        </Button>
        <Menu>
          <SharedTooltipTrigger
            render={
              <MenuTrigger
                render={
                  <Button variant="ghost-muted" size="icon-xs" aria-label={gt`View options`} />
                }
              />
            }
            label={<T>View options</T>}
          >
            <ListFilterIcon />
          </SharedTooltipTrigger>
          <MenuPopup align="end">
            <MenuGroup>
              <MenuGroupLabel>
                <T>Group by</T>
              </MenuGroupLabel>
              <MenuRadioGroup
                value={groupBy}
                onValueChange={(value: GroupBy) => props.onGroupBy(value)}
              >
                <MenuRadioItem value="status">
                  <T context="group threads by their status">Status</T>
                </MenuRadioItem>
                <MenuRadioItem value="scale">
                  <T context="group threads by whether they run a swarm">Scale</T>
                </MenuRadioItem>
              </MenuRadioGroup>
            </MenuGroup>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>
                <T>Sort by</T>
              </MenuGroupLabel>
              <MenuRadioGroup
                value={sortBy}
                onValueChange={(value: SortBy) => props.onSortBy(value)}
              >
                <MenuRadioItem value="recent">
                  <T context="sort threads by last update">Recent</T>
                </MenuRadioItem>
                <MenuRadioItem value="created">
                  <T context="sort threads by creation time">Created</T>
                </MenuRadioItem>
              </MenuRadioGroup>
            </MenuGroup>
          </MenuPopup>
        </Menu>
        <Menu>
          <SharedTooltipTrigger
            render={
              <MenuTrigger
                render={
                  <Button variant="ghost-muted" size="icon-xs" aria-label={gt`Add project tab`} />
                }
              />
            }
            label={<T>Add project tab</T>}
          >
            <PlusIcon />
          </SharedTooltipTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => openTab("pts-scheduled")}>
              <ClockIcon />
              <T>Scheduled tasks</T>
            </MenuItem>
            <MenuItem onClick={() => openTab("pts-view")}>
              <PinIcon />
              <T>Custom view</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {threads.length === 0 ? (
          <div className="pt-2">
            <PtsPanelNote>
              <T>No threads in this project yet.</T>
            </PtsPanelNote>
          </div>
        ) : null}
        {groups
          .filter((group) => group.threads.length > 0)
          .map((group) => (
            <section key={group.key} className="pb-1">
              <h3 className="px-3 pt-2 pb-1 text-2xs font-medium text-muted-foreground">
                {m(group.label)}
              </h3>
              <ul className="m-0 list-none p-0">
                {group.threads.map((thread) => (
                  <ThreadRow
                    key={thread.id}
                    thread={thread}
                    workers={workersByThread.get(thread.id) ?? 0}
                    shownAt={changedAt(thread)}
                    isCenterThread={thread.id === hostRef.threadId}
                    onOpen={() => props.onOpen(thread.id)}
                  />
                ))}
              </ul>
            </section>
          ))}
      </div>
    </div>
  );
}

function ThreadRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly workers: number;
  readonly shownAt: string;
  readonly isCenterThread: boolean;
  readonly onOpen: () => void;
}) {
  const { thread, workers } = props;
  const gt = useGT();
  const m = useMessages();
  const tone = threadTone(thread);
  return (
    <li>
      <button
        type="button"
        onClick={props.onOpen}
        className="flex h-8 w-full cursor-pointer items-center gap-2 px-3 text-left hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className={cn("size-1.5 shrink-0 rounded-full", THREAD_TONE_DOTS[tone])}>
          <span className="sr-only">{m(THREAD_TONE_LABELS[tone])}</span>
        </span>
        <span
          className="min-w-0 flex-1 truncate text-xs text-foreground"
          dir={textDirection(thread.title)}
        >
          {thread.title}
        </span>
        {props.isCenterThread ? (
          <span className="shrink-0 text-2xs text-muted-foreground">
            <T context="project thread row: this thread is the one in the center">In center</T>
          </span>
        ) : null}
        {workers > 0 ? (
          <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
            {gt`${plural(
              { count: workers },
              {
                one: part`${{ count: workers }} worker`,
                other: part`${{ count: workers }} workers`,
              },
            )}`}
          </span>
        ) : null}
        <span className="shrink-0 text-2xs text-muted-foreground">
          <RelativeTime timestamp={props.shownAt} />
        </span>
      </button>
    </li>
  );
}
