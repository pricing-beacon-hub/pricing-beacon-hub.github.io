// Registers Pricing Beacon's local website actions (v2 with 470+ live model search).
import { App } from "./js/beacon-page.js";
import { RATE_CARDS } from "./js/rate-cards.js";

const ALL_BASELINE_IDS = RATE_CARDS.map((c) => c.id);
const COMPUTE_IDS = RATE_CARDS.filter((c) => c.category === "compute").map((c) => c.id);

class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.listProvidersAction());
    actions.register(SiteActions.searchLiveModelsAction());
    actions.register(SiteActions.getRateCardAction());
    actions.register(SiteActions.quoteWorkloadAction());
    actions.register(SiteActions.selectComparisonProvidersAction());
    actions.register(SiteActions.exportVerifiedSnapshotAction());
  }

  static listProvidersAction() {
    return {
      name: "list_providers",
      description:
        "Read all verified baseline Cloud compute and flagship LLM providers in Pricing Beacon, their official URLs, catalog SHA-256 hash, live OpenRouter model count, selected comparison providers, and stateVersion. Call before locking a snapshot.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          category: { type: "string", enum: ["all", "compute", "llm"] },
        },
      },
      execute: (args) => App.page.listProviders(args?.category || "all"),
    };
  }

  static searchLiveModelsAction() {
    return {
      name: "search_live_models",
      description:
        "Search 470+ live OpenRouter AI models by keyword, tool-calling support, and max input/output USD per 1M tokens. Ranked cheapest first with SHA-256 hashes. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          query: { type: "string", maxLength: 80, description: "Vendor or model keyword (e.g. claude, gemini, deepseek, qwen)." },
          toolsOnly: { type: "boolean", description: "Only tool-calling models (default true)." },
          excludeFree: { type: "boolean", description: "Exclude $0 free variants (default false)." },
          maxInputPerMillionUsd: { type: "number", minimum: 0 },
          maxOutputPerMillionUsd: { type: "number", minimum: 0 },
          limit: { type: "integer", minimum: 1, maximum: 20 },
        },
      },
      execute: (args) => App.page.searchModels(args || {}),
    };
  }

  static getRateCardAction() {
    return {
      name: "get_rate_card",
      description:
        "Read the full verified rate card, unit prices, source URL, and SHA-256 digest for any baseline Cloud/LLM provider OR any live OpenRouter model ID from website_search_live_models.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["providerId"],
        properties: {
          providerId: {
            type: "string",
            minLength: 1,
            maxLength: 120,
            description: "Baseline providerId or live OpenRouter model ID (e.g. anthropic/claude-haiku-5.5).",
          },
        },
      },
      execute: (args) => App.page.getRateCard(args.providerId),
    };
  }

  static quoteWorkloadAction() {
    return {
      name: "quote_provider_workload",
      description:
        "Deterministically compute and rank monthly USD quotes across compute providers and baseline or live OpenRouter LLM models for a workload profile. Returns breakdowns, official URLs, lowest combination, and SHA-256 quote hash.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          computeProviders: { type: "array", items: { type: "string", enum: COMPUTE_IDS } },
          llmProviders: { type: "array", items: { type: "string", minLength: 1, maxLength: 120 } },
          monthlyRequests: { type: "number", minimum: 0, maximum: 5_000_000_000 },
          avgCpuMs: { type: "number", minimum: 0.1, maximum: 300_000 },
          avgWallMs: { type: "number", minimum: 0.1, maximum: 900_000 },
          memoryMb: { type: "number", minimum: 128, maximum: 10_240 },
          monthlyEgressGb: { type: "number", minimum: 0, maximum: 1_000_000 },
          monthlyInputTokensM: { type: "number", minimum: 0, maximum: 1_000_000 },
          monthlyOutputTokensM: { type: "number", minimum: 0, maximum: 1_000_000 },
          cacheHitRatio: { type: "number", minimum: 0, maximum: 1 },
          seats: { type: "integer", minimum: 1, maximum: 500 },
        },
      },
      execute: (args) => App.page.quoteWorkload(args || {}),
    };
  }

  static selectComparisonProvidersAction() {
    return {
      name: "select_comparison_providers",
      description:
        "Update which baseline providers are highlighted for comparison on this page. Reversible. Returns updated selectedProviders and new stateVersion.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["providerIds"],
        properties: {
          providerIds: { type: "array", minItems: 1, items: { type: "string", enum: ALL_BASELINE_IDS } },
        },
      },
      execute: (args) => App.page.selectComparisonProviders(args.providerIds),
    };
  }

  static exportVerifiedSnapshotAction() {
    return {
      name: "export_verified_rate_snapshot",
      description:
        "Lock and export a SHA-256 verified rate-card snapshot receipt for the selected providers on this page. First call website_list_providers in the same turn for stateVersion. Browser asks visitor to confirm.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["label", "expectedVersion"],
        properties: {
          label: { type: "string", minLength: 1, maxLength: 80 },
          expectedVersion: { type: "integer", minimum: 0 },
        },
      },
      execute: (args) => App.page.exportVerifiedSnapshot(args),
    };
  }
}

export const registerActions = SiteActions.registerActions;
