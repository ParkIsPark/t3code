import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { listMarkdownTasks } from "./components/pts/markdownChecklist";
import { usePtsUiStore } from "./ptsUiStore";
import { selectSelectedRightPanelSurface, useRightPanelStore } from "./rightPanelStore";

const environmentId = EnvironmentId.make("env-1");
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread-center"));
const threadKey = scopedThreadKey(threadRef);

const panelKinds = () =>
  useRightPanelStore.getState().byThreadKey[threadKey]?.surfaces.map(({ kind }) => kind);
const selectedKind = () =>
  selectSelectedRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef)?.kind;

beforeEach(() => {
  useRightPanelStore.setState(useRightPanelStore.getInitialState(), true);
  usePtsUiStore.setState(usePtsUiStore.getInitialState(), true);
});

describe("project workspace tabs", () => {
  it("opens each tab once and keeps the tabs that were there", () => {
    const store = useRightPanelStore.getState();
    store.open(threadRef, "files");
    store.openProjectWorkspaceTabs(threadRef);
    store.openProjectWorkspaceTabs(threadRef, "pts-board");

    expect(panelKinds()).toEqual(["files", "pts-threads", "pts-board", "pts-context"]);
    expect(selectedKind()).toBe("pts-board");
  });

  it("survive a reload", () => {
    useRightPanelStore.getState().openProjectWorkspaceTabs(threadRef);
    useRightPanelStore.getState().open(threadRef, "pts-scheduled");
    useRightPanelStore.getState().open(threadRef, "pts-view");
    const { partialize, migrate, merge, version } = useRightPanelStore.persist.getOptions();
    const saved: unknown = JSON.parse(JSON.stringify(partialize!(useRightPanelStore.getState())));
    for (const from of [version!, version! - 1]) {
      const migrated = migrate!(saved, from);
      const initial = useRightPanelStore.getInitialState();
      const restored = merge ? merge(migrated, initial) : { ...initial, ...(migrated as object) };
      useRightPanelStore.setState(restored, true);
      expect(panelKinds()).toEqual([
        "pts-threads",
        "pts-board",
        "pts-context",
        "pts-scheduled",
        "pts-view",
      ]);
      expect(selectedKind()).toBe("pts-view");
    }
  });
});

describe("saved project view state", () => {
  it("keeps the language and open views, but no open document or pending scroll", () => {
    const store = usePtsUiStore.getState();
    store.setBoardShowKorean(true);
    store.setOpenThread("env-1:project-1", threadRef.threadId);
    store.setThreadSubView(threadKey, "swarm");
    store.setDraftScale(threadRef.threadId, "single");
    store.revealSeq(threadKey, threadRef.threadId, 7);
    store.setOpenDocument({
      environmentId,
      projectId: ProjectId.make("project-1"),
      title: "Plan",
      path: null,
      content: "private",
      artifactId: null,
      sourceThreadId: null,
    });
    expect(usePtsUiStore.persist.getOptions().partialize!(usePtsUiStore.getState())).toEqual({
      boardShowKorean: true,
      openThreadByProjectKey: { "env-1:project-1": "thread-center" },
      threadSubViewByKey: { [threadKey]: "swarm" },
      swarmTabByKey: { [threadKey]: "board" },
      draftScaleByThreadId: { [threadRef.threadId]: "single" },
    });
  });

  it("loads state saved before threads had a scale", () => {
    const { merge } = usePtsUiStore.persist.getOptions();
    const restored = merge!(
      {
        boardShowKorean: true,
        openThreadByProjectKey: {},
        threadSubViewByKey: { [threadKey]: "swarm" },
        swarmTabByKey: {},
      },
      usePtsUiStore.getInitialState(),
    );
    expect(restored.boardShowKorean).toBe(true);
    expect(restored.threadSubViewByKey).toEqual({ [threadKey]: "swarm" });
    expect(restored.draftScaleByThreadId).toEqual({});
  });

  it("starts from the defaults when the saved state is unreadable", () => {
    const { merge } = usePtsUiStore.persist.getOptions();
    const restored = merge!(
      { boardShowKorean: "yes", swarmTabByKey: 3 },
      usePtsUiStore.getInitialState(),
    );
    expect(restored.boardShowKorean).toBe(false);
    expect(restored.swarmTabByKey).toEqual({});
  });
});

describe("markdown checklist", () => {
  const markdown = [
    "# Plan",
    "- [ ] First",
    "```",
    "- [ ] In code",
    "```",
    "  1. [x] Second",
    "- [ ] First",
  ].join("\n");

  it("lists the tasks outside code", () => {
    expect(listMarkdownTasks(markdown).map(({ label, checked }) => [label, checked])).toEqual([
      ["First", false],
      ["Second", true],
      ["First", false],
    ]);
  });

  it("uses plain labels and source offsets for nested and next-line task markers", () => {
    const source = "- [x] **Review** [plan](./plan)\n\n  -\n    [ ] Run `tests`";
    expect(listMarkdownTasks(source)).toEqual([
      { markerOffset: source.indexOf("[x]"), checked: true, label: "Review plan" },
      { markerOffset: source.indexOf("[ ]"), checked: false, label: "Run tests" },
    ]);
  });
});
