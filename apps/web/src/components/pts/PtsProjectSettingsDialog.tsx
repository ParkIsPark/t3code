import { useAtomValue } from "@effect/atom-react";
import { Tabs } from "@base-ui/react/tabs";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  PtsProjectMeta,
  PtsProjectOptions,
  PtsProjectOptionsPatch,
} from "@t3tools/contracts/pts";
import { pickModelSelection } from "@t3tools/shared/model";
import { formatPercent, formatTokens } from "@t3tools/shared/usageFormat";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import {
  BellIcon,
  FolderTreeIcon,
  GaugeIcon,
  type LucideIcon,
  NotebookTextIcon,
  PlusIcon,
  Settings2Icon,
  WrenchIcon,
} from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { textDirection } from "~/textDirection";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useRemoveProjectMembers } from "../../hooks/useRemoveProjectMembers";
import { readLocalApi } from "../../localApi";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import {
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
} from "../../providerInstances";
import { usePtsUiStore } from "../../ptsUiStore";
import type {
  SidebarProjectGroupMember,
  SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { waitForThreadShell } from "../../state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import {
  ptsProjectItemsAtom,
  ptsProjectMetaAtom,
  ptsProjectUsageAtom,
  ptsRecordDecision,
  ptsRestartCoordinator,
} from "../../state/pts";
import { useEnvironmentQuery, useEnvironmentQueryData } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { ProjectDefaultsSettings } from "../settings/ProjectDefaultsSettings";
import {
  ProjectIconRow,
  ProjectNameRow,
  ProjectOrganizeRows,
  ProjectRemoveRow,
} from "../settings/ProjectIdentityRows";
import { ProjectRepositoriesSettings } from "../settings/ProjectRepositoriesSettings";
import { scopeProjectSettingsGroup } from "../settings/ProjectSettingsPanel.logic";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "../settings/settingsLayout";
import { useSettingsProjectGroups } from "../settings/useSettingsProjectGroups";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { PtsPanelNote } from "./PtsPanelSection";
import { RecordDecision } from "./PtsProjectItems";
import { PtsProjectItemRow } from "./PtsProjectItemRow";
import { PtsSavedText } from "./PtsSavedText";
import { PtsChoiceSelect } from "./PtsSettingControls";
import { usePendingPatches } from "./usePendingPatches";
import { usePtsProjectMetaEdits, usePtsPromotion, usePtsResult } from "./usePtsActions";

const TABS = [
  { id: "general", label: msg("General"), icon: Settings2Icon },
  { id: "notifications", label: msg("Notifications"), icon: BellIcon },
  { id: "memory", label: msg("Memory"), icon: NotebookTextIcon },
  { id: "environment", label: msg("Environment"), icon: FolderTreeIcon },
  { id: "usage", label: msg("Usage"), icon: GaugeIcon },
  { id: "advanced", label: msg("Advanced"), icon: WrenchIcon },
] as const satisfies readonly { id: string; label: string; icon: LucideIcon }[];

const TOP_THREADS = 3;

const mergeOptions = (
  options: PtsProjectOptions,
  patch: PtsProjectOptionsPatch,
): PtsProjectOptions => ({
  ...options,
  ...patch,
  notifications: { ...options.notifications, ...patch.notifications },
});

interface ProjectTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

interface OptionsProps extends ProjectTarget {
  readonly options: PtsProjectOptions;
  readonly canEdit: boolean;
  readonly change: (patch: PtsProjectOptionsPatch) => void;
}

/** Everything about one project in one place; each change saves as it is made. */
export function PtsProjectSettingsDialog(
  props: ProjectTarget & {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly viewedThreadId: ThreadId | undefined;
    readonly onFollowCoordinator: (threadId: ThreadId) => void;
  },
) {
  const { environmentId, projectId, onOpenChange } = props;
  const m = useMessages();
  const popupRef = useRef<HTMLDivElement>(null);
  const group = useSettingsProjectGroups().find((candidate) =>
    candidate.memberProjects.some(
      (member) => member.environmentId === environmentId && member.id === projectId,
    ),
  );
  const member = group?.memberProjects.find(
    (candidate) => candidate.environmentId === environmentId && candidate.id === projectId,
  );
  const close = () => {
    // Closing unmounts a focused field without a blur, which would drop a name being typed.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && popupRef.current?.contains(focused)) focused.blur();
    onOpenChange(false);
  };
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open, details) => {
        if (open) return onOpenChange(true);
        // Escape in a confirmation, which opens outside this dialog's tree, closes only that.
        const { target } = details.event;
        if (
          details.reason === "escape-key" &&
          target !== document.body &&
          target instanceof Node &&
          !popupRef.current?.contains(target)
        ) {
          return details.cancel();
        }
        close();
      }}
    >
      <DialogPopup ref={popupRef} className="h-160 max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            <T>Project settings</T>
          </DialogTitle>
          <DialogDescription>
            <span dir={textDirection(member?.title ?? "")}>{member?.title}</span>
          </DialogDescription>
        </DialogHeader>
        {group === undefined || member === undefined ? (
          <PtsPanelNote>
            <T>This project is no longer available.</T>
          </PtsPanelNote>
        ) : (
          <Tabs.Root
            defaultValue="general"
            orientation="vertical"
            className="flex min-h-0 flex-1 flex-col border-t border-border/60 sm:flex-row"
          >
            <Tabs.List className="flex shrink-0 gap-0.5 overflow-x-auto border-border/60 p-2 max-sm:border-b sm:w-44 sm:flex-col sm:border-e">
              {TABS.map(({ id, label, icon: Icon }) => (
                <Tabs.Tab
                  key={id}
                  value={id}
                  className="flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-active:bg-accent data-active:text-foreground"
                >
                  <Icon aria-hidden className="size-4 shrink-0" />
                  {m(label)}
                </Tabs.Tab>
              ))}
            </Tabs.List>
            <ProjectSettingsTabs
              environmentId={environmentId}
              projectId={projectId}
              group={group}
              member={member}
              viewedThreadId={props.viewedThreadId}
              onFollowCoordinator={props.onFollowCoordinator}
              onClose={close}
            />
          </Tabs.Root>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function TabPanel(props: {
  readonly value: (typeof TABS)[number]["id"];
  readonly children: ReactNode;
}) {
  return (
    <Tabs.Panel
      value={props.value}
      className="min-h-0 min-w-0 flex-1 space-y-6 overflow-y-auto p-4 outline-none"
    >
      {props.children}
    </Tabs.Panel>
  );
}

function ProjectSettingsTabs(
  props: ProjectTarget & {
    readonly group: SidebarProjectSnapshot;
    readonly member: SidebarProjectGroupMember;
    readonly viewedThreadId: ThreadId | undefined;
    readonly onFollowCoordinator: (threadId: ThreadId) => void;
    readonly onClose: () => void;
  },
) {
  const { environmentId, projectId, member } = props;
  const metaQuery = useEnvironmentQuery(ptsProjectMetaAtom(environmentId, projectId));
  const meta = metaQuery.data;
  if (meta === null) {
    return metaQuery.error === null ? null : (
      <p role="alert" className="p-4 text-sm text-muted-foreground" dir="auto">
        {metaQuery.error}
      </p>
    );
  }
  return (
    <LoadedTabs
      {...props}
      key={member.physicalProjectKey}
      environmentId={environmentId}
      projectId={projectId}
      meta={meta}
    />
  );
}

function LoadedTabs(
  props: Parameters<typeof ProjectSettingsTabs>[0] & { readonly meta: PtsProjectMeta },
) {
  const { environmentId, projectId, group, member, meta, onClose } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const { canEdit, patch } = usePtsProjectMetaEdits(environmentId, projectId);
  const { value: options, patch: patchOptions } = usePendingPatches(
    meta.options,
    mergeOptions,
    (change: PtsProjectOptionsPatch) => patch({ options: change }),
  );
  const optionsProps: OptionsProps = {
    environmentId,
    projectId,
    options,
    canEdit,
    change: (next) => void patchOptions(next),
  };
  const openThread = (threadId: ThreadId) => {
    onClose();
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  };
  return (
    <>
      <TabPanel value="general">
        <GeneralTab
          {...optionsProps}
          group={group}
          member={member}
          onRemoved={onClose}
          instructions={
            <PtsSavedText
              saved={meta.instructions}
              label={gt`Instructions`}
              placeholder={gt`What every thread in this project should follow`}
              rows={5}
              maxLength={32_768}
              readOnly={!canEdit}
              onSave={(instructions) => patch({ instructions })}
            />
          }
        />
      </TabPanel>
      <TabPanel value="notifications">
        <NotificationsTab {...optionsProps} />
      </TabPanel>
      <TabPanel value="memory">
        <SettingsSection title={<T>Initial goal</T>} hideTitle>
          <SettingsRow
            title={<T>Initial goal</T>}
            description={<T>What this project set out to do. Every thread in it can read it.</T>}
          >
            <div className="pt-3 pb-2">
              <PtsSavedText
                saved={meta.initialGoal}
                label={gt`Initial goal`}
                placeholder={gt`What this project set out to do`}
                rows={3}
                maxLength={8_000}
                readOnly={!canEdit}
                onSave={(initialGoal) => patch({ initialGoal })}
              />
            </div>
          </SettingsRow>
        </SettingsSection>
        <Decisions
          environmentId={environmentId}
          projectId={projectId}
          onOpenSource={(threadId, seq) => {
            const ref = scopeThreadRef(environmentId, threadId);
            const ui = usePtsUiStore.getState();
            ui.setThreadSubView(scopedThreadKey(ref), "swarm");
            ui.revealSeq(scopedThreadKey(ref), threadId, seq);
            openThread(threadId);
          }}
        />
      </TabPanel>
      <TabPanel value="environment">
        <EnvironmentTab {...optionsProps} member={member} />
      </TabPanel>
      <TabPanel value="usage">
        <UsageTab
          environmentId={environmentId}
          projectId={projectId}
          onOpenThread={openThread}
          onOpenUsage={() => {
            onClose();
            void navigate({ to: "/usage" });
          }}
        />
      </TabPanel>
      <TabPanel value="advanced">
        <AdvancedTab
          environmentId={environmentId}
          projectId={projectId}
          meta={meta}
          canEdit={canEdit}
          onPausedChange={(paused) => patch({ pausedAt: paused ? new Date().toISOString() : null })}
          viewedThreadId={props.viewedThreadId}
          onFollowCoordinator={(threadId) => {
            onClose();
            props.onFollowCoordinator(threadId);
          }}
        />
      </TabPanel>
    </>
  );
}

function GeneralTab(
  props: OptionsProps & {
    readonly group: SidebarProjectSnapshot;
    readonly member: SidebarProjectGroupMember;
    readonly instructions: ReactNode;
    readonly onRemoved: () => void;
  },
) {
  const { environmentId, group, member, options, canEdit, change } = props;
  const gt = useGT();
  const editableIds = useEnvironmentsWithScope(group.memberProjects, AuthOrchestrationOperateScope);
  const canEditGroup = group.memberProjects.every((candidate) =>
    editableIds.has(candidate.environmentId),
  );
  const removeProjectMembers = useRemoveProjectMembers();
  const checkout = scopeProjectSettingsGroup(group, [member]);
  const remove = async () => {
    if (await removeProjectMembers([member], checkout, group.memberProjects)) props.onRemoved();
  };
  return (
    <>
      <SettingsSection title={<T>Project</T>} hideTitle>
        <ProjectNameRow group={group} canEdit={canEditGroup} />
        <ProjectIconRow group={group} canEdit={canEditGroup} />
        <SettingsRow
          title={<T>Instructions</T>}
          description={<T>Every thread in this project follows these.</T>}
        >
          <div className="pt-3 pb-2">{props.instructions}</div>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={<T>Agents</T>}>
        <CoordinatorModelRow {...props} />
        <SettingsScopeProvider
          search={{
            project: group.projectKey,
            machine: environmentId,
            checkout: member.physicalProjectKey,
          }}
          onChange={() => {}}
        >
          <ProjectDefaultsSettings category="model" />
        </SettingsScopeProvider>
        <SettingsRow
          title={<T>Resume after usage limits</T>}
          description={<T>Whether threads that hit a usage limit continue once it resets.</T>}
          control={
            <PtsChoiceSelect
              label={gt`Resume after usage limits`}
              value={
                options.autoResumeOnLimitReset === null
                  ? "inherit"
                  : options.autoResumeOnLimitReset
                    ? "on"
                    : "off"
              }
              choices={[
                { value: "inherit", label: gt({ context: "use the machine's setting" })`Inherit` },
                { value: "on", label: gt({ context: "setting is on" })`On` },
                { value: "off", label: gt({ context: "setting is off" })`Off` },
              ]}
              disabled={!canEdit}
              onChange={(next) =>
                change({ autoResumeOnLimitReset: next === "inherit" ? null : next === "on" })
              }
            />
          }
        />
        <SettingsRow
          title={<T>Messages from other projects</T>}
          description={<T>Lets agents in your other projects write to this one.</T>}
          control={
            <Switch
              aria-label={gt`Messages from other projects`}
              checked={options.allowCrossProjectChat}
              disabled={!canEdit}
              onCheckedChange={(allowCrossProjectChat) => change({ allowCrossProjectChat })}
            />
          }
        />
      </SettingsSection>
      <SettingsSection title={<T>Archive or remove</T>}>
        <ProjectOrganizeRows group={group} allMembers={group.memberProjects} />
        <ProjectRemoveRow
          group={checkout}
          hasOtherMembers={group.memberProjects.length > 1}
          canEdit={editableIds.has(environmentId)}
          onRemove={() => void remove()}
        />
      </SettingsSection>
    </>
  );
}

function CoordinatorModelRow(props: OptionsProps) {
  const { environmentId, projectId, options, canEdit, change } = props;
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const picked = options.coordinatorModel;
  const selection =
    picked ?? resolveProjectDefaultProviderModelSelection(providers, settings, projectId);
  return (
    <SettingsRow
      title={<T>Coordinator model</T>}
      description={<T>Used the next time this project's coordinator starts.</T>}
      resetAction={
        picked !== null && canEdit ? (
          <SettingResetButton
            ariaLabel={gt`Reset the coordinator model to the default`}
            onClick={() => change({ coordinatorModel: null })}
          />
        ) : null
      }
      control={
        selection === null ? (
          <span className="text-sm text-muted-foreground">
            <T>No providers available</T>
          </span>
        ) : (
          <ProviderModelPicker
            environmentId={environmentId}
            activeInstanceId={selection.instanceId}
            model={selection.model}
            lockedProvider={null}
            instanceEntries={providerInstanceEntriesFor(providers, settings, projectId)}
            modelOptionsByInstance={getCustomModelOptionsByInstance(
              settings,
              providers,
              selection.instanceId,
              selection.model,
            )}
            disabled={!canEdit}
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            triggerAriaLabel={gt`Coordinator model`}
            {...(picked === null ? { triggerLabel: gt`Inherit default` } : {})}
            onInstanceModelChange={(instanceId, model) =>
              change({ coordinatorModel: pickModelSelection(picked, instanceId, model) })
            }
          />
        )
      }
    />
  );
}

function NotificationsTab({ options, canEdit, change }: OptionsProps) {
  const gt = useGT();
  const everything = {
    value: "all",
    label: gt({ context: "notification level" })`Everything`,
  } as const;
  const off = { value: "off", label: gt({ context: "notification level" })`Off` } as const;
  const attentionNeeded = gt({ context: "notification level" })`Attention needed`;
  const levels = [everything, { value: "mentions", label: attentionNeeded } as const, off];
  return (
    <SettingsSection title={<T>Notifications</T>} hideTitle>
      <SettingsRow
        title={<T context="notifications about the whole project">Project</T>}
        description={
          <T>
            Limits the alerts from every thread in this project. "Attention needed" sends one only
            when a thread needs input or approval, fails, or hits a usage limit.
          </T>
        }
        control={
          <PtsChoiceSelect
            label={gt`Project notifications`}
            value={options.notifications.project}
            choices={levels}
            disabled={!canEdit}
            onChange={(project) => change({ notifications: { project } })}
          />
        }
      />
      <SettingsRow
        title={<T context="notifications from the project's lead agent">Coordinator</T>}
        description={<T>Alerts from the project's coordinator.</T>}
        control={
          <PtsChoiceSelect
            label={gt`Coordinator notifications`}
            value={options.notifications.coordinator}
            choices={levels}
            disabled={!canEdit}
            onChange={(coordinator) => change({ notifications: { coordinator } })}
          />
        }
      />
      <SettingsRow
        title={<T context="notifications from the project's threads">Threads</T>}
        description={<T>Alerts from the project's other threads.</T>}
        control={
          <PtsChoiceSelect
            label={gt`Thread notifications`}
            value={options.notifications.threads}
            choices={[{ value: "approval", label: attentionNeeded }, everything, off]}
            disabled={!canEdit}
            onChange={(threads) => change({ notifications: { threads } })}
          />
        }
      />
    </SettingsSection>
  );
}

function Decisions(
  props: ProjectTarget & {
    readonly onOpenSource: (threadId: ThreadId, seq: number) => void;
  },
) {
  const { environmentId, projectId } = props;
  const [recording, setRecording] = useState(false);
  const items = useEnvironmentQueryData(ptsProjectItemsAtom(environmentId, projectId));
  const canRecord = useAtomValue(ptsRecordDecision.permissionAtom(environmentId));
  const { canPromote, unpromote } = usePtsPromotion(environmentId);
  const decisions = (items ?? [])
    .filter((item) => item.kind === "decision" && item.removedAt === null)
    .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt));
  return (
    <SettingsSection
      title={<T>Decisions</T>}
      description={<T>Kept from this project's swarms, or written here.</T>}
      headerAction={
        canRecord && !recording ? (
          <Button variant="ghost-muted" size="xs" onClick={() => setRecording(true)}>
            <PlusIcon />
            <T>Record decision</T>
          </Button>
        ) : null
      }
    >
      {canRecord && recording ? (
        <RecordDecision
          environmentId={environmentId}
          projectId={projectId}
          onClose={() => setRecording(false)}
        />
      ) : null}
      {items === null ? null : decisions.length === 0 ? (
        <div className="pt-3 pb-1">
          <PtsPanelNote>
            <T>No decisions yet.</T>
          </PtsPanelNote>
        </div>
      ) : (
        <ul className="m-0 list-none p-0">
          {decisions.map((item) => (
            <PtsProjectItemRow
              key={item.id}
              item={item}
              onOpenSource={props.onOpenSource}
              onUnpromote={canPromote ? (threadId, seq) => void unpromote(threadId, seq) : null}
            />
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}

function EnvironmentTab(props: OptionsProps & { readonly member: SidebarProjectGroupMember }) {
  const { member, options, canEdit, change } = props;
  const gt = useGT();
  return (
    <>
      {member.isScratch ? (
        <SettingsSection title={<T>Working folder</T>}>
          <SettingsRow
            title={member.environmentLabel ?? gt`Environment`}
            description={<bdi dir="ltr">{member.workspaceRoot}</bdi>}
          />
        </SettingsSection>
      ) : (
        <ProjectRepositoriesSettings members={[member]} />
      )}
      <SettingsSection title={<T>Worktrees</T>}>
        <SettingsRow
          title={<T>Default worktree</T>}
          description={<T>Where this project's swarm agents edit files.</T>}
          control={
            <PtsChoiceSelect
              label={gt`Default worktree`}
              value={options.defaultWorktreeMode}
              choices={[
                { value: "inherit", label: gt({ context: "use the machine's setting" })`Inherit` },
                { value: "share", label: gt`Share the thread's worktree` },
                { value: "branch", label: gt`A worktree for each agent` },
              ]}
              disabled={!canEdit}
              onChange={(defaultWorktreeMode) => change({ defaultWorktreeMode })}
            />
          }
        />
      </SettingsSection>
    </>
  );
}

function UsageTab(
  props: ProjectTarget & {
    readonly onOpenThread: (threadId: ThreadId) => void;
    readonly onOpenUsage: () => void;
  },
) {
  const gt = useGT();
  const locale = useLocale();
  const { data: usage, error } = useEnvironmentQuery(
    ptsProjectUsageAtom(props.environmentId, props.projectId),
  );
  if (usage === null) {
    return error === null ? null : (
      <p role="alert" className="text-sm text-muted-foreground" dir="auto">
        {error}
      </p>
    );
  }
  const share = Math.min(100, Math.max(0, usage.weeklySharePercent));
  const topThreads = usage.topThreads.slice(0, TOP_THREADS);
  return (
    <>
      <SettingsSection title={<T>Last 7 days</T>}>
        <SettingsRow
          title={<T>Tokens used by this project</T>}
          description={gt`${{ share: formatPercent(share / 100, 1, locale) }} of the ${{ total: formatTokens(usage.totalWeeklyTokens, locale) }} used on this machine`}
          control={
            <span className="text-sm font-medium text-foreground tabular-nums">
              {formatTokens(usage.projectWeeklyTokens, locale)}
            </span>
          }
        >
          <div className="pt-3 pb-2">
            <div
              role="progressbar"
              aria-label={gt`Share of this machine's tokens`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(share)}
              className="h-1 overflow-hidden rounded-full bg-muted"
            >
              <div className="h-full rounded-full bg-primary" style={{ width: `${share}%` }} />
            </div>
          </div>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection
        title={<T>Busiest threads</T>}
        headerAction={
          <Button variant="ghost-muted" size="xs" onClick={props.onOpenUsage}>
            <T>Open all usage</T>
          </Button>
        }
      >
        {topThreads.length === 0 ? (
          <div className="pt-3 pb-1">
            <PtsPanelNote>
              <T>No thread used tokens in the last 7 days.</T>
            </PtsPanelNote>
          </div>
        ) : (
          <ul className="m-0 list-none p-0">
            {topThreads.map((thread) => (
              <li key={thread.threadId} className="border-b border-border/50 last:border-b-0">
                <button
                  type="button"
                  onClick={() => props.onOpenThread(thread.threadId)}
                  className="flex h-10 w-full cursor-pointer items-center gap-3 px-3 text-left text-sm hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden sm:px-4"
                >
                  <span
                    className="min-w-0 flex-1 truncate text-foreground"
                    dir={textDirection(thread.title)}
                  >
                    {thread.title}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {formatTokens(thread.tokens, locale)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>
    </>
  );
}

function AdvancedTab(
  props: ProjectTarget & {
    readonly meta: PtsProjectMeta;
    readonly canEdit: boolean;
    readonly onPausedChange: (paused: boolean) => Promise<boolean>;
    readonly viewedThreadId: ThreadId | undefined;
    readonly onFollowCoordinator: (threadId: ThreadId) => void;
  },
) {
  const { environmentId, projectId, meta } = props;
  const gt = useGT();
  const report = usePtsResult();
  const canRestart = useAtomValue(ptsRestartCoordinator.permissionAtom(environmentId));
  const restartCoordinator = useAtomCommand(ptsRestartCoordinator, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const paused = meta.pausedAt !== null;

  const togglePaused = async () => {
    setBusy(true);
    await props.onPausedChange(!paused);
    setBusy(false);
  };

  const restart = async () => {
    const previous = meta.coordinatorThreadId;
    const confirmed = await readLocalApi()?.dialogs.confirm(
      gt`Restart this project's coordinator? A new coordinator thread takes over. The current one stays in the project with its history.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    setBusy(true);
    const result = await restartCoordinator({ environmentId, input: { projectId } });
    setBusy(false);
    if (!report(gt`Could not restart the coordinator`, result) || result._tag !== "Success") return;
    toastManager.add(stackedThreadToast({ type: "success", title: gt`Coordinator restarted` }));
    const { coordinatorThreadId } = result.value;
    if (previous === null || props.viewedThreadId !== previous) return;
    // The thread page has nothing to show until this client hears of the new thread.
    if (await waitForThreadShell(scopeThreadRef(environmentId, coordinatorThreadId))) {
      props.onFollowCoordinator(coordinatorThreadId);
    }
  };

  return (
    <SettingsSection title={<T>Advanced</T>} hideTitle>
      <SettingsRow
        title={paused ? <T>Resume project</T> : <T>Pause project</T>}
        description={
          <T>
            While paused, scheduled tasks, pull request watches, automatic resumes, and messages
            from other projects are on hold. You can still chat in its threads.
          </T>
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !props.canEdit}
            onClick={() => void togglePaused()}
          >
            {paused ? (
              <T context="button: resume a paused project">Resume</T>
            ) : (
              <T context="button: pause a project">Pause</T>
            )}
          </Button>
        }
      />
      <SettingsRow
        title={<T>Restart coordinator</T>}
        description={
          <T>
            Starts a new coordinator thread with this project's instructions and memory. Use it when
            the current one has lost its way.
          </T>
        }
        control={
          <Button
            size="sm"
            variant="destructive-outline"
            disabled={busy || !canRestart}
            onClick={() => void restart()}
          >
            <T context="button: restart the project's coordinator">Restart</T>
          </Button>
        }
      />
    </SettingsSection>
  );
}
