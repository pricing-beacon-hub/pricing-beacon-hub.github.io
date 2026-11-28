import {
  CATALOG_METADATA,
  RATE_CARDS,
  RATE_CARD_BY_ID,
  getVerifiedCard,
  getVerifiedCatalog,
  sha256Hex,
} from "./rate-cards.js";
import { estimateWorkloadCost } from "./estimator.js";
import { loadLiveLlmCatalog, resolveLlmModel, searchLiveModels } from "./live-models.js";

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export class BeaconPage {
  constructor() {
    this.categoryFilter = "all";
    this.selectedProviders = [
      "cloudflare_workers",
      "aws_lambda",
      "vercel_pro",
      "openai_gpt4o_mini",
      "anthropic_claude_haiku",
      "google_gemini_flash_lite",
    ];
    this.stateVersion = 0;
    this.latestQuote = null;
    this.latestSnapshot = null;
    this.catalogSha256 = null;
    this.liveFeed = null;
    this.workload = {
      monthlyRequests: 15_000_000,
      avgCpuMs: 8,
      avgWallMs: 180,
      memoryMb: 256,
      monthlyEgressGb: 250,
      monthlyInputTokensM: 30,
      monthlyOutputTokensM: 10,
      cacheHitRatio: 0.25,
      seats: 1,
    };
  }

  providerIds() {
    return RATE_CARDS.map((c) => c.id);
  }

  async init() {
    this.catalogSha256 = await sha256Hex(RATE_CARDS);
    const shaEl = document.querySelector("#catalog-sha");
    if (shaEl) shaEl.textContent = this.catalogSha256.slice(0, 16) + "…";
    const verEl = document.querySelector("#catalog-version");
    if (verEl) verEl.textContent = CATALOG_METADATA.catalogVersion;

    this.bindEvents();
    await this.renderCards();
    await this.runQuote(this.workload);

    // Sync live 470+ OpenRouter public model catalog asynchronously in browser
    const feed = await loadLiveLlmCatalog({ allowLive: true });
    this.liveFeed = feed;
    const badge = document.querySelector("#live-feed-badge");
    if (badge) {
      badge.textContent =
        feed.source === "openrouter-live"
          ? `${feed.totalModels} live models (${feed.toolCapableCount} tool-ready)`
          : `${feed.totalModels} verified baseline models`;
    }
    await this.runLiveSearch({ query: "", excludeFree: true, limit: 8 });
  }

  bindEvents() {
    for (const [id, cat] of [
      ["#filter-all", "all"],
      ["#filter-compute", "compute"],
      ["#filter-llm", "llm"],
    ]) {
      const btn = document.querySelector(id);
      if (btn && btn.addEventListener) {
        btn.addEventListener("click", () => {
          this.setCategoryFilter(cat);
        });
      }
    }

    const searchForm = document.querySelector("#live-search-form");
    if (searchForm?.addEventListener) {
      searchForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const q = document.querySelector("#live-search-query")?.value || "";
        const maxOutRaw = document.querySelector("#live-search-max-out")?.value;
        await this.runLiveSearch({
          query: q,
          maxOutputPerMillionUsd: maxOutRaw ? Number(maxOutRaw) : undefined,
          toolsOnly: true,
          excludeFree: false,
          limit: 10,
        });
      });
    }

    const cheapBtn = document.querySelector("#btn-live-cheapest");
    if (cheapBtn?.addEventListener) {
      cheapBtn.addEventListener("click", async () => {
        const qEl = document.querySelector("#live-search-query");
        if (qEl) qEl.value = "";
        await this.runLiveSearch({ query: "", toolsOnly: true, excludeFree: true, limit: 10 });
      });
    }

    const form = document.querySelector("#quote-form");
    if (form && form.addEventListener) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        await this.runQuote(this.readFormWorkload());
      });
    }

    const exportBtn = document.querySelector("#btn-export-snapshot");
    if (exportBtn && exportBtn.addEventListener) {
      exportBtn.addEventListener("click", async () => {
        await this.exportVerifiedSnapshot({
          label: "Manual Browser Snapshot",
          expectedVersion: this.stateVersion,
        });
      });
    }

    const bindCopy = (btnId, getText) => {
      const btn = document.querySelector(btnId);
      if (!btn?.addEventListener) return;
      btn.addEventListener("click", async () => {
        const orig = btn.textContent;
        try {
          if (navigator?.clipboard?.writeText) {
            await navigator.clipboard.writeText(getText());
          }
          btn.textContent = "Copied ✓";
          setTimeout(() => {
            btn.textContent = orig;
          }, 1600);
        } catch {
          btn.textContent = "Select & Copy";
        }
      });
    };
    bindCopy(
      "#btn-copy-peer-snippet",
      () =>
        document.querySelector("#peer-integration-snippet")?.textContent?.trim() ||
        'allowed_peers: ["https://pricing-beacon-hub.github.io"]\ntools: ["https://pricing-beacon-hub.github.io/pricing_beacon"]'
    );
    bindCopy("#btn-copy-mcp-url", () => "https://pricing-beacon-mcp.vercel.app/mcp");
  }

  readFormWorkload() {
    const val = (id, fallback) => {
      const el = document.querySelector(id);
      const n = el ? Number(el.value) : NaN;
      return Number.isFinite(n) ? n : fallback;
    };
    return {
      monthlyRequests: val("#input-requests", this.workload.monthlyRequests),
      avgCpuMs: val("#input-cpu-ms", this.workload.avgCpuMs),
      avgWallMs: val("#input-wall-ms", this.workload.avgWallMs),
      memoryMb: val("#input-memory-mb", this.workload.memoryMb),
      monthlyEgressGb: val("#input-egress-gb", this.workload.monthlyEgressGb),
      monthlyInputTokensM: val("#input-input-tokens", this.workload.monthlyInputTokensM),
      monthlyOutputTokensM: val("#input-output-tokens", this.workload.monthlyOutputTokensM),
      cacheHitRatio: val("#input-cache-ratio", this.workload.cacheHitRatio),
      seats: 1,
    };
  }

  setCategoryFilter(category) {
    if (!["all", "compute", "llm"].includes(category)) {
      return { ok: false, reason: `Unknown category '${category}'. Use all, compute, or llm.` };
    }
    this.categoryFilter = category;
    for (const [id, cat] of [
      ["#filter-all", "all"],
      ["#filter-compute", "compute"],
      ["#filter-llm", "llm"],
    ]) {
      const btn = document.querySelector(id);
      if (btn?.classList) {
        btn.classList.toggle("active", cat === category);
      }
    }
    void this.renderCards();
    return { ok: true, categoryFilter: this.categoryFilter, stateVersion: this.stateVersion };
  }

  async searchModels(args = {}, options = {}) {
    const allowLive = options.allowLive ?? (typeof window !== "undefined");
    return searchLiveModels(args, { ...options, allowLive });
  }

  async runLiveSearch(args = {}) {
    const res = await this.searchModels(args, { allowLive: true });
    this.renderLiveSearchResults(res);
    return res;
  }

  async listProviders(category = "all", options = {}) {
    if (!["all", "compute", "llm"].includes(category)) {
      return { ok: false, reason: `Invalid category '${category}'. Use all, compute, or llm.` };
    }
    const catalog = await getVerifiedCatalog(category);
    const allowLive = options.allowLive ?? (typeof window !== "undefined");
    const liveFeed = this.liveFeed || (await loadLiveLlmCatalog({ ...options, allowLive }));
    return {
      ok: true,
      ...catalog,
      liveLlmFeed: {
        source: liveFeed.source,
        totalModels: liveFeed.totalModels,
        toolCapableCount: liveFeed.toolCapableCount,
        catalogSha256: liveFeed.catalogSha256,
      },
      pageUrl: document.URL,
      categoryFilter: this.categoryFilter,
      selectedProviders: [...this.selectedProviders],
      stateVersion: this.stateVersion,
      latestSnapshotId: this.latestSnapshot?.snapshotId || null,
    };
  }

  async getRateCard(providerId, options = {}) {
    const allowLive = options.allowLive ?? (typeof window !== "undefined");
    const card = (await getVerifiedCard(providerId)) || (await resolveLlmModel(providerId, { ...options, allowLive }));
    if (!card) {
      return {
        ok: false,
        reason: `Unknown provider '${providerId}'. Use list_providers or search_live_models.`,
        field: "providerId",
      };
    }
    return { ok: true, ...card };
  }

  async quoteWorkload(args = {}, options = {}) {
    const allowLive = options.allowLive ?? (typeof window !== "undefined");
    const computeProviders =
      Array.isArray(args.computeProviders) && args.computeProviders.length
        ? args.computeProviders
        : this.selectedProviders.filter((id) => RATE_CARD_BY_ID[id]?.category === "compute");
    const llmProviders =
      Array.isArray(args.llmProviders) && args.llmProviders.length
        ? args.llmProviders
        : this.selectedProviders.filter((id) => RATE_CARD_BY_ID[id]?.category === "llm");

    const extraCards = {};
    if (llmProviders.some((id) => !RATE_CARD_BY_ID[id])) {
      const feed = this.liveFeed || (await loadLiveLlmCatalog({ ...options, allowLive }));
      for (const m of feed.models) extraCards[m.id] = m;
    }

    const merged = {
      ...this.workload,
      ...args,
      computeProviders: computeProviders.length ? computeProviders : undefined,
      llmProviders: llmProviders.length ? llmProviders : undefined,
    };
    try {
      return await estimateWorkloadCost(merged, extraCards);
    } catch (err) {
      return { ok: false, reason: err.message || "Invalid workload parameters." };
    }
  }

  async runQuote(args = {}) {
    const result = await this.quoteWorkload(args);
    if (result.ok) {
      this.workload = {
        ...this.workload,
        monthlyRequests: args.monthlyRequests ?? this.workload.monthlyRequests,
        avgCpuMs: args.avgCpuMs ?? this.workload.avgCpuMs,
        avgWallMs: args.avgWallMs ?? this.workload.avgWallMs,
        memoryMb: args.memoryMb ?? this.workload.memoryMb,
        monthlyEgressGb: args.monthlyEgressGb ?? this.workload.monthlyEgressGb,
        monthlyInputTokensM: args.monthlyInputTokensM ?? this.workload.monthlyInputTokensM,
        monthlyOutputTokensM: args.monthlyOutputTokensM ?? this.workload.monthlyOutputTokensM,
        cacheHitRatio: args.cacheHitRatio ?? this.workload.cacheHitRatio,
      };
      this.latestQuote = result;
      this.renderQuoteResults(result);
    }
    return result;
  }

  selectComparisonProviders(providerIds) {
    if (!Array.isArray(providerIds) || providerIds.length === 0) {
      return { ok: false, reason: "Provide at least one provider ID to compare.", field: "providerIds" };
    }
    const invalid = providerIds.filter((id) => !RATE_CARD_BY_ID[id]);
    if (invalid.length) {
      return { ok: false, reason: `Unknown baseline provider ID(s): ${invalid.join(", ")}.`, field: "providerIds" };
    }
    this.selectedProviders = [...new Set(providerIds)];
    this.stateVersion += 1;
    this.updateVersionBadge();
    void this.renderCards();
    return {
      ok: true,
      selectedProviders: [...this.selectedProviders],
      stateVersion: this.stateVersion,
    };
  }

  checkSnapshotExport(args = {}) {
    const label = typeof args.label === "string" ? args.label.trim() : "";
    if (!label || label.length > 80) {
      return { ok: false, reason: "Snapshot label must be 1 to 80 characters.", field: "label" };
    }
    if (!Number.isInteger(args.expectedVersion)) {
      return { ok: false, reason: "expectedVersion must be an integer.", field: "expectedVersion" };
    }
    if (args.expectedVersion !== this.stateVersion) {
      return {
        ok: false,
        reason: `State changed (expected v${args.expectedVersion}, current v${this.stateVersion}). Read list_providers again and retry.`,
        field: "expectedVersion",
      };
    }
    if (this.selectedProviders.length === 0) {
      return { ok: false, reason: "Select at least one provider before exporting a snapshot." };
    }
    return {
      ok: true,
      label,
      providerCount: this.selectedProviders.length,
      providersSummary: this.selectedProviders.map((id) => RATE_CARD_BY_ID[id].name).join(", "),
      catalogVersion: CATALOG_METADATA.catalogVersion,
      stateVersion: this.stateVersion,
    };
  }

  async exportVerifiedSnapshot(args = {}) {
    const check = this.checkSnapshotExport(args);
    if (!check.ok) return check;

    const cards = await Promise.all(this.selectedProviders.map((id) => getVerifiedCard(id)));
    const snapshotBody = {
      snapshotId: `PB-${CATALOG_METADATA.catalogVersion.replaceAll(".", "")}-V${this.stateVersion}`,
      label: check.label,
      catalogVersion: CATALOG_METADATA.catalogVersion,
      effectiveDate: CATALOG_METADATA.effectiveDate,
      stateVersion: this.stateVersion,
      providers: cards.map((c) => ({
        id: c.id,
        name: c.name,
        category: c.category,
        sourceUrl: c.sourceUrl,
        sha256: c.sha256,
      })),
    };
    const snapshotSha256 = await sha256Hex(snapshotBody);
    const receipt = { ok: true, ...snapshotBody, snapshotSha256 };
    this.latestSnapshot = receipt;
    this.stateVersion += 1;
    this.updateVersionBadge();
    this.renderSnapshotReceipt(receipt);
    return receipt;
  }

  updateVersionBadge() {
    const el = document.querySelector("#state-version");
    if (el) el.textContent = `v${this.stateVersion}`;
  }

  renderLiveSearchResults(res) {
    const box = document.querySelector("#live-search-results");
    if (!box) return;
    if (!res.models?.length) {
      box.innerHTML = `<p class="muted">No matching live tool-calling models found.</p>`;
      return;
    }
    const rows = res.models
      .map(
        (m) => `<tr>
          <td><strong>${escapeHtml(m.name)}</strong><br><code>${escapeHtml(m.id)}</code></td>
          <td class="price-cell">$${m.pricingPerMillionTokens.inputUsd.toFixed(3)} / 1M</td>
          <td class="price-cell">$${m.pricingPerMillionTokens.outputUsd.toFixed(3)} / 1M</td>
          <td>${m.contextLength ? Math.round(m.contextLength / 1000) + "k ctx" : "—"}</td>
          <td><span class="sha-short">${m.sha256.slice(0, 10)}</span> · <a href="${escapeHtml(m.sourceUrl)}" target="_blank" rel="noopener">Source</a></td>
        </tr>`
      )
      .join("");
    box.innerHTML = `
      <p class="muted">Showing top ${res.models.length} of ${res.matchedCount} matches from <strong>${escapeHtml(res.source)}</strong> (${res.catalogTotalModels} models · sha256:${res.catalogSha256.slice(0, 12)})</p>
      <table>
        <thead><tr><th>Model &amp; ID</th><th>Input / 1M</th><th>Output / 1M</th><th>Context</th><th>Integrity</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  async renderCards() {
    const grid = document.querySelector("#rate-card-grid");
    if (!grid) return;
    const cards =
      this.categoryFilter === "all"
        ? RATE_CARDS
        : RATE_CARDS.filter((c) => c.category === this.categoryFilter);

    const fragments = await Promise.all(
      cards.map(async (c) => {
        const hash = await sha256Hex(c);
        const isSelected = this.selectedProviders.includes(c.id);
        const metricsHtml =
          c.category === "compute"
            ? c.id === "cloudflare_workers"
              ? `<li>Base: <strong>$5.00/mo</strong> (10M req + 30M CPU-ms)</li><li>Overage: $0.30/1M req · $0.02/1M CPU-ms</li><li>Egress: <strong>$0.00/GB</strong></li>`
              : c.id === "aws_lambda"
                ? `<li>Free Tier: <strong>1M req + 400k GB-s/mo</strong></li><li>Arm64: $0.20/1M req · $0.0000133/GB-s</li><li>Egress: $0.09/GB (after 100 GB)</li>`
                : `<li>Base: <strong>$20/seat/mo</strong> (incl. $20 usage credit)</li><li>Bandwidth: 1 TB included · Fluid Compute</li><li>I/O wait CPU: <strong>paused</strong></li>`
            : `<li>Input: <strong>$${c.pricingPerMillionTokens.inputUsd.toFixed(2)}</strong> / 1M tokens</li><li>Cached input: $${c.pricingPerMillionTokens.cachedInputUsd.toFixed(3)} / 1M</li><li>Output: <strong>$${c.pricingPerMillionTokens.outputUsd.toFixed(2)}</strong> / 1M tokens</li>`;

        return `<article class="rate-card${isSelected ? " selected" : ""}">
          <div class="rate-card-top">
            <span class="cat-pill ${c.category}">${c.category === "compute" ? "Compute" : "LLM API"}</span>
            <span class="sha-short" title="${hash}">sha256:${hash.slice(0, 10)}</span>
          </div>
          <h3>${escapeHtml(c.name)}</h3>
          <p class="rate-summary">${escapeHtml(c.billingModel)}</p>
          <ul class="rate-metrics">${metricsHtml}</ul>
          <div class="rate-footer">
            <span>Effective ${escapeHtml(c.effectiveDate)}</span>
            <a href="${escapeHtml(c.sourceUrl)}" target="_blank" rel="noopener">Official source →</a>
          </div>
        </article>`;
      })
    );
    grid.innerHTML = fragments.join("");
  }

  renderQuoteResults(result) {
    const box = document.querySelector("#quote-results");
    if (!box) return;
    const rows = [...result.computeQuotes, ...result.llmQuotes]
      .map(
        (q) => `<tr>
          <td><strong>${escapeHtml(q.providerName)}</strong><br><small class="muted">${escapeHtml(q.planApplied)}</small></td>
          <td class="price-cell">$${q.monthlyTotalUsd.toFixed(2)}/mo</td>
          <td><a href="${escapeHtml(q.sourceUrl)}" target="_blank" rel="noopener">Source</a></td>
        </tr>`
      )
      .join("");
    box.innerHTML = `
      <p><strong>Lowest verified combination:</strong> <code>${escapeHtml(result.lowestCombination.computeProvider)}</code> + <code>${escapeHtml(result.lowestCombination.llmProvider)}</code> = <strong>$${result.lowestCombination.monthlyTotalUsd.toFixed(2)}/mo</strong> <span class="sha-short">(quote sha256:${result.quoteSha256.slice(0, 12)})</span></p>
      <table>
        <thead><tr><th>Provider &amp; Plan</th><th>Est. Monthly Cost</th><th>Verification</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  renderSnapshotReceipt(receipt) {
    const box = document.querySelector("#snapshot-receipt");
    if (!box) return;
    box.hidden = false;
    box.innerHTML = `
      <strong>Verified Rate-Card Snapshot Locked: ${escapeHtml(receipt.snapshotId)}</strong>
      <div class="sha-short">SHA-256: ${escapeHtml(receipt.snapshotSha256)}</div>
      <pre>${escapeHtml(JSON.stringify(receipt, null, 2))}</pre>`;
  }
}

export class App {
  static page = new BeaconPage();
}

if (typeof window !== "undefined") {
  void App.page.init();
}
