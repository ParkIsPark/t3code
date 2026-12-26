import {
  type AtomCommandResult,
  executeAtomQuery,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { getMessages, msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { type PtsThreadScale, usePtsUiStore } from "../ptsUiStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "../state/presentation";
import { ptsSetThreadScale, ptsThreadScaleAtom } from "../state/pts";
import { waitForAtomValue } from "../state/waitForAtomValue";

// As long as a launch waits for its server to come back.
const RECONNECT_WAIT_MS = 15_000;
const SAVE_TIMEOUT_MS = 10_000;

const pickedScale = (draftThreadId: ThreadId) =>
  usePtsUiStore.getState().draftScaleByThreadId[draftThreadId];

/** Never rejects: a scale that cannot be saved must not cost the user their message. */
async function saveScale(
  draftThreadId: ThreadId,
  { environmentId, threadId }: ScopedThreadRef,
  scale: PtsThreadScale,
) {
  await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentPresentations.connectionPhaseAtom(environmentId),
    // A server this client no longer has never comes back.
    predicate: (phase) => phase === undefined || phase === "connected",
    timeoutMs: RECONNECT_WAIT_MS,
  });
  const result = await runAtomCommand(
    appAtomRegistry,
    ptsSetThreadScale,
    { environmentId, input: { threadId, scale } },
    { reportFailure: false, signal: AbortSignal.timeout(SAVE_TIMEOUT_MS) },
  );
  if (result._tag === "Success") return;
  const m = await getMessages();
  const error = squashAtomCommandFailure(result);
  toastManager.add({
    ...stackedThreadToast({
      type: "error",
      title: m(msg("Could not save the work scale")),
      ...(isAtomCommandInterrupted(result)
        ? {}
        : { description: thrownErrorMessage(error, m) ?? String(error) }),
    }),
    // One draft can start several threads, which then fail for the same reason.
    id: `pts-draft-scale:${draftThreadId}`,
  });
}

/**
 * Starts a thread from a draft once the scale picked there is saved for it, because the thread's
 * first turn already reads it. The pick stays in the draft until the thread has started.
 */
export async function startWithDraftScale<A, E>(
  draftThreadId: ThreadId,
  started: ScopedThreadRef,
  start: () => Promise<AtomCommandResult<A, E>>,
): Promise<AtomCommandResult<A, E>> {
  const sent = pickedScale(draftThreadId);
  if (sent !== undefined) await saveScale(draftThreadId, started, sent);
  const result = await start();
  // A draft that starts several threads stays open, and its pick then belongs to the next message.
  if (result._tag === "Success" && started.threadId === draftThreadId) {
    void handOverPick(started, sent);
  }
  return result;
}

/** The picker reads the server from here on, so what it shows must be there before the pick goes. */
async function handOverPick(started: ScopedThreadRef, sent: PtsThreadScale | undefined) {
  const { environmentId, threadId } = started;
  const picked = pickedScale(threadId);
  if (picked === undefined) return;
  if (picked !== sent) await saveScale(threadId, started, picked);
  else {
    await executeAtomQuery(appAtomRegistry, ptsThreadScaleAtom(environmentId, threadId), {
      refresh: true,
      reportFailure: false,
      signal: AbortSignal.timeout(SAVE_TIMEOUT_MS),
    });
  }
  if (pickedScale(threadId) === picked) usePtsUiStore.getState().setDraftScale(threadId, null);
}

/** Keeps the pick with a draft whose failed launch gave it a new thread id. */
export function moveDraftScale(from: ThreadId, to: ThreadId) {
  const picked = pickedScale(from);
  if (from === to || picked === undefined) return;
  usePtsUiStore.getState().setDraftScale(to, picked);
  usePtsUiStore.getState().setDraftScale(from, null);
}
