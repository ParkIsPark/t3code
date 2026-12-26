// Everything a definitions module is handed. A workflow file imports nothing: an installed server
// is one bundle, with no package for it to import these from, and its own copy of `effect` would
// not be the one the engine runs.
import * as Fx from "effect/Effect";
import { RunContext } from "./workflow.ts";
import * as Renewal from "../pts/PtsRenewalWorkflows.ts";

export * as Duration from "effect/Duration";
export * as Effect from "effect/Effect";
export * as Option from "effect/Option";
export * as Schedule from "effect/Schedule";
export * as Schema from "effect/Schema";

export { daily, every, Tick, webhook, WebhookRequest } from "./triggers.ts";
export { issues, pullRequests } from "./forgeApi.ts";
export { cancel, runs, signal, signalAll, start, store, withdraw } from "./stepServices.ts";
export { Issue, IssueDetail, PullRequest, PullRequestStanding } from "./WorkflowForge.ts";
export {
  invoke,
  skip,
  sleep,
  step,
  stop,
  subject,
  tags,
  title,
  wait,
  within,
  workflow,
} from "./workflow.ts";
export { agent, ask } from "./workflowAgent.ts";

export const ptsRenewal = {
  needsYou: Fx.flatMap(RunContext, (run) => Fx.map(run.store.counts, (counts) => counts.needsYou)),
  prepare: (cadence: "weekly" | "monthly") =>
    Fx.flatMap(Renewal.PtsRenewalWorkflows, (service) => service.prepare(cadence)),
  apply: (runId: string, proposal: unknown, choice: "Apply A" | "Apply B") =>
    Fx.flatMap(Renewal.PtsRenewalWorkflows, (service) => service.apply(runId, proposal, choice)),
};
