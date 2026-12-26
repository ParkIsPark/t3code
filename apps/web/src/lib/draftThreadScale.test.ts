import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PtsError, type PtsThreadScale } from "@t3tools/contracts/pts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { toastManager } from "../components/ui/toast";
import { usePtsUiStore } from "../ptsUiStore";
import { ptsSetThreadScale } from "../state/pts";
import { startWithDraftScale } from "./draftThreadScale";

const environmentId = EnvironmentId.make("env-1");
const threadId = ThreadId.make("thread-draft");
const thread = scopeThreadRef(environmentId, threadId);
const launched = AsyncResult.success("launched");
const pick = () => usePtsUiStore.getState().draftScaleByThreadId[threadId];
const setPick = (scale: PtsThreadScale["scale"]) =>
  usePtsUiStore.getState().setDraftScale(threadId, scale);

beforeEach(() => usePtsUiStore.setState(usePtsUiStore.getInitialState(), true));
afterEach(() => vi.restoreAllMocks());

it("launches a draft only after the scale picked in it is saved for its thread", async () => {
  setPick("swarm");
  const events: string[] = [];
  const requested = Promise.withResolvers<void>();
  const saving = Promise.withResolvers<void>();
  vi.spyOn(ptsSetThreadScale, "run").mockImplementation((_registry, { input }) =>
    Effect.promise(async () => {
      events.push(`save ${input.threadId} ${input.scale}`);
      requested.resolve();
      await saving.promise;
      events.push("saved");
      return input;
    }),
  );
  const cleared = Promise.withResolvers<void>();
  const unsubscribe = usePtsUiStore.subscribe(() => {
    if (pick() === undefined) cleared.resolve();
  });

  const started = startWithDraftScale(threadId, thread, async () => {
    events.push("launch");
    // The draft stays on screen while its thread starts, so the pick can still change.
    setPick("single");
    return launched;
  });
  await requested.promise;
  expect(events).toEqual(["save thread-draft swarm"]);
  saving.resolve();
  expect(await started).toBe(launched);
  await cleared.promise;
  unsubscribe();
  expect(events).toEqual([
    "save thread-draft swarm",
    "saved",
    "launch",
    "save thread-draft single",
    "saved",
  ]);
});

it("launches with a warning when the scale cannot be saved", async () => {
  setPick("single");
  vi.spyOn(ptsSetThreadScale, "run").mockReturnValue(
    Effect.fail(new PtsError({ message: "Not allowed" })),
  );
  const addToast = vi.spyOn(toastManager, "add");
  const failed = AsyncResult.failure(Cause.fail("launch failed"));

  expect(await startWithDraftScale(threadId, thread, async () => failed)).toBe(failed);
  expect(addToast).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: "Could not save the work scale", description: "Not allowed" }),
  );
  // The failed message returns to the draft, so its pick does too.
  expect(pick()).toBe("single");
});

it("saves nothing for a draft left on the default scale", async () => {
  const save = vi.spyOn(ptsSetThreadScale, "run");
  expect(await startWithDraftScale(threadId, thread, async () => launched)).toBe(launched);
  expect(save).not.toHaveBeenCalled();
});
