import type { ApiProviderPreset } from "@t3tools/contracts/apiProvider";
import type {
  CustomModelSetting,
  ModelCapabilities,
  ProviderOptionDescriptor,
} from "@t3tools/contracts/model";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import {
  codexModelFamily,
  selectableProviderOptionChoices,
  toCustomModelSetting,
} from "@t3tools/shared/model";
import { BUNDLED_CLAUDE_MODEL_CATALOG } from "../ClaudeModelCatalog.ts";
import type { ApiModelEntry } from "./apiModels.ts";

const REASONING_LEVELS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium", isDefault: true },
  { id: "high", label: "High" },
];

const CODEX_CAPABILITIES: ModelCapabilities = {
  optionDescriptors: [
    {
      type: "select",
      id: "reasoningEffort",
      label: "Reasoning",
      options: [...REASONING_LEVELS, { id: "xhigh", label: "Extra High" }],
      currentValue: "medium",
    },
    {
      type: "select",
      id: "serviceTier",
      label: "Speed",
      options: [
        { id: "default", label: "Standard", isDefault: true },
        { id: "fast", label: "Fast" },
      ],
      currentValue: "default",
    },
  ],
};

const GEMINI_CAPABILITIES: ModelCapabilities = {
  optionDescriptors: [
    {
      type: "select",
      id: "thought_level",
      label: "Thinking",
      role: "reasoning",
      options: REASONING_LEVELS,
      currentValue: "medium",
    },
  ],
};

function sanitizeCapabilitiesForCustomModel(
  capabilities: ModelCapabilities | null | undefined,
  preset: ApiProviderPreset,
): ModelCapabilities | null {
  const optionDescriptors: ProviderOptionDescriptor[] = [];
  for (const descriptor of capabilities?.optionDescriptors ?? []) {
    // Custom Claude entries have no runtime mapping for context window suffixes.
    if (preset === "anthropic" && descriptor.id === "contextWindow") continue;
    if (descriptor.type === "boolean") {
      optionDescriptors.push(descriptor);
      continue;
    }
    const { promptInjectedValues, currentValue, ...rest } = descriptor;
    const options = selectableProviderOptionChoices(descriptor);
    if (options.length === 0) continue;
    const selected =
      currentValue && promptInjectedValues?.includes(currentValue)
        ? options.find((option) => option.isDefault)?.id
        : currentValue;
    optionDescriptors.push({ ...rest, options, ...(selected ? { currentValue: selected } : {}) });
  }
  return optionDescriptors.length > 0 ? { optionDescriptors } : null;
}

function withoutDate(slug: string) {
  return slug.replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/, "");
}

export function resolveApiModelCapabilities(
  preset: ApiProviderPreset,
  slug: string,
  referenceModels: ReadonlyArray<ServerProviderModel> = [],
): ModelCapabilities | null {
  const base = withoutDate(slug);
  const findReference = (matches: (candidate: string) => boolean) =>
    referenceModels.find(
      (model) => model.capabilities?.optionDescriptors?.length && matches(model.slug),
    )?.capabilities;
  const reference =
    findReference((candidate) => candidate === slug) ??
    findReference((candidate) => withoutDate(candidate) === base);
  if (reference) return sanitizeCapabilitiesForCustomModel(reference, preset);

  if (preset === "anthropic") {
    const family = /^claude-(?:fable|opus|sonnet|haiku)-/.exec(base)?.[0];
    const catalog = BUNDLED_CLAUDE_MODEL_CATALOG.models;
    const match =
      catalog.find(({ model }) => model.slug === slug || model.aliases?.includes(slug)) ??
      catalog.find(
        ({ model }) => withoutDate(model.slug) === base || model.aliases?.includes(base),
      ) ??
      (family ? catalog.find(({ model }) => model.slug.startsWith(family)) : undefined);
    return sanitizeCapabilitiesForCustomModel(match?.model.capabilities, preset);
  }

  if (preset === "openai") {
    const family = codexModelFamily(base);
    const match = findReference((candidate) => codexModelFamily(withoutDate(candidate)) === family);
    if (match) return sanitizeCapabilitiesForCustomModel(match, preset);
    return /^(gpt-[5-9]|o[134](-|$)|codex-)/i.test(slug) ? CODEX_CAPABILITIES : null;
  }

  const family = base.replace(/-(high|medium|low)$/, "");
  const match = findReference(
    (candidate) => withoutDate(candidate).replace(/-(high|medium|low)$/, "") === family,
  );
  if (match) return sanitizeCapabilitiesForCustomModel(match, preset);
  return /^gemini-(2\.5|[3-9])/i.test(slug) ? GEMINI_CAPABILITIES : null;
}

export function mergeFetchedApiCustomModels(input: {
  readonly existingCustomModels: ReadonlyArray<CustomModelSetting>;
  readonly fetchedModels: ReadonlyArray<ApiModelEntry>;
  readonly resolveCapabilities: (slug: string) => ModelCapabilities | null;
}): ReadonlyArray<CustomModelSetting> {
  const merged = [...input.existingCustomModels];
  const seen = new Set(
    merged.map((model) => (typeof model === "string" ? model : model.slug).trim()),
  );
  for (const model of input.fetchedModels) {
    const slug = model.slug.trim();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    merged.push(
      toCustomModelSetting({
        slug,
        name: model.name.trim() || slug,
        capabilities: input.resolveCapabilities(slug),
      }),
    );
  }
  return merged;
}
