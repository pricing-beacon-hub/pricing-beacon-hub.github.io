// Automated integration tests for Pricing Beacon v2 (Origin 2 — Open Agentic Web MVP 0.3).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ActionRegistry } from "../runtime/actions.js";
import { AgentNetwork, validateNetwork } from "../runtime/kernel.js";
import { buildToolTable, runAgent } from "../runtime/runner.js";
import { TraceBus } from "../runtime/trace.js";
import { StubDocument } from "./stub_document.mjs";
import { StubOption } from "./stub_option.mjs";
import { ScriptedModel } from "./scripted_model.mjs";

const NETWORK_NAME = "pricing_beacon";
const BASE = "http://localhost:8081";
const CALL_BUDGET = 16000;

globalThis.document = StubDocument.fromHtml(
  await readFile(new URL("../index.html", import.meta.url), "utf8"),
  `${BASE}/`
);
globalThis.Option = StubOption;

const { registerActions } = await import("../site-actions.js");
const { registerActions: registerBridgeActions } = await import("../bridge/bridge-actions.js");
const { AssistantMount } = await import("../site.js");

async function load() {
  const config = JSON.parse(
    await readFile(new URL(`../${NETWORK_NAME}.network.json`, import.meta.url), "utf8")
  );
  const manifest = JSON.parse(
    await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8")
  );
  return { config, manifest, network: new AgentNetwork(config, NETWORK_NAME) };
}

function scope() {
  return { base: BASE, network: NETWORK_NAME };
}

async function createRegistry() {
  const registry = new ActionRegistry();
  await registerActions({ register: registry.register.bind(registry, scope()) });
  return registry;
}

function makeContext(loaded, registry, model, confirm, extras = {}) {
  return {
    network: loaded.network,
    manifest: loaded.manifest,
    actions: registry,
    baseOrigin: BASE,
    displayOrigin: new URL(BASE).host,
    trace: new TraceBus(),
    isTop: true,
    frontMan: loaded.network.findFrontMan(),
    history: [],
    llm: model,
    confirmWebsiteActions: confirm,
    requestConsent: async () => "decline",
    ...extras,
  };
}

test("network passes runtime validation, keeps closed peer policy, and stays under call budget", async () => {
  const loaded = await load();
  assert.deepEqual(validateNetwork(loaded.network).errors, []);
  assert.equal(loaded.network.findFrontMan(), "pricing_librarian");
  assert.equal(loaded.manifest.peer_policy.mode, "closed");

  const registry = await createRegistry();
  const ctx = makeContext(loaded, registry, new ScriptedModel([]), async () => true);
  const spec = loaded.network.getAgentSpec("pricing_librarian");
  const table = await buildToolTable(ctx, spec, [], null);

  for (const name of [
    "website_list_providers",
    "website_search_live_models",
    "website_get_rate_card",
    "website_quote_provider_workload",
    "website_select_comparison_providers",
    "website_export_verified_rate_snapshot",
  ]) {
    assert.ok(table.toolByName.has(name), `Missing expected tool ${name}`);
  }

  const totalChars =
    JSON.stringify(spec.instructions || "").length + JSON.stringify(table.defs || []).length;
  assert.ok(totalChars <= CALL_BUDGET, `Call payload ${totalChars} exceeds budget ${CALL_BUDGET}`);
});

test("read actions including search_live_models return verified SHA-256 data and deterministic quotes", async () => {
  const registry = await createRegistry();
  const cat = registry.catalog(scope());
  const byName = Object.fromEntries(cat.map((c) => [c.name, c.ref]));

  const [listRec] = await registry.execute(
    registry.prepare({ kind: "action", action: byName.list_providers, arguments: { category: "all" } }),
    async () => true,
    "t1"
  );
  assert.equal(listRec.result.ok, true);
  assert.equal(listRec.result.providerCount, 8);
  assert.match(listRec.result.catalogSha256, /^[0-9a-f]{64}$/);

  const [searchRec] = await registry.execute(
    registry.prepare({ kind: "action", action: byName.search_live_models, arguments: { query: "claude", toolsOnly: true } }),
    async () => true,
    "t-search"
  );
  assert.equal(searchRec.result.ok, true);
  assert.ok(searchRec.result.models.length >= 1);
  assert.match(searchRec.result.models[0].sha256, /^[0-9a-f]{64}$/);

  const [quoteRec] = await registry.execute(
    registry.prepare({
      kind: "action",
      action: byName.quote_provider_workload,
      arguments: { monthlyRequests: 15_000_000, avgCpuMs: 8, avgWallMs: 180, memoryMb: 256, monthlyEgressGb: 250 },
    }),
    async () => true,
    "t3"
  );
  assert.equal(quoteRec.result.ok, true);
  assert.equal(quoteRec.result.lowestCombination.computeProvider, "cloudflare_workers");
  assert.match(quoteRec.result.quoteSha256, /^[0-9a-f]{64}$/);
});

test("write action bumps stateVersion; irreversible snapshot requires confirmation and rejects stale version", async () => {
  const loaded = await load();
  const registry = await createRegistry();
  const cat = registry.catalog(scope());
  const byName = Object.fromEntries(cat.map((c) => [c.name, c.ref]));

  const [writeRec] = await registry.execute(
    registry.prepare({
      kind: "action",
      action: byName.select_comparison_providers,
      arguments: { providerIds: ["cloudflare_workers", "aws_lambda", "anthropic_claude_haiku"] },
    }),
    async () => true,
    "t-write"
  );
  const currentVersion = writeRec.result.stateVersion;
  assert.ok(currentVersion >= 1);

  const staleDialog = AssistantMount.dialogContent({
    action: "export_verified_rate_snapshot",
    origin: BASE,
    effect: "irreversible",
    arguments: { label: "Stale Snapshot", expectedVersion: currentVersion - 1 },
  });
  assert.ok(staleDialog.refusal);

  const approveModel = new ScriptedModel([
    {
      tool: "website_export_verified_rate_snapshot",
      arguments: { label: "Q1 2027 Edge Stack", expectedVersion: currentVersion },
    },
    { text: "Locked snapshot successfully." },
  ]);
  await runAgent(makeContext(loaded, registry, approveModel, async () => true), "pricing_librarian", "Lock now", null);

  const [afterRec] = await registry.execute(
    registry.prepare({ kind: "action", action: byName.list_providers, arguments: {} }),
    async () => true,
    "t-after"
  );
  assert.equal(afterRec.result.stateVersion, currentVersion + 1);
});

test("bridge shares only the 4 public read-only actions with callerOrigins=['*'] and needs no page DOM", async () => {
  const bridgeRegistry = new ActionRegistry();
  await registerBridgeActions({
    register: bridgeRegistry.register.bind(bridgeRegistry, scope()),
  });
  const catalog = bridgeRegistry.catalog(scope());
  const names = catalog.map((e) => e.name).sort();
  assert.deepEqual(names, ["get_rate_card", "list_providers", "quote_provider_workload", "search_live_models"]);

  for (const entry of catalog) {
    const full = bridgeRegistry.entries.get(entry.ref);
    assert.equal(entry.effect, "read");
    assert.equal(entry.availability, "bridge");
    assert.deepEqual(full.callerOrigins, ["*"]);
  }
});

test("Origin 3 MCP server asks consent before discovery and attaches mcp_* tools when approved", async () => {
  const loaded = await load();
  const registry = await createRegistry();
  const spec = loaded.network.getAgentSpec("pricing_librarian");
  let consentPeer = null;
  const ctx = makeContext(loaded, registry, new ScriptedModel([]), async () => true, {
    requestConsent: async (info) => {
      consentPeer = info.peerOrigin;
      return "allow";
    },
    resolveMcp: async () => ({
      url: "https://pricing-beacon-mcp.vercel.app/mcp",
      listTools: async () => [
        { name: "list_verified_providers", description: "List providers", inputSchema: { type: "object" } },
        { name: "search_live_models", description: "Search live models", inputSchema: { type: "object" } },
        { name: "get_provider_pricing", description: "Get card", inputSchema: { type: "object" } },
        { name: "estimate_workload_cost", description: "Estimate", inputSchema: { type: "object" } },
      ],
    }),
  });
  const table = await buildToolTable(ctx, spec, [], null);
  assert.equal(consentPeer, "pricing-beacon-mcp.vercel.app");
  assert.ok(table.toolByName.has("mcp_search_live_models"));
  assert.ok(table.toolByName.has("mcp_estimate_workload_cost"));
});
