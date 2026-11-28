// Public read-only actions shared by Pricing Beacon (v2) with any Open Agentic Website via its action bridge.
// Runs in a hidden iframe on Pricing Beacon's origin without loading page DOM state.
import { RATE_CARDS, RATE_CARD_BY_ID, getVerifiedCard, getVerifiedCatalog } from "../js/rate-cards.js";
import { estimateWorkloadCost } from "../js/estimator.js";
import { loadLiveLlmCatalog, resolveLlmModel, searchLiveModels } from "../js/live-models.js";

const COMPUTE_IDS = RATE_CARDS.filter((c) => c.category === "compute").map((c) => c.id);

class BridgeActions {
  // Public pricing lookups return strictly public vendor rate cards & live OpenRouter catalog data,
  // explicitly approved by the site owner for universal Open Agentic Web discovery.
  static EVERY_SITE = ["*"];

  static registerActions(actions) {
    actions.register(BridgeActions.listProvidersAction());
    actions.register(BridgeActions.searchLiveModelsAction());
    actions.register(BridgeActions.getRateCardAction());
    actions.register(BridgeActions.quoteWorkloadAction());
  }

  static listProvidersAction() {
    return {
      name: "list_providers",
      description:
        "Read all verified public Cloud compute and flagship LLM providers in Pricing Beacon plus the live OpenRouter model count and SHA-256 digests. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          category: { type: "string", enum: ["all", "compute", "llm"] },
        },
      },
      execute: async (args) => {
        const category = args?.category || "all";
        if (!["all", "compute", "llm"].includes(category)) {
          return { ok: false, reason: `Invalid category '${category}'. Use all, compute, or llm.` };
        }
        const catalog = await getVerifiedCatalog(category);
        const liveFeed = await loadLiveLlmCatalog({ allowLive: typeof window !== "undefined" });
        return {
          ok: true,
          ...catalog,
          liveLlmFeed: {
            source: liveFeed.source,
            totalModels: liveFeed.totalModels,
            toolCapableCount: liveFeed.toolCapableCount,
            catalogSha256: liveFeed.catalogSha256,
          },
        };
      },
    };
  }

  static searchLiveModelsAction() {
    return {
      name: "search_live_models",
      description:
        "Search 470+ live OpenRouter AI models by keyword, tool-calling support, and max input/output USD per 1M tokens. Ranked cheapest first with SHA-256 hashes. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          query: { type: "string", maxLength: 80 },
          toolsOnly: { type: "boolean" },
          excludeFree: { type: "boolean" },
          maxInputPerMillionUsd: { type: "number", minimum: 0 },
          maxOutputPerMillionUsd: { type: "number", minimum: 0 },
          limit: { type: "integer", minimum: 1, maximum: 20 },
        },
      },
      execute: (args) => searchLiveModels(args || {}, { allowLive: typeof window !== "undefined" }),
    };
  }

  static getRateCardAction() {
    return {
      name: "get_rate_card",
      description:
        "Read the full verified public rate card, unit prices, source URL, and SHA-256 digest for any Cloud provider or live OpenRouter model ID. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["providerId"],
        properties: {
          providerId: { type: "string", minLength: 1, maxLength: 120 },
        },
      },
      execute: async (args) => {
        const card =
          (await getVerifiedCard(args?.providerId)) ||
          (await resolveLlmModel(args?.providerId, { allowLive: typeof window !== "undefined" }));
        if (!card) return { ok: false, reason: `Unknown provider '${args?.providerId}'.` };
        return { ok: true, ...card };
      },
    };
  }

  static quoteWorkloadAction() {
    return {
      name: "quote_provider_workload",
      description:
        "Deterministically compute and rank monthly USD quotes across compute providers and verified or live OpenRouter LLM models. Returns itemized line items, official source URLs, and a SHA-256 quote hash. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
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
      execute: async (args) => {
        try {
          const extraCards = {};
          if (Array.isArray(args?.llmProviders) && args.llmProviders.some((id) => !RATE_CARD_BY_ID[id])) {
            const feed = await loadLiveLlmCatalog({ allowLive: typeof window !== "undefined" });
            for (const m of feed.models) extraCards[m.id] = m;
          }
          return await estimateWorkloadCost(args || {}, extraCards);
        } catch (err) {
          return { ok: false, reason: err.message || "Invalid workload parameters." };
        }
      },
    };
  }
}

export const registerActions = BridgeActions.registerActions;
