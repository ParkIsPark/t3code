import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { ChevronDownIcon, LanguagesIcon, SettingsIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { usePtsUiStore } from "../../ptsUiStore";
import {
  ptsBoardPostsAtom,
  ptsPatchSettings,
  ptsSettingsAtom,
  ptsTranslatePosts,
} from "../../state/pts";
import { useEnvironmentQueryData } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { LOCAL_TRANSLATION_MODELS, untranslatedPosts } from "./ptsPresentation";
import { usePtsResult } from "./usePtsActions";

/** The most posts one request may name. */
const MAX_OFFERED_POSTS = 200;

/** What a paid translation would send, fixed when it is shown so that is exactly what is sent. */
interface PaidOffer {
  readonly threadId: ThreadId;
  readonly model: string;
  readonly seqs: readonly number[];
}

/**
 * The language of every swarm board, and what translates it. Translation starts only from a
 * press here: boards refresh every few seconds, so starting it from data would repeat a failure.
 */
export function PtsTranslatorBar(props: {
  readonly environmentId: EnvironmentId;
  /** The board a press translates; null on a page that shows no posts. */
  readonly threadId: ThreadId | null;
}) {
  const { environmentId, threadId } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const report = usePtsResult();
  const showKorean = usePtsUiStore((state) => state.boardShowKorean);
  const setShowKorean = usePtsUiStore((state) => state.setBoardShowKorean);
  const settings = useEnvironmentQueryData(ptsSettingsAtom(environmentId));
  const posts = useEnvironmentQueryData(
    threadId === null ? null : ptsBoardPostsAtom(environmentId, threadId),
  );
  const paidModel = useEnvironmentSettings(
    environmentId,
    (server) => server.textGenerationModelSelection.model,
  );
  const canTranslate = useAtomValue(ptsTranslatePosts.permissionAtom(environmentId));
  const translatePosts = useAtomCommand(ptsTranslatePosts, { reportFailure: false });
  const [runningThreadId, setRunningThreadId] = useState<ThreadId | null>(null);
  const [failure, setFailure] = useState<{ threadId: ThreadId; reason: string } | null>(null);
  const [offer, setOffer] = useState<PaidOffer | null>(null);
  const offerButtonRef = useRef<HTMLButtonElement | null>(null);
  const offerId = useId();
  const untranslated = posts === null ? [] : untranslatedPosts(posts, settings);
  const pending = untranslated.length;
  const running = runningThreadId !== null && runningThreadId === threadId;
  const reason =
    showKorean && failure !== null && failure.threadId === threadId && pending > 0
      ? failure.reason
      : null;

  const shownOffer = reason !== null && offer?.threadId === threadId ? offer : null;

  const offerPaid = () => {
    if (threadId === null) return;
    const seqs = untranslated.slice(0, MAX_OFFERED_POSTS).map((post) => post.seq);
    setOffer(shownOffer === null ? { threadId, model: paidModel, seqs } : null);
  };
  const declineOffer = () => {
    setOffer(null);
    offerButtonRef.current?.focus();
  };

  const translate = async (paid?: PaidOffer) => {
    if (threadId === null || running || !canTranslate) return;
    setRunningThreadId(threadId);
    setFailure(null);
    setOffer(null);
    const result = await translatePosts({
      environmentId,
      input: {
        threadId,
        ...(paid === undefined ? {} : { seqs: paid.seqs, modelOverride: paid.model }),
      },
    });
    setRunningThreadId((current) => (current === threadId ? null : current));
    if (!report(gt`Could not translate the board`, result) || result._tag !== "Success") return;
    if (result.value.unavailableReason !== null) {
      setFailure({ threadId, reason: result.value.unavailableReason });
    }
  };

  return (
    <div className="shrink-0 border-b border-border/60">
      <div className="flex h-9 items-center gap-2 px-2">
        <ToggleGroup
          aria-label={gt`Board language`}
          value={[showKorean ? "ko" : "en"]}
          onValueChange={([value]) => {
            if (value === undefined) return;
            setShowKorean(value === "ko");
            if (value === "ko" && pending > 0) void translate();
          }}
        >
          <Toggle value="en">
            <T context="board language: the posts as written">Original EN</T>
          </Toggle>
          <Toggle value="ko">
            <T context="board language">Korean</T>
          </Toggle>
        </ToggleGroup>
        {running ? (
          <span className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
            <Spinner size="xs" />
            <T>Translating</T>
          </span>
        ) : showKorean && pending > 0 && reason === null && canTranslate ? (
          <Button variant="ghost-muted" size="micro" onClick={() => void translate()}>
            {gt`${plural(
              { count: pending },
              {
                one: part`Translate ${{ count: pending }} post`,
                other: part`Translate ${{ count: pending }} posts`,
              },
            )}`}
          </Button>
        ) : null}
        <span className="min-w-0 flex-1" />
        <TranslatorModelPicker
          environmentId={environmentId}
          model={settings?.translate.model ?? null}
        />
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Swarm settings`}
              onClick={() =>
                void navigate({ to: "/settings/swarm", search: { machine: environmentId } })
              }
            >
              <SettingsIcon />
            </Button>
          }
          label={<T>Swarm settings</T>}
        />
      </div>
      {reason !== null ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pb-2 text-2xs text-warning-foreground">
          <p role="status" className="min-w-0 flex-1 text-pretty" dir="auto">
            {reason}
          </p>
          {canTranslate && paidModel ? (
            <Button
              ref={offerButtonRef}
              variant="outline"
              size="micro"
              aria-expanded={shownOffer !== null}
              aria-controls={offerId}
              onClick={offerPaid}
            >
              {gt`Use ${{ model: paidModel }}…`}
            </Button>
          ) : null}
          {shownOffer !== null && canTranslate ? (
            <div
              id={offerId}
              className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-foreground"
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                declineOffer();
              }}
            >
              <p role="status" className="min-w-0 flex-1 basis-48 text-pretty" dir="auto">
                {gt`${plural(
                  { count: shownOffer.seqs.length },
                  {
                    one: part`Send ${{ count: shownOffer.seqs.length }} untranslated post to ${{ model: shownOffer.model }}? This may use paid credits.`,
                    other: part`Send ${{ count: shownOffer.seqs.length }} untranslated posts to ${{ model: shownOffer.model }}? This may use paid credits.`,
                  },
                )}`}
              </p>
              <Button size="micro" onClick={() => void translate(shownOffer)}>
                {gt`Translate with ${{ model: shownOffer.model }}`}
              </Button>
              <Button variant="ghost" size="micro" onClick={declineOffer}>
                <T>Cancel</T>
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function TranslatorModelPicker(props: {
  readonly environmentId: EnvironmentId;
  readonly model: string | null;
  readonly variant?: "ghost-muted" | "outline";
}) {
  const { environmentId, model } = props;
  const gt = useGT();
  const report = usePtsResult();
  const canPatch = useAtomValue(ptsPatchSettings.permissionAtom(environmentId));
  const patchSettings = useAtomCommand(ptsPatchSettings, { reportFailure: false });
  const [draft, setDraft] = useState<string | null>(null);
  if (model === null) return null;

  const save = async (next: string) => {
    setDraft(null);
    const trimmed = next.trim();
    if (trimmed === "" || trimmed === model) return;
    report(
      gt`Could not change the translation model`,
      await patchSettings({ environmentId, input: { translate: { model: trimmed } } }),
    );
  };

  if (draft !== null) {
    return (
      <div className="w-44">
        <Input
          autoFocus
          size="compact"
          maxLength={256}
          aria-label={gt`Translation model ID`}
          placeholder="local:model-id"
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={() => setDraft(null)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") void save(draft);
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setDraft(null);
          }}
        />
      </div>
    );
  }

  const models = LOCAL_TRANSLATION_MODELS.includes(model)
    ? LOCAL_TRANSLATION_MODELS
    : [...LOCAL_TRANSLATION_MODELS, model];
  return (
    <Menu>
      <MenuTrigger
        disabled={!canPatch}
        render={
          <Button
            variant={props.variant ?? "ghost-muted"}
            size={props.variant === "outline" ? "sm" : "xs"}
            aria-label={gt`Translation model: ${{ model }}`}
          />
        }
      >
        <LanguagesIcon aria-hidden />
        <span className="max-w-32 truncate" dir="ltr">
          {model}
        </span>
        <ChevronDownIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuRadioGroup value={model} onValueChange={(value: string) => void save(value)}>
          {models.map((candidate) => (
            <MenuRadioItem key={candidate} value={candidate}>
              {candidate}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem onClick={() => setDraft(model)}>
          <T>Other local model</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
