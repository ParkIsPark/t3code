import type { ServerProviderModel } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";
import {
  mergeFetchedApiCustomModels,
  resolveApiModelCapabilities,
} from "./apiModelCapabilities.ts";

function reference(slug: string, id: string): ServerProviderModel {
  return {
    slug,
    name: slug,
    isCustom: false,
    capabilities: { optionDescriptors: [{ id, type: "boolean", label: id }] },
  };
}

describe("resolveApiModelCapabilities", () => {
  it("prefers usable exact then undated slugs over Codex family matches", () => {
    const family = reference("openai.gpt-5-test", "family");
    const base = reference("gpt-5-test", "base");
    const dated = reference("gpt-5-test-2026-12-01", "dated");
    const models = [family, base, dated];
    expect(resolveApiModelCapabilities("openai", dated.slug, models)).toEqual(dated.capabilities);
    expect(resolveApiModelCapabilities("openai", "gpt-5-test-20261202", models)).toEqual(
      base.capabilities,
    );
    expect(
      resolveApiModelCapabilities("openai", base.slug, [
        { ...base, capabilities: { optionDescriptors: [] } },
        family,
      ]),
    ).toEqual(family.capabilities);
  });

  it("removes Claude runtime-only options without mutating the source catalog", () => {
    const model: ServerProviderModel = {
      ...reference("claude-test", "effort"),
      capabilities: {
        optionDescriptors: [
          { type: "boolean", id: "contextWindow", label: "Context" },
          {
            type: "select",
            id: "effort",
            label: "Effort",
            promptInjectedValues: ["ultrathink"],
            currentValue: "ultrathink",
            options: [
              { id: "high", label: "High", isDefault: true },
              { id: "ultrathink", label: "Ultrathink" },
            ],
          },
        ],
      },
    };
    expect(resolveApiModelCapabilities("anthropic", model.slug, [model])).toEqual({
      optionDescriptors: [
        {
          type: "select",
          id: "effort",
          label: "Effort",
          options: [{ id: "high", label: "High", isDefault: true }],
          currentValue: "high",
        },
      ],
    });
    expect(model.capabilities?.optionDescriptors?.[1]).toHaveProperty("promptInjectedValues");
    expect(
      resolveApiModelCapabilities("anthropic", model.slug, [
        reference(model.slug, "contextWindow"),
      ]),
    ).toBeNull();
  });

  it("uses bundled Claude aliases and family defaults when no provider is available", () => {
    const opus = resolveApiModelCapabilities("anthropic", "opus");
    expect(opus?.optionDescriptors?.some((descriptor) => descriptor.id === "effort")).toBe(true);
    expect(resolveApiModelCapabilities("anthropic", "claude-opus-future")).toEqual(opus);
    expect(resolveApiModelCapabilities("anthropic", "claude-haiku-4-5-20260101")).toEqual(
      resolveApiModelCapabilities("anthropic", "haiku-4.5"),
    );
    expect(resolveApiModelCapabilities("anthropic", "custom-router")).toBeNull();
  });

  it("uses Antigravity thinking variants before falling back to standard controls", () => {
    const model = reference("gemini-3-test-high", "custom-thinking");
    expect(resolveApiModelCapabilities("gemini", "gemini-3-test", [model])).toEqual(
      model.capabilities,
    );
    expect(
      resolveApiModelCapabilities("gemini", "gemini-2.5-pro")?.optionDescriptors,
    ).toMatchObject([{ id: "thought_level", role: "reasoning", currentValue: "medium" }]);
    expect(resolveApiModelCapabilities("gemini", "gemini-2.0-flash")).toBeNull();
    expect(resolveApiModelCapabilities("openai", "o3-mini")?.optionDescriptors).toMatchObject([
      { id: "reasoningEffort", currentValue: "medium" },
      { id: "serviceTier", currentValue: "default" },
    ]);
    expect(resolveApiModelCapabilities("openai", "gpt-4o-mini")).toBeNull();
  });
});

it("preserves edited and legacy entries and appends only unseen trimmed slugs", () => {
  const existingCustomModels = [
    " gpt-5-test ",
    { slug: "gpt-5-edit", name: "My model", capabilities: { optionDescriptors: [] } },
    "offline",
  ];
  const fetchedModels = [
    { slug: "gpt-5-edit", name: "Remote" },
    { slug: "gpt-5-test", name: "Remote" },
    { slug: " gpt-5-new ", name: "New" },
    { slug: "gpt-5-new", name: "Duplicate" },
  ];
  const capabilities = resolveApiModelCapabilities("openai", "gpt-5-new");
  const merged = mergeFetchedApiCustomModels({
    existingCustomModels,
    fetchedModels,
    resolveCapabilities: () => capabilities,
  });
  expect(merged).toEqual([
    ...existingCustomModels,
    { slug: "gpt-5-new", name: "New", capabilities },
  ]);
});
