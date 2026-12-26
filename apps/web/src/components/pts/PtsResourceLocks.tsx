import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PtsAcquireLock,
  PtsAcquireLockResult,
  PtsBusLockEntry,
  PtsRequestLockReleaseResult,
  PtsResourceSnapshot,
} from "@t3tools/contracts/pts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { T, useGT, useMessages, Var } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useNowSecond } from "../../hooks/useNowSecond";
import { ptsAcquireLock, ptsReleaseLock, ptsRequestLockRelease } from "../../state/pts";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/settingsLayout";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { PtsPanelNote } from "./PtsPanelSection";
import { PtsChoiceSelect } from "./PtsSettingControls";
import { usePtsResult } from "./usePtsActions";

const PRESETS = ["build:t3code", "gpu:pjg", "unreal-editor:projectst"];
const LEASES = [15, 30, 60] as const;

type Notice = Pick<Parameters<typeof stackedThreadToast>[0], "type" | "title" | "description">;
const notify = (notice: Notice) => toastManager.add(stackedThreadToast(notice));

/** Every shared resource locked through agent-bus, whoever holds it, and a way to take one. */
export function PtsResourceLocks(props: {
  readonly environmentId: EnvironmentId;
  readonly state: PtsResourceSnapshot["locks"];
}) {
  const { environmentId, state } = props;
  const connected = state.status === "connected";
  return (
    <SettingsSection
      title={<T>Shared resource locks</T>}
      description={
        <T>
          Locks taken through agent-bus by any agent on this machine, inside T3 Code or outside it.
        </T>
      }
      variant="plain"
    >
      {connected ? null : (
        <Alert variant={state.status === "offline" ? "warning" : "default"} role="note">
          <TriangleAlertIcon />
          <AlertTitle>
            {state.status === "offline" ? (
              <T>agent-bus is not answering</T>
            ) : (
              <T>agent-bus is not installed on this machine</T>
            )}
          </AlertTitle>
          <AlertDescription>
            <T>
              T3 Code does not lock resources in its place. Hold off on work that needs a lock until
              it is back.
            </T>
          </AlertDescription>
        </Alert>
      )}
      <p className="px-3 text-xs wrap-anywhere text-muted-foreground sm:px-4">
        <T>
          T3 Code takes locks as{" "}
          <Var>
            <bdi className="font-mono text-foreground">{state.selfAddress}</bdi>
          </Var>
        </T>
      </p>
      <AcquireForm environmentId={environmentId} connected={connected} />
      {!connected ? null : state.locks.length === 0 ? (
        <div className="sm:px-1">
          <PtsPanelNote>
            <T>Nothing is locked right now.</T>
          </PtsPanelNote>
        </div>
      ) : (
        <ul className="m-0 list-none border-t border-border/60 p-0">
          {state.locks.map((lock) => (
            <LockRow
              key={lock.resource}
              environmentId={environmentId}
              lock={lock}
              selfAddress={state.selfAddress}
            />
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}

/** Takes a lock and says plainly whether it was granted; resolves to false when nothing changed. */
function useAcquire(environmentId: EnvironmentId) {
  const gt = useGT();
  const report = usePtsResult();
  const acquire = useAtomCommand(ptsAcquireLock, { reportFailure: false });
  const describe = (result: PtsAcquireLockResult): Notice => {
    const { resource, position } = result;
    if (result.granted) {
      return {
        type: "success",
        title: result.renewed ? gt`Renewed ${{ resource }}` : gt`Locked ${{ resource }}`,
      };
    }
    if (result.queued) {
      return {
        type: "info",
        title:
          position === null
            ? gt`In line for ${{ resource }}`
            : gt`Number ${{ position }} in line for ${{ resource }}`,
        description: gt`It is not yours yet. Accept it here when it is offered.`,
      };
    }
    return { type: "warning", title: gt`${{ resource }} was not locked` };
  };
  return async (input: PtsAcquireLock): Promise<boolean> => {
    const result = await acquire({ environmentId, input });
    if (!report(gt`Could not take the lock`, result) || result._tag !== "Success") return false;
    notify(describe(result.value));
    return result.value.granted || result.value.queued;
  };
}

function AcquireForm(props: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
}) {
  const { environmentId, connected } = props;
  const gt = useGT();
  const acquire = useAcquire(environmentId);
  const permitted = useAtomValue(ptsAcquireLock.permissionAtom(environmentId));
  const [resource, setResource] = useState("");
  const [note, setNote] = useState("");
  const [leaseMinutes, setLeaseMinutes] = useState<(typeof LEASES)[number]>(30);
  const [sending, setSending] = useState(false);
  const enabled = connected && permitted && !sending;
  const ready = enabled && resource.trim() !== "" && note.trim() !== "";
  const submit = async () => {
    if (!ready) return;
    setSending(true);
    const taken = await acquire({ resource: resource.trim(), note: note.trim(), leaseMinutes });
    setSending(false);
    if (!taken) return;
    setResource("");
    setNote("");
  };
  return (
    <form
      className="flex flex-col gap-2 px-3 py-2 sm:px-4"
      aria-label={gt`Take a lock`}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-40 flex-1">
          <Input
            size="sm"
            font="mono"
            maxLength={64}
            value={resource}
            disabled={!enabled}
            aria-label={gt`Resource`}
            placeholder={gt`Resource to lock`}
            onChange={(event) => setResource(event.currentTarget.value)}
          />
        </div>
        <div className="min-w-40 flex-1">
          <Input
            size="sm"
            maxLength={500}
            value={note}
            disabled={!enabled}
            aria-label={gt({ context: "why a lock is needed" })`Reason`}
            placeholder={gt`What you need it for`}
            onChange={(event) => setNote(event.currentTarget.value)}
          />
        </div>
        <div className="w-36 shrink-0">
          <PtsChoiceSelect
            label={gt({ context: "how long a lock lasts" })`Duration`}
            value={leaseMinutes}
            disabled={!enabled}
            choices={LEASES.map((value) => ({ value, label: gt`${{ minutes: value }} minutes` }))}
            onChange={setLeaseMinutes}
          />
        </div>
        <Button type="submit" size="sm" disabled={!ready}>
          <T context="verb, takes a lock on a shared resource">Acquire</T>
        </Button>
      </div>
      <div
        role="group"
        aria-label={gt`Common resources`}
        className="flex flex-wrap items-center gap-1.5"
      >
        {PRESETS.map((preset) => (
          <Button
            key={preset}
            variant="outline"
            size="micro"
            disabled={!enabled}
            onClick={() => setResource(preset)}
          >
            <span className="font-mono">{preset}</span>
          </Button>
        ))}
      </div>
      {permitted ? null : (
        <p className="text-xs text-muted-foreground">
          <T>This connection may look at locks but not change them.</T>
        </p>
      )}
    </form>
  );
}

function LockRow(props: {
  readonly environmentId: EnvironmentId;
  readonly lock: PtsBusLockEntry;
  readonly selfAddress: string;
}) {
  const { environmentId, lock, selfAddress } = props;
  const { holder, queue, resource } = lock;
  const gt = useGT();
  const report = usePtsResult();
  const acquire = useAcquire(environmentId);
  const release = useAtomCommand(ptsReleaseLock, { reportFailure: false });
  const canAcquire = useAtomValue(ptsAcquireLock.permissionAtom(environmentId));
  const canRelease = useAtomValue(ptsReleaseLock.permissionAtom(environmentId));
  const canRequest = useAtomValue(ptsRequestLockRelease.permissionAtom(environmentId));
  const [sending, setSending] = useState(false);
  const [asking, setAsking] = useState(false);

  const own = holder.address === selfAddress;
  const offered = holder.state === "offered";
  const place = queue.findIndex((entry) => entry.address === selfAddress) + 1;
  const deadline = offered ? holder.acceptBy : holder.expiresAt;

  const accept = async () => {
    setSending(true);
    await acquire({ resource, note: holder.note.trim() || resource });
    setSending(false);
  };
  const letGo = async () => {
    setSending(true);
    const result = await release({ environmentId, input: { resource } });
    setSending(false);
    if (!report(gt`Could not release the lock`, result) || result._tag !== "Success") return;
    notify(
      !result.value.released
        ? { type: "warning", title: gt`${{ resource }} was no longer yours to release` }
        : result.value.queued
          ? { type: "success", title: gt`Left the line for ${{ resource }}` }
          : { type: "success", title: gt`Released ${{ resource }}` },
    );
  };
  return (
    <li className="border-b border-border/60 px-3 py-2.5 sm:px-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 truncate font-mono text-sm text-foreground">{resource}</span>
        <Badge variant={offered ? "warning" : "secondary"}>
          {offered ? (
            <T context="a lock offered to the next agent in line">Offered</T>
          ) : (
            <T context="a lock that is held">Active</T>
          )}
        </Badge>
        {deadline === null ? null : <LeaseCountdown deadline={deadline} offered={offered} />}
        <span className="ms-auto flex shrink-0 items-center gap-1">
          {own && offered && canAcquire ? (
            <Button size="xs" disabled={sending} onClick={() => void accept()}>
              <T context="verb, takes a lock that was offered">Accept</T>
            </Button>
          ) : null}
          {(own || place > 0) && canRelease ? (
            <Button variant="outline" size="xs" disabled={sending} onClick={() => void letGo()}>
              {place > 0 ? (
                <T>Leave the line</T>
              ) : offered ? (
                <T context="verb, turns down a lock that was offered">Decline</T>
              ) : (
                <T context="verb, gives up a lock">Release</T>
              )}
            </Button>
          ) : null}
          {!own && canRequest && !asking ? (
            <Button variant="ghost-muted" size="xs" onClick={() => setAsking(true)}>
              <T>Request release</T>
            </Button>
          ) : null}
        </span>
      </div>
      <div className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {own ? (
          <Badge variant="info">
            <T>This app</T>
          </Badge>
        ) : holder.name !== "" && holder.name !== holder.address ? (
          <span className="max-w-1/2 shrink-0 truncate text-foreground" dir="auto">
            {holder.name}
          </span>
        ) : null}
        <span className="min-w-0 truncate font-mono">{holder.address}</span>
      </div>
      {holder.note === "" ? null : (
        <p className="mt-1 text-xs wrap-anywhere text-foreground" dir="auto">
          {holder.note}
        </p>
      )}
      {queue.length === 0 ? null : (
        <div className="mt-1 text-xs text-muted-foreground">
          {gt`${{ count: queue.length }} in line`}
          <ol className="m-0 list-none p-0">
            {queue.map((entry, index) => (
              <li key={entry.address} className="flex min-w-0 gap-1.5">
                <span className="shrink-0 tabular-nums">{index + 1}</span>
                <span className="max-w-1/2 shrink-0 truncate text-foreground" dir="auto">
                  {entry.address === selfAddress ? <T>This app</T> : entry.name || entry.address}
                </span>
                <span className="min-w-0 truncate" dir="auto">
                  {entry.note}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {asking ? (
        <RequestRelease
          environmentId={environmentId}
          resource={resource}
          onClose={() => setAsking(false)}
        />
      ) : null}
    </li>
  );
}

/** Counts down on its own clock, so only this text renders each second. */
function LeaseCountdown(props: {
  readonly deadline: string;
  readonly offered: boolean;
}): ReactNode {
  const gt = useGT();
  const m = useMessages();
  const seconds = Math.ceil((Date.parse(props.deadline) - useNowSecond()) / 1000);
  if (Number.isNaN(seconds)) return null;
  const remaining = formatDuration(seconds * 1000, m);
  return (
    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
      {seconds <= 0 ? (
        <T context="a lock whose time ran out">Expired</T>
      ) : props.offered ? (
        gt`${{ remaining }} to accept`
      ) : (
        gt`${{ remaining }} left`
      )}
    </span>
  );
}

function RequestRelease(props: {
  readonly environmentId: EnvironmentId;
  readonly resource: string;
  readonly onClose: () => void;
}) {
  const { environmentId, resource, onClose } = props;
  const gt = useGT();
  const report = usePtsResult();
  const request = useAtomCommand(ptsRequestLockRelease, { reportFailure: false });
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const describe = (result: PtsRequestLockReleaseResult): Notice => {
    switch (result.outcome) {
      case "released":
        return { type: "success", title: gt`Released ${{ resource }}` };
      case "not_locked":
        return { type: "info", title: gt`${{ resource }} is already free` };
      case "non_deliverable_holder":
        return {
          type: "warning",
          title: gt`The holder of ${{ resource }} could not be reached`,
          description: gt`The lock stays until it is released or its time runs out.`,
        };
      case "notified_holder":
        return {
          type: "info",
          title: gt`Asked the holder to release ${{ resource }}`,
          description:
            result.holderAlive === true
              ? gt`The holder is running and keeps the lock until it lets go.`
              : result.holderAlive === false
                ? gt`The holder has finished and may not answer. agent-bus frees the lock by itself, at the latest when its time runs out.`
                : gt`T3 Code could not tell whether the holder is still running. The lock stays until it is released or its time runs out.`,
        };
    }
  };
  const send = async () => {
    if (sending) return;
    setSending(true);
    const trimmed = reason.trim();
    const result = await request({
      environmentId,
      input: { resource, ...(trimmed === "" ? {} : { reason: trimmed }) },
    });
    setSending(false);
    if (!report(gt`Could not ask for the lock`, result) || result._tag !== "Success") return;
    notify(describe(result.value));
    onClose();
  };
  return (
    <form
      className="mt-2 flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onClose();
      }}
    >
      <p className="text-xs text-muted-foreground">
        <T>Sends the holder a message. It does not take the lock away.</T>
      </p>
      <div className="flex items-center gap-2">
        <Input
          size="compact"
          autoFocus
          maxLength={500}
          value={reason}
          readOnly={sending}
          aria-label={gt`Reason for the request`}
          placeholder={gt`Why you need it (optional)`}
          onChange={(event) => setReason(event.currentTarget.value)}
        />
        <Button type="submit" size="xs" disabled={sending}>
          <T context="verb, sends a request to release a lock">Send</T>
        </Button>
        <Button variant="ghost" size="xs" onClick={onClose}>
          <T>Cancel</T>
        </Button>
      </div>
    </form>
  );
}
