import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, Var } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, MessagesSquareIcon, ReplyIcon } from "lucide-react";
import { useState } from "react";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  useProject,
  useQuietThreadShell,
  useQuietThreadShellSelector,
  useThreadWorkspace,
} from "../../state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { ptsCrossProjectMessagesAtom, ptsSendCrossProjectMessage } from "../../state/pts";
import { useEnvironmentQueryData } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { MessageAuthorHeading } from "../chat/TimelineRowParts";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { usePtsResult } from "./usePtsActions";

const MAX_REPLY_LENGTH = 8_000;
/** Two clamped lines never show more than this, so a long message is not laid out in full. */
const MAX_PREVIEW_LENGTH = 600;

const selectProjectId = (shell: EnvironmentThreadShell | null) => shell?.projectId ?? null;

export interface CrossProjectOrigin {
  readonly sourceProjectId: ProjectId | null;
  readonly sourceProjectTitle: string;
  readonly sourceThreadId: ThreadId;
  readonly sourceThreadTitle: string;
  readonly senderProviderInstanceId: string | null;
  readonly senderModel: string | null;
  readonly senderLabel: string;
}

/**
 * Where a message came from when that is another project, else null: an agent there, or the user
 * writing from one of its threads. A message the server has no record of still counts when its
 * sender is known to sit in another project.
 */
export function useCrossProjectOrigin(input: {
  readonly environmentId: EnvironmentId;
  /** The thread the message is in; null where none is open. */
  readonly threadRef: ScopedThreadRef | null;
  readonly senderRef: ScopedThreadRef | null;
  readonly senderTitle: string | undefined;
  readonly messageId: MessageId;
}): { readonly origin: CrossProjectOrigin | null; readonly projectId: ProjectId | null } {
  const { environmentId, threadRef } = input;
  const gt = useGT();
  const projectId = useThreadWorkspace(threadRef)?.projectId ?? null;
  const localSender =
    threadRef !== null && input.senderRef?.environmentId === environmentId ? input.senderRef : null;
  const senderProjectId = useQuietThreadShellSelector(localSender, selectProjectId);
  const fromPeer = input.senderRef !== null && localSender === null;
  const records = useEnvironmentQueryData(
    threadRef === null || projectId === null || fromPeer || senderProjectId === projectId
      ? null
      : ptsCrossProjectMessagesAtom(environmentId, projectId, threadRef.threadId),
  );
  const record = records?.find((candidate) => candidate.messageId === input.messageId);
  const fallbackProjectId =
    record === undefined && projectId !== null && senderProjectId !== projectId
      ? senderProjectId
      : null;
  const fallbackProject = useProject(
    fallbackProjectId === null ? null : scopeProjectRef(environmentId, fallbackProjectId),
  );
  const fallbackModel =
    useQuietThreadShell(fallbackProjectId === null ? null : localSender)?.modelSelection ?? null;
  if (record !== undefined) {
    // The origin line opens threads on this machine; a linked machine's message names its own sender.
    return { origin: record.sourceEnvironmentId === null ? record : null, projectId };
  }
  if (fallbackProjectId === null || localSender === null) return { origin: null, projectId };
  return {
    origin: {
      sourceProjectId: fallbackProjectId,
      sourceProjectTitle: fallbackProject?.title ?? gt`Another project`,
      sourceThreadId: localSender.threadId,
      sourceThreadTitle: input.senderTitle ?? "",
      senderProviderInstanceId: fallbackModel?.instanceId ?? null,
      senderModel: fallbackModel?.model ?? null,
      senderLabel:
        fallbackModel?.model ?? gt({ context: "sender of a message from another agent" })`Agent`,
    },
    projectId,
  };
}

function useSenderProvider(environmentId: EnvironmentId, instanceId: string | null) {
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId);
  const snapshot = providers?.find((provider) => provider.instanceId === instanceId);
  return snapshot === undefined ? null : (deriveProviderInstanceEntries([snapshot])[0] ?? null);
}

/** The sending agent's provider, or a chat mark for a person or a provider that is gone. */
export function CrossProjectSenderIcon(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: string | null;
}) {
  const entry = useSenderProvider(props.environmentId, props.instanceId);
  return entry === null ? (
    <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
  ) : (
    <ProviderInstanceIcon
      driverKind={entry.driverKind}
      displayName={entry.displayName}
      accentColor={entry.accentColor}
      acpRegistryIconUrl={entry.acpRegistryIconUrl}
      size="compact"
    />
  );
}

/** The line above a message from another project: who sent it, and a link to where. */
export function CrossProjectOriginLine(props: {
  readonly environmentId: EnvironmentId;
  readonly origin: CrossProjectOrigin;
  /** The person who wrote it; undefined for an agent's message. */
  readonly author: string | undefined;
  /** Undefined where threads can't be opened, such as a shared view. */
  readonly onOpenSource: (() => void) | undefined;
}) {
  const { origin } = props;
  const gt = useGT();
  const entry = useSenderProvider(props.environmentId, origin.senderProviderInstanceId);
  const sender =
    props.author ??
    entry?.models.find((model) => model.slug === origin.senderModel)?.name ??
    origin.senderLabel;
  const threadTitle = origin.sourceThreadTitle.trim();
  const source =
    threadTitle === ""
      ? origin.sourceProjectTitle
      : `${origin.sourceProjectTitle} · ${threadTitle}`;
  return (
    <div className="me-1 flex max-w-[80%] items-start gap-1.5 text-xs text-muted-foreground">
      <MessageAuthorHeading>{gt`${{ sender }} from ${{ source }}`}</MessageAuthorHeading>
      <span className="flex h-4 shrink-0 items-center">
        <CrossProjectSenderIcon
          environmentId={props.environmentId}
          instanceId={origin.senderProviderInstanceId}
        />
      </span>
      <p className="min-w-0 wrap-anywhere">
        <T>
          <Var>
            <bdi>{sender}</bdi>
          </Var>{" "}
          sent from{" "}
          <Var>
            {props.onOpenSource === undefined ? (
              <bdi className="text-foreground">{source}</bdi>
            ) : (
              <button
                type="button"
                onClick={props.onOpenSource}
                className="inline cursor-pointer rounded-sm text-start text-info-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              >
                <bdi>{source}</bdi>
              </button>
            )}
          </Var>
        </T>
      </p>
    </div>
  );
}

export function CrossProjectMessagePreview({ text }: { readonly text: string }) {
  return (
    // Find matches the hidden full message instead, which also opens it.
    <p
      data-thread-find-ignore
      dir="auto"
      className="line-clamp-2 px-3 pt-3 text-sm wrap-anywhere text-message-foreground"
    >
      {text.trim().slice(0, MAX_PREVIEW_LENGTH).normalize("NFC")}
    </p>
  );
}

/** Opens and folds a message from another project, and answers it without leaving this thread. */
export function CrossProjectMessageActions(props: {
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly origin: CrossProjectOrigin;
  readonly projectId: ProjectId | null;
  readonly threadRef: ScopedThreadRef | null;
}) {
  const { expanded, origin, projectId, threadRef } = props;
  const [replying, setReplying] = useState(false);
  const canReply = useAtomValue(
    ptsSendCrossProjectMessage.permissionAtom(threadRef?.environmentId ?? null),
  );
  const reply =
    canReply && threadRef !== null && projectId !== null && origin.sourceProjectId !== null
      ? { threadRef, sourceProjectId: projectId, targetProjectId: origin.sourceProjectId }
      : null;
  return (
    <>
      <div className="flex items-center gap-1 px-1.5 pt-1 pb-1.5">
        <Button
          variant="ghost-muted"
          size="xs"
          aria-expanded={expanded}
          data-scroll-anchor-ignore
          onClick={props.onToggle}
        >
          {expanded ? <T>Show less</T> : <T>Show more</T>}
          {expanded ? <ChevronUpIcon /> : <ChevronDownIcon />}
        </Button>
        {reply !== null && !replying ? (
          <Button
            variant="ghost-muted"
            size="xs"
            data-scroll-anchor-ignore
            onClick={() => setReplying(true)}
          >
            <ReplyIcon />
            <T context="button: answer a message from another project">Reply</T>
          </Button>
        ) : null}
      </div>
      {reply !== null && replying ? (
        <CrossProjectReply
          {...reply}
          projectTitle={origin.sourceProjectTitle}
          onClose={() => setReplying(false)}
        />
      ) : null}
    </>
  );
}

function CrossProjectReply(props: {
  readonly threadRef: ScopedThreadRef;
  readonly sourceProjectId: ProjectId;
  readonly targetProjectId: ProjectId;
  readonly projectTitle: string;
  readonly onClose: () => void;
}) {
  const { threadRef, projectTitle } = props;
  const gt = useGT();
  const report = usePtsResult();
  const sendMessage = useAtomCommand(ptsSendCrossProjectMessage, { reportFailure: false });
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const send = async () => {
    const message = text.trim();
    if (message === "" || sending) return;
    setSending(true);
    const result = await sendMessage({
      environmentId: threadRef.environmentId,
      input: {
        targetProjectId: props.targetProjectId,
        sourceProjectId: props.sourceProjectId,
        sourceThreadId: threadRef.threadId,
        message,
      },
    });
    setSending(false);
    if (!report(gt`Could not send the reply`, result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Reply sent to ${{ project: projectTitle }}`,
      }),
    );
    setText("");
    props.onClose();
  };
  return (
    <form
      className="flex items-center gap-1.5 px-3 pb-3"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Input
        size="compact"
        autoFocus
        dir="auto"
        maxLength={MAX_REPLY_LENGTH}
        value={text}
        readOnly={sending}
        aria-label={gt`Reply to ${{ project: projectTitle }}`}
        placeholder={gt`Reply to ${{ project: projectTitle }}`}
        onChange={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          const composing = event.nativeEvent.isComposing || event.keyCode === 229;
          // Enter that confirms an IME composition is part of typing the reply.
          if (event.key === "Enter" && composing) event.preventDefault();
          if (event.key !== "Escape" || composing) return;
          event.preventDefault();
          event.stopPropagation();
          props.onClose();
        }}
      />
      <Button type="submit" size="xs" disabled={sending || text.trim() === ""}>
        <T context="button: send a message">Send</T>
      </Button>
    </form>
  );
}
