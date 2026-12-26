import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PtsTestWatcherTriggerResult } from "@t3tools/contracts/pts";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { PtsWatcherTriggerResult } from "./PtsWatchersSection";

const environmentId = EnvironmentId.make("laptop");
const threadId = ThreadId.make("ci-thread");

it.each([
  {
    result: { outcome: "opened", threadId, triggerCount: 1, tokensUsed: 0 },
    says: "Opened new thread · 0 tok",
  },
  {
    result: { outcome: "deduplicated", threadId, triggerCount: 3, tokensUsed: 0 },
    says: "Deduplicated · reused thread (3×) · 0 tok",
  },
  {
    result: { outcome: "no_signal", threadId: null, triggerCount: 0, tokensUsed: 0 },
    says: "No signal detected · 0 threads · 0 tok",
  },
] satisfies ReadonlyArray<{ result: PtsTestWatcherTriggerResult; says: string }>)(
  "says a ci-fail-watcher test ended as $result.outcome and links only a real thread",
  async ({ result, says }) => {
    await using screen = await render(
      <PtsWatcherTriggerResult environmentId={environmentId} result={result} />,
    );

    await expect.element(screen.getByText(says)).toBeVisible();
    const link = screen.getByRole("link", { name: "Open thread" });
    if (result.threadId === null) await expect.element(link).not.toBeInTheDocument();
    else await expect.element(link).toHaveAttribute("href", `/${environmentId}/${threadId}`);
  },
);
