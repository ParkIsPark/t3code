import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Layer from "effect/Layer";
import * as Atom from "effect/reactivity/Atom";
import { createPtsEnvironmentAtoms } from "./pts.ts";

describe("PTS environment atoms", () => {
  it("caches queries by environment and input and exposes permission atoms for every command", () => {
    const runtime = Atom.runtime(Layer.empty) as unknown as Parameters<
      typeof createPtsEnvironmentAtoms
    >[0];
    const pts = createPtsEnvironmentAtoms(runtime);
    const environmentId = EnvironmentId.make("env");
    const projectId = ProjectId.make("project");
    const threadId = ThreadId.make("thread");
    expect(pts.ptsProjectItems({ environmentId, input: { projectId } })).toBe(
      pts.ptsProjectItems({ environmentId, input: { projectId } }),
    );
    expect(pts.ptsProjectItems({ environmentId, input: { projectId } })).not.toBe(
      pts.ptsProjectItems({ environmentId, input: { projectId, includeRemoved: true } }),
    );
    expect(pts.ptsProjectSwarms({ environmentId, input: { projectId } })).toBeDefined();
    expect(pts.ptsBoardPosts({ environmentId, input: { threadId } })).toBeDefined();
    expect(pts.ptsWatchersStatus({ environmentId, input: {} })).toBeDefined();
    expect(pts.ptsSettings({ environmentId, input: {} })).toBeDefined();
    expect(pts.ptsRenewalSnapshotByRun({ environmentId, input: { runId: "old" } })).toBeDefined();
    for (const command of [
      pts.ptsUnpromoteItem,
      pts.ptsEnsureCiFailWatcher,
      pts.ptsTestWatcherTrigger,
      pts.ptsInstallRenewalWorkflows,
      pts.ptsPromote,
      pts.ptsUnpromote,
      pts.ptsRestore,
      pts.ptsRecordDecision,
      pts.ptsUndoRenewalSnapshot,
    ]) {
      expect(command.permissionAtom(environmentId)).toBeDefined();
    }
  });
});
