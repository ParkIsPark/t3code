import type { ApiProviderPreset } from "@t3tools/contracts/apiProvider";

export const API_PRESETS = {
  openai: {
    baseUrl: "https://api.openai.com/v1",
    billingUrl: "https://platform.openai.com/settings/organization/billing/overview",
    probeModel: "text-embedding-3-small",
    models: ["gpt-4o-mini"],
  },
  anthropic: {
    baseUrl: "https://api.anthropic.com",
    billingUrl: "https://platform.claude.com/spending/billing",
    probeModel: "claude-haiku-4-5",
    models: ["claude-haiku-4-5"],
  },
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com",
    billingUrl: "https://aistudio.google.com/usage",
    probeModel: "gemini-2.5-flash-lite",
    models: ["gemini-2.5-flash-lite"],
  },
} satisfies Record<
  ApiProviderPreset,
  { baseUrl: string; billingUrl: string; probeModel: string; models: readonly string[] }
>;
