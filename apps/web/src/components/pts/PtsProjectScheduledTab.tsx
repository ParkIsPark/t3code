import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { Settings2Icon } from "lucide-react";
import { useState } from "react";

import { textDirection } from "~/textDirection";

import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { PtsPanelNote, PtsPanelSection } from "./PtsPanelSection";
import { usePtsResult } from "./usePtsActions";

export function PtsProjectScheduledTab(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const { environmentId, projectId } = props;
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const report = usePtsResult();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
    m,
  );
  const canOperate = useAtomValue(
    serverEnvironment.setScheduledTaskEnabled.permissionAtom(environmentId),
  );
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    reportFailure: false,
  });
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const tasks = query.data?.tasks.filter((task) => task.projectId === projectId);

  const toggle = async (task: ScheduledTask, enabled: boolean) => {
    setBusyTaskId(task.id);
    const result = await setEnabled({ environmentId, input: { id: task.id, enabled } });
    setBusyTaskId(null);
    report(gt`Could not update the scheduled task`, result);
  };

  return (
    <div className="h-full min-h-0 overflow-y-auto">
      <PtsPanelSection
        title={<T>Scheduled tasks</T>}
        actions={
          <Button
            variant="ghost-muted"
            size="xs"
            onClick={() =>
              void navigate({ to: "/settings/scheduled-tasks", search: { environmentId } })
            }
          >
            <Settings2Icon />
            <T>Manage</T>
          </Button>
        }
      >
        {query.error !== null ? <PtsPanelNote>{query.error}</PtsPanelNote> : null}
        {tasks === undefined ? null : tasks.length === 0 ? (
          <PtsPanelNote>
            <T>This project has no scheduled tasks.</T>
          </PtsPanelNote>
        ) : (
          <ul className="m-0 list-none border-t border-border/60 p-0">
            {tasks.map((task) => (
              <li
                key={task.id}
                className="flex items-center gap-3 border-b border-border/60 px-3 py-2 last:border-b-0"
              >
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate text-xs font-medium text-foreground"
                    dir={textDirection(task.title)}
                  >
                    {task.title}
                  </p>
                  <p className="truncate text-2xs text-muted-foreground tabular-nums">
                    {scheduleLabel(
                      task.schedule,
                      timestampFormat,
                      query.data?.timeZone,
                      task.nextRunAt,
                      m,
                    )}
                    {task.enabled && task.nextRunAt !== null ? (
                      <>
                        {" · "}
                        <T>
                          next <ScheduledRelativeLabel value={task.nextRunAt} />
                        </T>
                      </>
                    ) : null}
                  </p>
                </div>
                <Switch
                  checked={task.enabled}
                  disabled={!canOperate || busyTaskId !== null}
                  aria-label={
                    task.enabled
                      ? gt`Pause ${{ title: task.title }}`
                      : gt`Resume ${{ title: task.title }}`
                  }
                  onCheckedChange={(enabled) => void toggle(task, enabled)}
                />
              </li>
            ))}
          </ul>
        )}
      </PtsPanelSection>
    </div>
  );
}
