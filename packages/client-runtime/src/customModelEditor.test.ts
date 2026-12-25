import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  customModelPlaceholder,
  optionPresets,
  optionSources,
  withCopiedOptions,
  definitionFromDraft,
  draftFromDefinition,
  settleCustomModel,
  type CustomModelDraft,
} from "./customModelEditor.ts";

const draft = (overrides: Partial<CustomModelDraft>): CustomModelDraft => ({
  slug: "my-model",
  name: "",
  descriptors: [],
  ...overrides,
});

describe("custom model editor", () => {
  it("round-trips a definition through the draft, marking the current value as default", () => {
    const definition = definitionFromDraft(
      draft({
        name: " My Model ",
        descriptors: [
          {
            key: "a",
            type: "select",
            id: "reasoningEffort",
            label: "Reasoning",
            choices: [
              { key: "a1", id: "low", label: "Low", isDefault: false },
              { key: "a2", id: "high", label: "", isDefault: true },
            ],
          },
          { key: "b", type: "boolean", id: "fastMode", label: "Fast Mode", choices: [] },
        ],
      }),
    );

    expect(definition).toEqual({
      slug: "my-model",
      name: "My Model",
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            type: "select",
            options: [
              { id: "low", label: "Low" },
              { id: "high", label: "high", isDefault: true },
            ],
            currentValue: "high",
          },
          { id: "fastMode", label: "Fast Mode", type: "boolean" },
        ],
      },
    });

    const reopened = draftFromDefinition(definition);
    expect(reopened.name).toBe("My Model");
    expect(reopened.descriptors.map((descriptor) => descriptor.id)).toEqual([
      "reasoningEffort",
      "fastMode",
    ]);
    expect(reopened.descriptors[0]!.choices.map((choice) => choice.isDefault)).toEqual([
      false,
      true,
    ]);
  });

  it("keeps editing the model a lost reply had added", () => {
    const sent = definitionFromDraft(draft({}));
    const settle = (next: CustomModelDraft, stored = [sent]) =>
      settleCustomModel({ kind: "add" }, next, [], stored, sent, mSource);
    const option = { key: "a", type: "select", id: "", label: "", choices: [] } as const;

    expect(settle(draft({}))).toEqual({ kind: "saved" });
    expect(settle(draft({ descriptors: [option] }))).toMatchObject({ field: "options" });
    expect(settle(draft({ name: "Renamed" }))).toMatchObject({
      kind: "write",
      customModels: [{ slug: "my-model", name: "Renamed" }],
    });
    // Someone else's model of that name is still a duplicate.
    expect(settle(draft({}), [{ ...sent, name: "Theirs" }])).toMatchObject({ field: "slug" });
  });
});

it("provides API presets and placeholders for each provider", () => {
  const api = ProviderDriverKind.make("api");
  expect(optionPresets(api, mSource, "openai").map((p) => p.id)).toEqual([
    "reasoningEffort",
    "serviceTier",
  ]);
  expect(optionPresets(api, mSource, "anthropic").map((p) => p.id)).toEqual([
    "effort",
    "fastMode",
    "thinking",
  ]);
  expect(optionPresets(api, mSource, "gemini")).toMatchObject([
    {
      id: "thought_level",
      choices: [{ id: "low" }, { id: "medium", isDefault: true }, { id: "high" }],
    },
  ]);
  expect(
    ["openai", "anthropic", "gemini"].map((p) =>
      customModelPlaceholder(api, p as "openai" | "anthropic" | "gemini"),
    ),
  ).toEqual(["gpt-5.4", "claude-sonnet-5", "gemini-2.5-pro"]);
});

it("copies options from other custom models when no built-in source exists", () => {
  const capabilities = {
    optionDescriptors: [
      { id: "contextWindow", label: "Context", type: "boolean" as const },
      { id: "thinking", label: "Thinking", type: "boolean" as const },
    ],
  };
  const first = { slug: "first", name: "First", isCustom: true, capabilities };
  const second = { slug: "second", name: "Second", isCustom: true, capabilities };
  const builtin = { ...first, slug: "builtin", isCustom: false };
  expect(optionSources([first, second], "first")).toEqual([second]);
  expect(optionSources([first, builtin], "first")).toEqual([builtin]);
  expect(
    withCopiedOptions(
      draft({}),
      second,
      ProviderDriverKind.make("api"),
      "anthropic",
    ).descriptors.map((d) => d.id),
  ).toEqual(["thinking"]);
});
