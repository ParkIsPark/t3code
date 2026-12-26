import { RegistryContext } from "@effect/atom-react";
import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { useContext, useState } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

import { useRightPanelStore } from "../../rightPanelStore";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { readThreadShell } from "../../state/entities";
import { ptsProjectMetaAtom } from "../../state/pts";
import { useUiStateStore } from "../../uiStateStore";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { showProjectThread } from "./projectThreadTarget";
import {
  isProjectThread,
  THREAD_TONE_DOTS,
  THREAD_TONE_LABELS,
  threadTone,
} from "./ptsPresentation";

const RECENT_THREADS = 5;
// The rows are not virtualized, and some sidebars hold a hundred projects.
const COLLAPSED_PROJECTS = 8;

let latestOpen = 0;

/** Starts an open that a later one supersedes; the result tells whether this is still the last. */
function beginOpen() {
  latestOpen += 1;
  const open = latestOpen;
  return () => open === latestOpen;
}

interface SectionActions {
  /** The thread in the center, if it is a server thread. */
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
  readonly onNewThread: (projectRef: ScopedProjectRef) => void;
}

/** The sidebar's projects, above its thread list: each opens its coordinator and workspace tabs. */
export function PtsSidebarProjectsSection(
  props: SectionActions & {
    readonly groups: readonly SidebarProjectSnapshot[];
    readonly threads: readonly EnvironmentThreadShell[];
    readonly onAddProject: () => void;
  },
) {
  const gt = useGT();
  const [showAll, setShowAll] = useState(false);
  const groups = props.groups.filter((group) => !group.archived);
  const shown = showAll ? groups : groups.slice(0, COLLAPSED_PROJECTS);
  const hiddenCount = groups.length - COLLAPSED_PROJECTS;
  return (
    <>
      <div className="relative" data-pts-sidebar-projects>
        <CollapsibleSectionHeader>
          <T>Projects</T>
        </CollapsibleSectionHeader>
        <span className="absolute inset-y-0 right-1 flex items-center bg-sidebar pl-1">
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`Add project`}
                onClick={props.onAddProject}
              >
                <PlusIcon />
              </Button>
            }
            label={<T>Add project</T>}
          />
        </span>
      </div>
      <ul className="m-0 mb-2 list-none p-0">
        {shown.map((group) => (
          <ProjectRow key={group.projectKey} {...props} group={group} />
        ))}
        {hiddenCount > 0 ? (
          <li>
            <button
              type="button"
              aria-expanded={showAll}
              onClick={() => setShowAll(!showAll)}
              className="flex h-7 w-full cursor-pointer items-center rounded-(--control-radius) pl-6 text-left text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {showAll
                ? gt`Show fewer projects`
                : gt`${plural(
                    { count: hiddenCount },
                    {
                      one: part`Show ${{ count: hiddenCount }} more project`,
                      other: part`Show ${{ count: hiddenCount }} more projects`,
                    },
                  )}`}
            </button>
          </li>
        ) : null}
      </ul>
      <CollapsibleSectionHeader>
        <T>Threads</T>
      </CollapsibleSectionHeader>
    </>
  );
}

function ProjectRow(
  props: SectionActions & {
    readonly group: SidebarProjectSnapshot;
    readonly threads: readonly EnvironmentThreadShell[];
  },
) {
  const { group, activeThreadRef, onOpenThread, onNewThread } = props;
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  // A key of its own: the thread list keeps its own folders open or closed under the plain one.
  const expansionKey = `projects-section:${group.projectKey}`;
  const expanded = useUiStateStore((state) => state.projectExpandedById[expansionKey] ?? false);
  const setProjectExpanded = useUiStateStore((state) => state.setProjectExpanded);
  const memberKeys = new Set(group.memberProjectRefs.map(scopedProjectKey));
  const threads = props.threads
    .filter(
      (thread) =>
        isProjectThread(thread) &&
        memberKeys.has(scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId))),
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const active =
    activeThreadRef === null
      ? undefined
      : threads.find(
          (thread) =>
            thread.id === activeThreadRef.threadId &&
            thread.environmentId === activeThreadRef.environmentId,
        );
  const projectRef = scopeProjectRef(group.environmentId, group.id);

  const openProject = async () => {
    const isLatest = beginOpen();
    const meta = await executeAtomQuery(
      registry,
      ptsProjectMetaAtom(projectRef.environmentId, projectRef.projectId),
      { reportFailure: false },
    );
    if (!isLatest()) return;
    const coordinatorId = meta._tag === "Success" ? meta.value.coordinatorThreadId : null;
    const coordinator =
      coordinatorId === null
        ? null
        : readThreadShell(scopeThreadRef(projectRef.environmentId, coordinatorId));
    const target =
      coordinator !== null &&
      coordinator.projectId === projectRef.projectId &&
      coordinator.environmentId === projectRef.environmentId &&
      isProjectThread(coordinator)
        ? coordinator
        : threads[0];
    // A new draft has no thread yet, so there is no panel to open the tabs in.
    if (target === undefined) return onNewThread(projectRef);
    const targetRef = scopeThreadRef(target.environmentId, target.id);
    useRightPanelStore.getState().openProjectWorkspaceTabs(targetRef, "pts-threads");
    onOpenThread(targetRef);
  };

  const openThread = (thread: EnvironmentThreadShell) => {
    beginOpen();
    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    if (
      activeThreadRef !== null &&
      active !== undefined &&
      active.id !== thread.id &&
      active.environmentId === thread.environmentId &&
      active.projectId === thread.projectId
    ) {
      showProjectThread({
        hostRef: activeThreadRef,
        projectId: thread.projectId,
        threadId: thread.id,
        view: "chat",
      });
      return;
    }
    onOpenThread(threadRef);
  };

  return (
    <li>
      <div
        className={cn(
          "group/pts-project relative flex h-8 items-center rounded-(--control-radius) hover:bg-sidebar-row-hover",
          active !== undefined && "bg-sidebar-row-hover",
        )}
      >
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={gt`Threads in ${{ project: group.displayName }}`}
          onClick={() => setProjectExpanded(expansionKey, !expanded)}
          className="flex h-8 w-6 shrink-0 cursor-pointer items-center justify-center rounded-(--control-radius) text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3 transition-transform", expanded && "rotate-90")}
          />
        </button>
        <button
          type="button"
          onClick={() => void openProject()}
          className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-(--control-radius) pr-8 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span
            className="min-w-0 truncate text-sm font-medium text-sidebar-foreground/90"
            dir={textDirection(group.displayName)}
          >
            {group.displayName}
          </span>
        </button>
        <span className="absolute inset-y-0 right-1 flex items-center opacity-0 group-hover/pts-project:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`New thread in ${{ project: group.displayName }}`}
                onClick={() => {
                  beginOpen();
                  onNewThread(projectRef);
                }}
              >
                <PlusIcon />
              </Button>
            }
            label={
              <T>
                New thread in <Var>{group.displayName}</Var>
              </T>
            }
          />
        </span>
      </div>
      {expanded ? (
        <ul className="m-0 list-none p-0">
          {threads.slice(0, RECENT_THREADS).map((thread) => {
            const tone = threadTone(thread);
            return (
              <li key={`${thread.environmentId}:${thread.id}`}>
                <button
                  type="button"
                  aria-current={thread === active ? "page" : undefined}
                  onClick={() => openThread(thread)}
                  className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-(--control-radius) pr-2 pl-8 text-left text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:text-sidebar-foreground"
                >
                  <span className={cn("size-1.5 shrink-0 rounded-full", THREAD_TONE_DOTS[tone])}>
                    <span className="sr-only">{m(THREAD_TONE_LABELS[tone])}</span>
                  </span>
                  <span className="min-w-0 truncate" dir={textDirection(thread.title)}>
                    {thread.title}
                  </span>
                </button>
              </li>
            );
          })}
          {threads.length === 0 ? (
            <li className="py-1 pl-8 text-2xs text-sidebar-muted-foreground">
              <T>No threads yet</T>
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}
