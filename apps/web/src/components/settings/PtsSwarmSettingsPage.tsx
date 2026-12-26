import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PtsSettingsPatch, PtsSwarmSettings } from "@t3tools/contracts/pts";
import { T, useGT, useMessages } from "gt-react";

import { ptsPatchSettings, ptsSettingsAtom } from "../../state/pts";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { PtsChoiceChecks, PtsChoiceSelect } from "../pts/PtsSettingControls";
import { SCALE_LABELS } from "../pts/ptsPresentation";
import { TranslatorModelPicker } from "../pts/PtsTranslatorBar";
import { usePendingPatches } from "../pts/usePendingPatches";
import { usePtsResult } from "../pts/usePtsActions";
import { Switch } from "../ui/switch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";

const WORKING_LIMITS = [2, 3, 4, 5, 6, 7, 8] as const;
const RETIRE_MINUTES = [5, 10, 30] as const;
const PING_PONG_LIMITS = [2, 3, 5] as const;

const mergeSettings = (settings: PtsSwarmSettings, patch: PtsSettingsPatch): PtsSwarmSettings => ({
  ...settings,
  ...patch,
  resources: { ...settings.resources, ...patch.resources },
  translate: { ...settings.translate, ...patch.translate },
});

/** Settings → Swarm: how swarms on this machine are sized, translated, reviewed, and kept. */
export function PtsSwarmSettingsPage() {
  const { environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      {environment === null ? null : (
        <SavedSwarmSettings
          key={environment.environmentId}
          environmentId={environment.environmentId}
        />
      )}
    </SettingsPageContainer>
  );
}

function SavedSwarmSettings({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { data, error } = useEnvironmentQuery(ptsSettingsAtom(environmentId));
  if (data !== null) return <SwarmSettings environmentId={environmentId} saved={data} />;
  return error === null ? null : (
    <p role="alert" className="px-3 text-sm text-muted-foreground sm:px-4" dir="auto">
      {error}
    </p>
  );
}

function SwarmSettings(props: {
  readonly environmentId: EnvironmentId;
  readonly saved: PtsSwarmSettings;
}) {
  const { environmentId } = props;
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const report = usePtsResult();
  const canEdit = useAtomValue(ptsPatchSettings.permissionAtom(environmentId));
  const patchSettings = useAtomCommand(ptsPatchSettings, { reportFailure: false });
  const { value: settings, patch } = usePendingPatches(
    props.saved,
    mergeSettings,
    async (change: PtsSettingsPatch) =>
      report(
        gt`Could not save the swarm settings`,
        await patchSettings({ environmentId, input: change }),
      ),
  );
  const managed = canEdit
    ? undefined
    : gt`This connection lacks permission to change settings on the selected environment.`;
  const change = (next: PtsSettingsPatch) => void patch(next);

  const scale = setting("swarm-default-scale");
  const working = setting("swarm-max-working");
  const retire = setting("swarm-retire-after");
  const pingPong = setting("swarm-ping-pong-limit");
  const review = setting("swarm-review");
  const worktree = setting("swarm-worktree");
  const language = setting("swarm-language");
  const translateWhen = setting("swarm-translate-when");
  const translateModel = setting("swarm-translate-model");
  const translateTargets = setting("swarm-translate-targets");
  const keepKorean = setting("swarm-keep-korean");
  const promotable = setting("swarm-promotable");
  const retention = setting("swarm-board-retention");
  return (
    <>
      <SettingsSection title={<T>Work</T>}>
        <SettingsRow
          {...scale}
          managed={managed}
          description={gt`The scale a thread starts with until you pick another below the composer.`}
          control={
            <PtsChoiceSelect
              label={scale.title}
              value={settings.defaultScale}
              choices={(["auto", "single", "swarm"] as const).map((value) => ({
                value,
                label: m(SCALE_LABELS[value]),
              }))}
              onChange={(defaultScale) => change({ defaultScale })}
            />
          }
        />
        <SettingsRow
          {...working}
          managed={managed}
          description={gt`The most agents a swarm keeps working at once.`}
          control={
            <PtsChoiceSelect
              label={working.title}
              value={settings.maxWorking}
              choices={WORKING_LIMITS.map((value) => ({ value, label: String(value) }))}
              onChange={(maxWorking) => change({ maxWorking })}
            />
          }
        />
        <SettingsRow
          {...retire}
          managed={managed}
          description={gt`How long an agent may go without a sign of work before it leaves the swarm.`}
          control={
            <PtsChoiceSelect
              label={retire.title}
              value={settings.retireAfterMinutes}
              choices={RETIRE_MINUTES.map((value) => ({
                value,
                label: gt`${{ minutes: value }} minutes`,
              }))}
              onChange={(retireAfterMinutes) => change({ retireAfterMinutes })}
            />
          }
        />
        <SettingsRow
          {...pingPong}
          managed={managed}
          description={gt`How many rounds two agents may trade messages before the coordinator steps in.`}
          control={
            <PtsChoiceSelect
              label={pingPong.title}
              value={settings.pingPongLimit}
              choices={PING_PONG_LIMITS.map((value) => ({
                value,
                label: gt`${{ rounds: value }} rounds`,
              }))}
              onChange={(pingPongLimit) => change({ pingPongLimit })}
            />
          }
        />
        <SettingsRow
          {...review}
          managed={managed}
          description={gt`Who checks a swarm's work before it is done.`}
          control={
            <PtsChoiceSelect
              label={review.title}
              value={settings.review}
              choices={[
                { value: "cross", label: gt`Two providers` },
                { value: "single", label: gt`One reviewer` },
                { value: "skip-small", label: gt`Skip small work` },
              ]}
              onChange={(next) => change({ review: next })}
            />
          }
        />
        <SettingsRow
          {...worktree}
          managed={managed}
          description={gt`Where a swarm's agents edit files.`}
          control={
            <PtsChoiceSelect
              label={worktree.title}
              value={settings.worktree}
              choices={[
                { value: "share", label: gt`Share the thread's worktree` },
                { value: "branch", label: gt`A worktree for each agent` },
              ]}
              onChange={(next) => change({ worktree: next })}
            />
          }
        />
      </SettingsSection>
      <SettingsSection title={<T>Language and translation</T>}>
        <SettingsRow
          {...language}
          managed={managed}
          description={gt`The language agents use on the swarm board.`}
          control={
            <PtsChoiceSelect
              label={language.title}
              value={settings.language}
              choices={[
                { value: "en", label: gt`English` },
                { value: "user", label: gt`Your language` },
              ]}
              onChange={(next) => change({ language: next })}
            />
          }
        />
        <SettingsRow
          {...translateWhen}
          managed={managed}
          description={gt`When swarm activity is translated into Korean.`}
          control={
            <PtsChoiceSelect
              label={translateWhen.title}
              value={settings.translate.when}
              choices={[
                { value: "demand", label: gt`When asked` },
                { value: "auto", label: gt({ context: "translate swarm posts" })`Automatically` },
                { value: "off", label: gt({ context: "translate swarm posts" })`Never` },
              ]}
              onChange={(when) => change({ translate: { when } })}
            />
          }
        />
        <SettingsRow
          {...translateModel}
          managed={managed}
          description={gt`A model that runs on this machine translates without using your subscriptions.`}
          control={
            <TranslatorModelPicker
              environmentId={environmentId}
              model={settings.translate.model}
              variant="outline"
            />
          }
        />
        <SettingsRow
          {...translateTargets}
          managed={managed}
          control={
            <PtsChoiceChecks
              label={translateTargets.title}
              values={settings.translate.targets}
              choices={[
                { value: "board", label: gt`Board posts` },
                { value: "activity", label: gt({ context: "translate swarm posts" })`Activity` },
              ]}
              onChange={(targets) => change({ translate: { targets } })}
            />
          }
        />
        <SettingsRow
          {...keepKorean}
          managed={managed}
          description={gt`Leaves posts and artifacts already written in Korean as they are.`}
          control={
            <Switch
              aria-label={keepKorean.title}
              checked={settings.translate.keepKoreanArtifacts}
              onCheckedChange={(keepKoreanArtifacts) =>
                change({ translate: { keepKoreanArtifacts } })
              }
            />
          }
        />
      </SettingsSection>
      <SettingsSection title={<T>Boards</T>}>
        <SettingsRow
          {...promotable}
          managed={managed}
          description={gt`The kinds of post that can be kept on the project board.`}
          control={
            <PtsChoiceChecks
              label={promotable.title}
              values={settings.promotable}
              choices={[
                { value: "decision", label: gt`Decisions` },
                { value: "finding", label: gt`Findings` },
                { value: "artifact", label: gt`Artifacts` },
              ]}
              onChange={(next) => change({ promotable: next })}
            />
          }
        />
        <SettingsRow
          {...retention}
          managed={managed}
          description={gt`How long a swarm's own board is kept. The project board is not affected.`}
          control={
            <PtsChoiceSelect
              label={retention.title}
              value={settings.boardRetention}
              choices={[
                { value: "thread", label: gt`As long as its thread` },
                { value: "summary-30d", label: gt`Only a summary after 30 days` },
              ]}
              onChange={(boardRetention) => change({ boardRetention })}
            />
          }
        />
      </SettingsSection>
    </>
  );
}
