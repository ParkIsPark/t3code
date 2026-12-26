import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { SCRATCH_PROJECT_TITLE } from "@t3tools/client-runtime/state/scratch-project-title";
import { part, plural, T, useGT } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";

import { type ProjectGroupUpdate, useProjectGroupUpdate } from "../../hooks/useProjectGroupUpdate";
import type {
  SidebarProjectGroupMember,
  SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { refreshProjectFaviconUrl } from "../../state/assets";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { useComposerMenuState } from "../chat/useComposerMenuState";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import {
  canPickExternalProjectFavicon,
  ProjectFaviconPickerDialog,
} from "./ProjectFaviconPickerDialog";
import {
  defaultProjectIcon,
  hasDefaultProjectIcon,
  projectGroupTitleNeedsUpdate,
} from "./ProjectSettingsPanel.logic";
import { SettingResetButton, SettingsRow } from "./settingsLayout";

const ProjectIconPickerDialog = lazy(() =>
  import("./ProjectIconPickerDialog").then((module) => ({
    default: module.ProjectIconPickerDialog,
  })),
);

interface ProjectRowProps {
  readonly group: SidebarProjectSnapshot;
  readonly canEdit: boolean;
}

/** Renames every checkout in `group`. */
export function ProjectNameRow({ group, canEdit }: ProjectRowProps) {
  const gt = useGT();
  const { updateProjectGroup } = useProjectGroupUpdate();
  const projectNameEditedRef = useRef(false);
  const updateAllMembers = (
    input: ProjectGroupUpdate | ((member: SidebarProjectGroupMember) => ProjectGroupUpdate),
    failureTitle: string,
  ) => updateProjectGroup(group.memberProjects, input, failureTitle);
  const canResetScratchTitle =
    group.memberProjects.every((member) => member.isScratch) &&
    group.memberProjects.some((member) => member.title !== SCRATCH_PROJECT_TITLE);

  const renameGroup = async (input: HTMLInputElement, wasEdited: boolean) => {
    const title = input.value.trim();
    if (!title) {
      input.value = group.displayName;
      toastManager.add({ type: "warning", title: gt`Project title cannot be empty` });
      return;
    }
    if (!projectGroupTitleNeedsUpdate(group.memberProjects, title, wasEdited)) return;
    await updateAllMembers({ title }, gt`Failed to rename project`);
  };

  return (
    <SettingsRow
      title={gt`Name`}
      description={gt`The shared name for this project group in the sidebar and thread lists.`}
      resetAction={
        canResetScratchTitle ? (
          <SettingResetButton
            ariaLabel={gt`Reset project name to default`}
            disabled={!canEdit}
            onClick={() =>
              void updateAllMembers({ title: SCRATCH_PROJECT_TITLE }, gt`Failed to rename project`)
            }
          />
        ) : null
      }
      control={
        <Input
          key={`${group.projectKey}:${group.displayName}`}
          size="sm"
          className="w-full sm:w-64"
          aria-label={gt`Project name`}
          disabled={!canEdit}
          defaultValue={group.displayName}
          onChange={() => {
            projectNameEditedRef.current = true;
          }}
          onBlur={(event) => {
            const wasEdited = projectNameEditedRef.current;
            projectNameEditedRef.current = false;
            void renameGroup(event.currentTarget, wasEdited);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape" && projectNameEditedRef.current) {
              event.preventDefault();
              event.stopPropagation();
              projectNameEditedRef.current = false;
              event.currentTarget.value = group.displayName;
            }
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
      }
    />
  );
}

/** Sets the icon of every checkout in `group`, from the icon set or a file. */
export function ProjectIconRow({ group, canEdit }: ProjectRowProps) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const { updateProjectGroup } = useProjectGroupUpdate();
  const updateAllMembers = (
    input: ProjectGroupUpdate | ((member: SidebarProjectGroupMember) => ProjectGroupUpdate),
    failureTitle: string,
  ) => updateProjectGroup(group.memberProjects, input, failureTitle);
  const filePickerProject =
    group.memberProjects.find(
      (member) => environmentById.get(member.environmentId)?.serverConfig != null,
    ) ?? group.memberProjects[0]!;
  const faviconPath = group.faviconPath ?? null;
  const projectIcon = group.projectIcon ?? null;
  const pickProjectFavicon =
    typeof window !== "undefined" &&
    group.memberProjects.every(
      (member) =>
        member.environmentId === primaryEnvironmentId &&
        canPickExternalProjectFavicon(member.workspaceRoot, navigator.platform),
    )
      ? window.desktopBridge?.pickProjectFavicon
      : undefined;

  const [faviconPickerOpen, setFaviconPickerOpen] = useComposerMenuState(!canEdit);
  const [iconPickerOpen, setIconPickerOpen] = useComposerMenuState(!canEdit);
  const [isSavingFavicon, setIsSavingFavicon] = useState(false);
  const savingFaviconRef = useRef(false);
  const setProjectIcon = async (input: Parameters<typeof updateAllMembers>[0]) => {
    if (savingFaviconRef.current) return;
    savingFaviconRef.current = true;
    setIsSavingFavicon(true);
    await updateAllMembers(input, gt`Failed to update project icon`);
    for (const member of group.memberProjects) {
      const update = typeof input === "function" ? input(member) : input;
      if (update.faviconPath === undefined || update.projectIcon) continue;
      refreshProjectFaviconUrl({
        environmentId: member.environmentId,
        cwd: member.workspaceRoot,
        faviconPath: update.faviconPath,
      });
    }
    savingFaviconRef.current = false;
    setIsSavingFavicon(false);
  };

  return (
    <>
      <SettingsRow
        title={gt`Project icon`}
        description={
          projectIcon?.kind === "lucide"
            ? `${projectIcon.name} · ${projectIcon.color}`
            : projectIcon?.kind === "monogram"
              ? `${projectIcon.text} · ${projectIcon.color}`
              : projectIcon?.kind === "emoji"
                ? projectIcon.emoji
                : (faviconPath ?? gt`Automatic`)
        }
        resetAction={
          group.memberProjects.some((member) => !hasDefaultProjectIcon(member)) ? (
            <SettingResetButton
              ariaLabel={gt`Reset project icon to default`}
              disabled={isSavingFavicon || !canEdit}
              onClick={() => void setProjectIcon(defaultProjectIcon)}
            />
          ) : null
        }
        control={
          <div className="flex items-center gap-2">
            <ProjectFavicon project={group} className="size-6" />
            <Button
              size="sm"
              variant="outline"
              type="button"
              aria-label={gt`Choose a project icon`}
              disabled={isSavingFavicon || !canEdit}
              onClick={() => setIconPickerOpen(true)}
            >
              <T>Choose icon</T>
            </Button>
            <Button
              size="sm"
              variant="outline"
              type="button"
              aria-label={gt`Choose a project icon file`}
              disabled={isSavingFavicon || !canEdit}
              onClick={() => setFaviconPickerOpen(true)}
            >
              <T>Choose file</T>
            </Button>
          </div>
        }
      />

      <ProjectFaviconPickerDialog
        key={`${filePickerProject.environmentId}:${filePickerProject.workspaceRoot}:${faviconPickerOpen}`}
        cwd={filePickerProject.workspaceRoot}
        environmentId={filePickerProject.environmentId}
        onOpenChange={setFaviconPickerOpen}
        {...(pickProjectFavicon
          ? { onPickExternal: () => pickProjectFavicon(filePickerProject.workspaceRoot) }
          : {})}
        onSelect={(path) => void setProjectIcon({ faviconPath: path, projectIcon: null })}
        open={faviconPickerOpen && canEdit}
        projectName={group.displayName}
      />
      {iconPickerOpen && canEdit ? (
        <Suspense fallback={null}>
          <ProjectIconPickerDialog
            current={projectIcon}
            projectName={group.title}
            open
            onOpenChange={setIconPickerOpen}
            onSelect={(icon) => void setProjectIcon({ faviconPath: null, projectIcon: icon })}
          />
        </Suspense>
      ) : null}
    </>
  );
}

/** Pin and archive, which always cover the whole project. Nothing where it can't be changed. */
export function ProjectOrganizeRows({
  group,
  allMembers,
}: {
  readonly group: SidebarProjectSnapshot;
  readonly allMembers: ReadonlyArray<SidebarProjectGroupMember>;
}) {
  const gt = useGT();
  const { updateProjectGroup, canOrganizeProjectGroup } = useProjectGroupUpdate();
  const editableIds = useEnvironmentsWithScope(allMembers, AuthOrchestrationOperateScope);
  const canOrganize =
    allMembers.every((member) => editableIds.has(member.environmentId)) &&
    canOrganizeProjectGroup(allMembers);
  const [isOrganizing, setIsOrganizing] = useState(false);
  const organize = async (input: ProjectGroupUpdate, failureTitle: string) => {
    setIsOrganizing(true);
    await updateProjectGroup(allMembers, input, failureTitle);
    setIsOrganizing(false);
  };

  if (!canOrganize) return null;
  return (
    <>
      <SettingsRow
        title={gt`Pin`}
        description={gt`Pinned projects come first in project pickers.`}
        control={
          <Switch
            checked={group.pinned}
            disabled={isOrganizing}
            onCheckedChange={(checked) =>
              void organize(
                { pinned: Boolean(checked) },
                checked ? gt`Failed to pin project` : gt`Failed to unpin project`,
              )
            }
            aria-label={gt`Pin project`}
          />
        }
      />
      <SettingsRow
        title={gt`Archive`}
        description={
          group.archived
            ? gt`Hidden from project pickers. Threads and files are kept.`
            : gt`Hides the project from project pickers. Threads and files are kept.`
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={isOrganizing}
            onClick={() =>
              void organize(
                { archived: !group.archived },
                group.archived ? gt`Failed to unarchive project` : gt`Failed to archive project`,
              )
            }
          >
            {group.archived ? gt`Unarchive` : gt({ context: "verb, archives a project" })`Archive`}
          </Button>
        }
      />
    </>
  );
}

export function ProjectRemoveRow({
  group,
  hasOtherMembers,
  canEdit,
  onRemove,
}: ProjectRowProps & {
  /** `group` is one machine's part of a project that stays elsewhere. */
  readonly hasOtherMembers: boolean;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  return (
    <SettingsRow
      title={
        hasOtherMembers
          ? gt`Remove checkout`
          : group.memberProjects.length > 1
            ? gt`Remove this project everywhere`
            : gt`Remove project`
      }
      description={
        hasOtherMembers
          ? gt`Deletes the selected machine's checkout entries and their threads. Other machines and files on disk are not touched.`
          : group.memberProjects.length > 1
            ? gt`${plural(
                { count: group.memberProjects.length },
                {
                  other: part`Deletes all ${{ count: group.memberProjects.length }} checkout entries and their threads on every machine. Files on disk are not touched.`,
                },
              )}`
            : gt`Deletes the project entry and its threads. Files on disk are not touched.`
      }
      control={
        <Button size="sm" variant="destructive-outline" disabled={!canEdit} onClick={onRemove}>
          <Trash2Icon />
          {hasOtherMembers
            ? gt`Remove checkout`
            : group.memberProjects.length > 1
              ? gt`Remove all entries`
              : gt`Remove project`}
        </Button>
      }
    />
  );
}
