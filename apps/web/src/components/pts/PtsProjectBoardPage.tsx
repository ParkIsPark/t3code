import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PtsCrossProjectMessage, PtsPinnedArtifact } from "@t3tools/contracts/pts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ChevronLeftIcon, CornerUpLeftIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { isElectron } from "~/env";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

import { usePtsUiStore } from "../../ptsUiStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { useProjects } from "../../state/entities";
import { useEnvironmentConnected } from "../../state/environments";
import {
  ptsCrossProjectMessagesAtom,
  ptsProjectItemsAtom,
  ptsProjectMetaAtom,
  ptsProjectSwarmsAtom,
} from "../../state/pts";
import { useEnvironmentQueryData } from "../../state/query";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatMarkdown from "../ChatMarkdown";
import { RelativeTime } from "../RelativeTime";
import { useNavigateToMainApp } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { holdFocus } from "./holdFocus";
import { CrossProjectSenderIcon } from "./PtsCrossProjectMessageRow";
import { PtsLockStatusChip } from "./PtsLockStatusChip";
import { PtsPanelNote, PtsPanelSection } from "./PtsPanelSection";
import { activeSwarmCount } from "./ptsPresentation";
import { SwarmSummaryLine } from "./PtsProjectBoardTab";
import { TaskProgress } from "./PtsProjectCustomViewTab";
import { PtsProjectItems } from "./PtsProjectItems";
import { PtsProjectSettingsButton } from "./PtsProjectSettingsButton";
import { PtsSwarmPanel } from "./PtsSwarmPanel";
import { PtsTranslatorBar } from "./PtsTranslatorBar";
import { usePtsProjectMetaEdits } from "./usePtsActions";

export function PtsProjectBoardPage() {
  const { projectId, environmentId, returnThreadId } = useSearch({ from: "/_chat/project-board" });
  const gt = useGT();
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const projects = useProjects();
  const project = projects.find(
    (candidate) =>
      candidate.id === projectId &&
      (environmentId === undefined || candidate.environmentId === environmentId),
  );
  const returnRef =
    project === undefined || returnThreadId === undefined
      ? null
      : scopeThreadRef(project.environmentId, returnThreadId);
  const goBack = () =>
    void (returnRef === null
      ? navigateToMainApp()
      : navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(returnRef) }));
  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden md:h-dvh">
      <div className="flex h-full min-h-0 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border/60">
          <div className="flex min-w-0 flex-1 items-center gap-2 [-webkit-app-region:no-drag]">
            <Button variant="ghost-muted" size="xs" onClick={goBack}>
              <ChevronLeftIcon />
              <T context="back to the project's coordinator thread">Coordinator</T>
            </Button>
            <h1 className="min-w-0 truncate text-sm font-medium text-foreground" dir="auto">
              {project === undefined
                ? gt`Project swarm board`
                : gt`${{ project: project.title }} swarm board`}
            </h1>
            {project === undefined ? null : (
              <>
                <BoardTelemetry project={project} />
                <PtsLockStatusChip environmentId={project.environmentId} />
                <PtsProjectSettingsButton
                  key={scopedProjectKey(scopeProjectRef(project.environmentId, project.id))}
                  environmentId={project.environmentId}
                  projectId={project.id}
                  viewedThreadId={returnThreadId}
                  onFollowCoordinator={(threadId) =>
                    void navigate({
                      to: "/project-board",
                      search: {
                        projectId: project.id,
                        environmentId: project.environmentId,
                        returnThreadId: threadId,
                      },
                      replace: true,
                    })
                  }
                />
              </>
            )}
          </div>
        </WorkspacePageHeader>
        {project === undefined ? (
          <ProjectChoice projects={projects} />
        ) : (
          <ProjectBoard
            key={scopedProjectKey(scopeProjectRef(project.environmentId, project.id))}
            project={project}
          />
        )}
      </div>
    </SidebarInset>
  );
}

function BoardTelemetry({ project }: { readonly project: EnvironmentProject }) {
  const gt = useGT();
  const swarms = useEnvironmentQueryData(ptsProjectSwarmsAtom(project.environmentId, project.id));
  const items = useEnvironmentQueryData(ptsProjectItemsAtom(project.environmentId, project.id));
  if (swarms === null || items === null) return null;
  const decisions = items.filter((item) => item.kind === "decision").length;
  return (
    <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
      {gt`Active ${{ active: activeSwarmCount(swarms) }} · Decisions ${{ decisions }}`}
    </span>
  );
}

function ProjectChoice({ projects }: { readonly projects: readonly EnvironmentProject[] }) {
  const navigate = useNavigate();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
      <div className="mx-auto max-w-md py-10">
        <PtsPanelNote>
          <T>Choose a project to see its board.</T>
        </PtsPanelNote>
        <ul className="m-0 list-none border-t border-border/60 p-0">
          {projects.map((project) => (
            <li key={scopedProjectKey(scopeProjectRef(project.environmentId, project.id))}>
              <button
                type="button"
                onClick={() =>
                  void navigate({
                    to: "/project-board",
                    search: { projectId: project.id, environmentId: project.environmentId },
                    replace: true,
                  })
                }
                className="flex h-9 w-full cursor-pointer items-center border-b border-border/60 px-3 text-left text-sm hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span className="truncate" dir={textDirection(project.title)}>
                  {project.title}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function ProjectBoard({ project }: { readonly project: EnvironmentProject }) {
  const { environmentId, id: projectId } = project;
  const navigate = useNavigate();
  const [inspectedId, setInspectedId] = useState<ThreadId | null>(null);
  const [drawerOverlaysMain, setDrawerOverlaysMain] = useState(false);
  const revealSeq = usePtsUiStore((state) => state.revealSeq);
  const inspectedRef = inspectedId === null ? null : scopeThreadRef(environmentId, inspectedId);
  return (
    <>
      <PtsTranslatorBar environmentId={environmentId} threadId={inspectedId} />
      <div className="@container relative flex min-h-0 flex-1">
        <main
          inert={inspectedRef !== null && drawerOverlaysMain}
          className="@container min-w-0 flex-1 overflow-y-auto"
        >
          <SwarmStrip
            project={project}
            inspectedId={inspectedId}
            onInspect={(threadId) => setInspectedId(threadId === inspectedId ? null : threadId)}
          />
          <div className="grid grid-cols-1 @4xl:grid-cols-[minmax(0,1fr)_18rem]">
            <div className="min-w-0">
              <PtsPanelSection title={<T>Project board</T>}>
                <PtsProjectItems
                  environmentId={environmentId}
                  projectId={projectId}
                  onOpenSource={(threadId, seq) => {
                    setInspectedId(threadId);
                    revealSeq(
                      scopedThreadKey(scopeThreadRef(environmentId, threadId)),
                      threadId,
                      seq,
                    );
                  }}
                />
              </PtsPanelSection>
            </div>
            <aside className="min-w-0 border-t border-border/60 @4xl:border-t-0 @4xl:border-l">
              <ProjectSummary project={project} />
            </aside>
          </div>
        </main>
        {inspectedRef === null ? null : (
          <InspectionDrawer
            key={inspectedRef.threadId}
            onClose={() => setInspectedId(null)}
            onOverlayChange={setDrawerOverlaysMain}
            project={project}
            threadId={inspectedRef.threadId}
            onOpenWorker={(childThreadId) => {
              // A worker opens beside its own thread, which this page does not show.
              useRightPanelStore.getState().openThread(inspectedRef, childThreadId);
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(inspectedRef),
              });
            }}
          />
        )}
      </div>
    </>
  );
}

function SwarmStrip(props: {
  readonly project: EnvironmentProject;
  readonly inspectedId: ThreadId | null;
  readonly onInspect: (threadId: ThreadId) => void;
}) {
  const { project } = props;
  const swarms = useEnvironmentQueryData(ptsProjectSwarmsAtom(project.environmentId, project.id));
  if (swarms === null) return null;
  const ordered = swarms.toSorted(
    (left, right) =>
      Number(right.hasActiveSwarm) - Number(left.hasActiveSwarm) ||
      right.updatedAt.localeCompare(left.updatedAt),
  );
  return (
    <PtsPanelSection title={<T>Active and recent swarms</T>}>
      {ordered.length === 0 ? (
        <PtsPanelNote>
          <T>No thread in this project has run a swarm yet.</T>
        </PtsPanelNote>
      ) : (
        <ul className="m-0 flex list-none gap-2 overflow-x-auto px-3 pb-1">
          {ordered.map((swarm) => (
            <li key={swarm.threadId} className="w-64 shrink-0">
              <button
                type="button"
                aria-pressed={swarm.threadId === props.inspectedId}
                onClick={() => props.onInspect(swarm.threadId)}
                className="flex w-full cursor-pointer flex-col gap-1 rounded-md border border-border px-3 py-2 text-left hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-accent"
              >
                <span className="flex w-full items-center gap-2">
                  <SwarmSummaryLine swarm={swarm} />
                </span>
                <span className="flex w-full items-center gap-2 text-2xs text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate" dir="auto">
                    {swarm.latestPost?.body}
                  </span>
                  <RelativeTime timestamp={swarm.updatedAt} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </PtsPanelSection>
  );
}

function InspectionDrawer(props: {
  readonly project: EnvironmentProject;
  readonly threadId: ThreadId;
  readonly onClose: () => void;
  /** Told whether the drawer covers the board or sits beside it. */
  readonly onOverlayChange: (overlays: boolean) => void;
  readonly onOpenWorker: (childThreadId: ThreadId) => void;
}) {
  const { project, threadId, onOverlayChange } = props;
  const gt = useGT();
  const swarms = useEnvironmentQueryData(ptsProjectSwarmsAtom(project.environmentId, project.id));
  const title = swarms?.find((swarm) => swarm.threadId === threadId)?.title ?? gt`Swarm`;
  const drawerRef = useRef<HTMLElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus, and reads which side of its container breakpoint the drawer is on
  useLayoutEffect(() => {
    const drawer = drawerRef.current;
    if (!drawer?.parentElement) return;
    const returnFocus = holdFocus(drawer);
    const stopObserving = observeResize(drawer.parentElement, () =>
      onOverlayChange(getComputedStyle(drawer).position === "absolute"),
    );
    return () => {
      stopObserving();
      returnFocus?.();
    };
  }, [onOverlayChange]);
  return (
    <aside
      ref={drawerRef}
      tabIndex={-1}
      aria-label={title}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        props.onClose();
      }}
      className={cn(
        "absolute inset-y-0 right-0 z-10 flex w-full max-w-104 flex-col border-l border-border bg-background outline-none",
        "@3xl:static @3xl:w-104 @3xl:shrink-0",
      )}
    >
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border/60 pr-1.5 pl-3">
        <h2
          className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
          dir={textDirection(title)}
        >
          {title}
        </h2>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={gt`Close swarm`}
          onClick={props.onClose}
        >
          <XIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <PtsSwarmPanel
          threadRef={scopeThreadRef(project.environmentId, threadId)}
          projectId={project.id}
          showTranslator={false}
          onOpenWorker={props.onOpenWorker}
        />
      </div>
    </aside>
  );
}

function ProjectSummary({ project }: { readonly project: EnvironmentProject }) {
  const { environmentId, id: projectId } = project;
  const [openArtifactId, setOpenArtifactId] = useState<string | null>(null);
  const meta = useEnvironmentQueryData(ptsProjectMetaAtom(environmentId, projectId));
  return (
    <>
      <PtsPanelSection title={<T>Initial goal</T>}>
        {meta === null ? null : meta.initialGoal.trim() === "" ? (
          <PtsPanelNote>
            <T>Set a goal in the project's Context tab.</T>
          </PtsPanelNote>
        ) : (
          <p
            className="px-3 pb-2 text-xs wrap-anywhere whitespace-pre-wrap text-foreground"
            dir="auto"
          >
            {meta.initialGoal}
          </p>
        )}
      </PtsPanelSection>
      <PtsPanelSection title={<T>Pinned artifacts</T>}>
        {meta === null ? null : meta.pinnedArtifacts.length === 0 ? (
          <PtsPanelNote>
            <T>No pinned artifacts.</T>
          </PtsPanelNote>
        ) : (
          <ul className="m-0 list-none p-0">
            {meta.pinnedArtifacts.map((artifact) => (
              <li key={artifact.id}>
                <button
                  type="button"
                  aria-expanded={artifact.id === openArtifactId}
                  onClick={() =>
                    setOpenArtifactId(artifact.id === openArtifactId ? null : artifact.id)
                  }
                  className="flex h-8 w-full cursor-pointer items-center gap-2 px-3 text-left hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span className="min-w-0 flex-1 truncate text-xs text-foreground" dir="auto">
                    {artifact.title}
                  </span>
                  <TaskProgress content={artifact.content} />
                </button>
                {artifact.id === openArtifactId ? (
                  <PinnedArtifactBody project={project} artifact={artifact} />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </PtsPanelSection>
      <PtsPanelSection title={<T>Recent cross-project chat</T>}>
        <CrossProjectChat project={project} />
      </PtsPanelSection>
    </>
  );
}

function CrossProjectChat({ project }: { readonly project: EnvironmentProject }) {
  const messages = useEnvironmentQueryData(
    ptsCrossProjectMessagesAtom(project.environmentId, project.id),
  );
  if (messages === null) return null;
  if (messages.length === 0) {
    return (
      <PtsPanelNote>
        <T>No cross-project messages yet.</T>
      </PtsPanelNote>
    );
  }
  return (
    <ul className="m-0 list-none p-0">
      {messages.map((message) => (
        <CrossProjectChatRow key={message.id} project={project} message={message} />
      ))}
    </ul>
  );
}

function CrossProjectChatRow(props: {
  readonly project: EnvironmentProject;
  readonly message: PtsCrossProjectMessage;
}) {
  const { project, message } = props;
  const { environmentId } = project;
  const gt = useGT();
  const navigate = useNavigate();
  const peerConnected = useEnvironmentConnected(message.sourceEnvironmentId);
  // A linked machine's thread opens only while this client is connected to that machine itself.
  const canOpenSource = message.sourceEnvironmentId === null || peerConnected;
  const source =
    message.sourceProjectTitle.trim() || message.sourceThreadTitle.trim() || gt`Another project`;
  const openThread = (threadRef: ScopedThreadRef) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
  return (
    <li className="group/chat flex items-start hover:bg-accent/50">
      <button
        type="button"
        onClick={() => openThread(scopeThreadRef(environmentId, message.targetThreadId))}
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 py-1.5 pl-3 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex h-4 shrink-0 items-center">
          <CrossProjectSenderIcon
            environmentId={environmentId}
            instanceId={message.senderProviderInstanceId}
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-xs text-foreground">
              <bdi>{source}</bdi> → <bdi>{project.title}</bdi>
            </span>
            <span className="shrink-0 text-2xs text-muted-foreground">
              <RelativeTime timestamp={message.createdAt} />
            </span>
          </span>
          <span className="block truncate text-2xs text-muted-foreground" dir="auto">
            {message.bodyPreview}
          </span>
        </span>
      </button>
      {canOpenSource ? (
        <span className="flex shrink-0 py-1 pr-2 pl-1 opacity-0 group-hover/chat:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-micro"
                aria-label={gt`Open the thread it came from`}
                onClick={() =>
                  openThread(
                    scopeThreadRef(
                      message.sourceEnvironmentId ?? environmentId,
                      message.sourceThreadId,
                    ),
                  )
                }
              >
                <CornerUpLeftIcon />
              </Button>
            }
            label={<T>Open the thread it came from</T>}
          />
        </span>
      ) : null}
    </li>
  );
}

function PinnedArtifactBody(props: {
  readonly project: EnvironmentProject;
  readonly artifact: PtsPinnedArtifact;
}) {
  const { project, artifact } = props;
  const { canEdit, toggleArtifactTask } = usePtsProjectMetaEdits(project.environmentId, project.id);
  return (
    <div className="px-3 pb-3">
      <ChatMarkdown
        text={artifact.content}
        cwd={undefined}
        environmentId={project.environmentId}
        {...(canEdit
          ? { onTaskListChange: (change) => void toggleArtifactTask(artifact, change) }
          : {})}
      />
    </div>
  );
}
