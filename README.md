# Pricing Beacon — Open Agentic Web Cloud & 470+ Live AI Model Rate Registry

Live site (Origin 2): https://pricing-beacon-hub.github.io/
Network URL: `https://pricing-beacon-hub.github.io/pricing_beacon`
Live Origin 3 MCP Server (Streamable HTTP 2025-06-18): `https://pricing-beacon-mcp.vercel.app/mcp`
Companion Caller Workbench (Origin 1): https://lenhihaoseo.github.io/spendlens-desk/

## What It Does
- Publishes verified Cloud compute rate cards (Cloudflare Workers, AWS Lambda Arm64, Vercel Pro) with official source links and deterministic SHA-256 hashes (`public-catalog.json`).
- Syncs live real-time pricing for **470+ AI models** from OpenRouter's public CORS-enabled catalog with zero API key needed.
- Shares 4 read-only bridge actions (`list_providers`, `search_live_models`, `get_rate_card`, `quote_provider_workload`) with `callerOrigins: ["*"]` so any Open Agentic Website can call it safely.

## Verification
```bash
node --test "tests/*.test.mjs"
```

## Privacy & BYOK Notice
Your chat messages and the public rate data read by the assistant are sent only to the LLM provider you select in **AI model settings**.
