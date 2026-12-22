<div align="center">

# elpis-observe

**Follow an Agent run from plan to final answer. No knowledge base required.**

A lightweight, self-hosted observability platform for Agent and RAG traces produced by [`@fsiaonma/elpis`](https://github.com/fsiaonma/elpis) and `elpis-rag`.<br />
Store everything in a single SQLite file and inspect every span, latency, retrieval hit, document chunk, token, and cost in your browser.

[![Node.js](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![NestJS](https://img.shields.io/badge/NestJS-12-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com/)
[![Vue 3](https://img.shields.io/badge/Vue-3.5-4FC08D?logo=vue.js&logoColor=white)](https://vuejs.org/)
[![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Deploy Site & Demo](https://github.com/fsiaonma/elpis-observe/actions/workflows/pages.yml/badge.svg)](https://github.com/fsiaonma/elpis-observe/actions/workflows/pages.yml)

[Live Demo](https://fsiaonma.github.io/elpis-observe/demo/) · [Website](https://fsiaonma.github.io/elpis-observe/) · [Quick Start](#quick-start) · [API Reference](#api-reference) · [Issues](https://github.com/fsiaonma/elpis-observe/issues)

**English** · [简体中文](./README.zh-CN.md)

</div>

---

## Why elpis-observe?

An Agent can return “shipped” even when `lookup_order` threw an exception. Observe shows both facts. Search by `runId`, follow delegations and inspect failed attempts before preparing a regression case. **Observe explains the run; Eval judges the task.** Any application can produce the supported JSON format. No runtime dependency on Elpis, model key, SDK or Eval service is required.

| Principle | Behavior |
| --- | --- |
| **Verbatim records** | Raw payloads are stored untouched in SQLite with SHA-256 content hashes and idempotent import (keyed by project + Trace ID). Download original JSON from any trace detail page. |
| **Timing evidence** | Elpis 2.2 intervals can be 0 ms. Distinguish recorded, estimated (`~`), ambiguous and unavailable durations. |
| **Explicit costs** | Zero built-in prices. Configure per-1M token rates in Settings. Unpriced usage displays as **Unknown** (never `0`); partial pricing shows `≥ amount`; default-model estimates are tagged `est.`. |
| **Local-first** | No accounts, no login, no external database, and no outbound telemetry. Binds to `127.0.0.1:8082` by default in both Node.js and Docker Compose. |

## Features

- **Trace Detail** — Interactive execution tree and timeline waterfall. Inspect inputs, outputs, errors, tokens, and retrieved document hits. Delegated Agent child runs (`delegation`) link automatically to their parent regardless of upload order.
- **Overview & Analytics** — Live aggregation over root traces: request volume, success rate, P50/P95/P99 latency, latency attribution, retrieval score distribution, token usage & cost, breakdowns by model and span category, slowest requests, top errors, and timezone-aligned time buckets.
- **Documents & Chunks** — Inspect `elpis-rag` indexing status, chunk length distribution (min/max/P50/P95 and histogram), retrieval hit coverage, and dirty-chunk samples containing control characters (such as PDF parsing artifacts).
- **Compare Knowledge Bases** — Compare multiple knowledge bases side by side with highlighted configuration diffs, latency charts, Top-1 score, zero-hit rate, and chunk coverage.
- **Upload & Local Sync** — Drag and drop `.json` / `.jsonl` files or entire folders with per-file reports, auto-route traces by `knowledgeBaseId`, or trigger a one-click read-only sync against a local `elpis-rag/data` directory.
- **Traces & Settings** — Search, filter, sort, and paginate traces (with an optional toggle to include delegated child runs). Configure `USD` / `CNY` currency, per-model pricing, project default model, and manual data purge.
- **Bilingual UI** — Built-in English (default) and Simplified Chinese interface switcher.

## Live Demo

Try the interactive preview in your browser—no backend required:

**[https://fsiaonma.github.io/elpis-observe/demo/](https://fsiaonma.github.io/elpis-observe/demo/)**

The static build uses synthetic records only. Built-in Agent applications and Eval previews are read-only. Try simulated import in a new demo application. RAG edits and price changes are in memory and reset on refresh. No visitor files, local directories or live API. The public links above point to the last published version, not necessarily this checkout.

## Quick Start

### Node.js

Requires **Node.js 20+** (developed on Node.js 22).

```bash
git clone https://github.com/fsiaonma/elpis-observe.git
cd elpis-observe
npm install
npm run build
npm start          # http://127.0.0.1:8082
```

Open `http://127.0.0.1:8082/projects`. An application is an existing project, not an Agent name. For separate environments create separate applications. Existing `/kbs`, `/kb/:id/*`, `/p/:id/*` and `/compare` links still work.

### First run

1. **Agent:** select **New application**, enter `orders`, then **Import → Agent traces → Elpis 2.2 intervals**. Save this synthetic example as `order.json` and import it:

```json
{"runId":"order-root","agentName":"orders","createdAt":"2026-12-01T08:00:00Z","input":"Track sample order","output":"已发货","steps":[{"type":"plan","startedAt":1796112000000,"endedAt":1796112000020,"model":"qa-model","usage":{"inputTokens":100,"outputTokens":20,"totalTokens":120}},{"type":"tool","name":"lookup_order","source":"mcp","startedAt":1796112000022,"endedAt":1796112000022,"error":{"code":"TOOL_ERROR","message":"Synthetic timeout"}}]}
```

2. Select **All** time, then open the failed-step card and `order-root`. Expect one root, an output, one failed call, a measured 0 ms tool and 120 tokens. Import the same ID in another application to keep it isolated. For the larger three-level example run `sh sdd/part2-agent-observability/qa.sh node sdd/part2-agent-observability/vectors.mjs` and import only the printed directory's `orders/` into a fresh application.
3. **RAG:** use **RAG sync** for an allowed `elpis-rag/data` directory or use the RAG import tab. RAG-only and mixed projects retain document, chunk and comparison views. Agent files require an explicit target; only RAG supports KB auto-routing.

### Prepare an Eval v1 case

On an Agent root choose **Prepare Eval case**. Enter a suite (`shipping`), variant label (`before`), stable case ID (`shipping-1`, not a run ID), redacted input, `lookup_order` for both call and success rules, and `已发货` for the answer rule. Manually include the reviewed answer to evaluate it; omitting it is different from an empty answer. Preview the projected steps and warnings, confirm, then download **batch** and **origin** separately. Send only the batch to Eval. Keep the origin locally: application ID + source run ID are not an Eval report ID. Reuse the same suite, case, input and rules for `after`. Nothing is automatically sent to Eval.

The preview accepts `stepsCalled`, `stepsSucceeded`, `outputNotEmpty` and `outputContainsAny`. Unsupported or incomplete evidence may be omitted with warnings or rejected. One case per export, ≤64 KiB, 100 projected steps, 4 levels, 8,192 output units. See the [input and export contract](sdd/part2-agent-observability/contract.md).

### Docker Compose

```bash
docker compose up -d --build     # http://127.0.0.1:8082
```

A single container serves both the API and the Dashboard, persists the SQLite database in the `observe-data` volume (`/data/observe.db`), and exposes a built-in `/api/health` health check.

### Development & Testing

```bash
# Development mode: NestJS API on :8082, Vite Dashboard on :5173 (proxies /api)
npm run dev

# Run the interactive mock dashboard locally (no backend)
npm run dev:demo -w dashboard

# Pages-style mock build. Both builds replace dashboard/dist; restore normal assets afterwards.
VITE_BASE=/elpis-observe/demo/ npm run build:demo
npm run build

# Run both test suites with isolated local paths
sh sdd/part2-agent-observability/qa.sh npm test
```

> [!WARNING]
> **No authentication is built in.** Anyone who can reach the listening port can read and delete data. Both local runs and Docker Compose bind to `127.0.0.1` by default. To expose the service on a LAN, set `HOST=0.0.0.0` (Node.js) or `BIND_HOST=0.0.0.0` (Docker Compose) **only** on a trusted network or behind an authenticating reverse proxy.

## Supported Inputs & Ingestion

| Source | Default Location in Elpis | Detection |
| --- | --- | --- |
| **Agent Trace** (`@fsiaonma/elpis` `TraceService`) | `ai.store.trace` (default `.elpis/trace/<runId>.json`) | Contains `runId` and `steps` |
| **RAG Trace** (`elpis-rag` `RagTraceBuilder`) | `data/rag-traces/<traceId>.json` | Contains `traceId` and `steps` |
| **Local Directory Sync** (`elpis-rag`) | `elpis-rag/data/` (`knowledge-bases/`, `documents/`, `rag-traces/`) | Read-only scan via `/api/sync` |

**Accepted file formats:** single `.json` object, JSON array of records, `{ success, data }` API response envelope, or `.jsonl` (one record per line). You can select multiple files or an entire directory; non-`.json` / `.jsonl` files are ignored. **`.zip` archives are not supported**—extract them first.

**Import rules:**

- **Idempotent:** Same project, ID, record and timing mode are skipped. Changing content or mode replaces that record. Different sources cannot overwrite the same ID. Default 32 MiB/file, 500 files/request, 1,000 records/file, 10,000 steps/Agent record and 16 levels including the root.
- **Isolated errors:** A malformed file or record never fails the rest of the batch. Detailed reasons are returned in the per-file upload report.
- **Parent-child runs:** `delegation.childRunId` links within one application. Prefer embedded steps; fill missing branches from unique child files. Missing or conflicting evidence is flagged. Ambiguous edges (cycles, self-links, multiple parents) do not add child calls. Child files do not multiply root totals.
- **Auto-routing:** `POST /api/uploads/auto` routes traces into projects by `knowledgeBaseId`, automatically creating a placeholder knowledge base if needed.
- **Raw preservation:** Original JSON records are stored verbatim and can be downloaded from any trace detail page.

### CLI Examples

Upload a reviewed Agent trace to an existing application:

```bash
PROJECT='replace-with-application-id'
curl -sS -F timingMode=interval -F 'files=@order.json' "http://127.0.0.1:8082/api/projects/$PROJECT/uploads"
```

Auto-route RAG traces by `knowledgeBaseId`:

```bash
curl -sS -F "files=@data/rag-traces/trace-001.json" http://127.0.0.1:8082/api/uploads/auto
```

Trigger a read-only sync from a local `elpis-rag/data` directory:

```bash
curl -sS -X POST http://127.0.0.1:8082/api/sync \
  -H 'Content-Type: application/json' \
  -d '{"dataDir":"/path/to/elpis-rag/data"}'
```

## Data Semantics

All metrics are derived directly from the collected data and labeled clearly in the UI.

### Status

| Status | Meaning |
| --- | --- |
| `success` | **Agent:** produced a final `output`. **RAG:** all steps completed with `ok`. |
| `error` | **RAG:** at least one step has `status = error`. |
| `incomplete` | **Agent:** no `output` (either aborted on error or exported while still running; indistinguishable in source data). |
| `blocked` | **Agent:** intercepted by a guardrail. |

`blocked` takes precedence for a root guardrail, even with an output. `hasOutput` includes an explicit empty string. Neither it nor `success` means the task passed. Plans and rejected arguments are not executions. `TOOL_ERROR` / `SKILL_ERROR` identify execution failures; retry detection uses the next attempt of the same type and name in the same run. Run error rate and the share with execution errors divide by selected roots (null if none). Only `tool.source="mcp"` marks MCP. Optional `step.sandbox` with `executionId`, `operation` and `status` (`success|error|blocked`) is an application declaration, not sandbox execution by Observe.

### Latency

- **RAG steps** record accurate `startTime` and `endTime`.
- **Agent** `timingMode`: `auto` preserves positive intervals and flags equal endpoints as ambiguous. `interval` preserves a measured zero for Elpis 2.2.0. `legacy-point` estimates equal endpoints from the previous same-level end or origin, as does `auto` where possible. Missing/reversed endpoints are unavailable. Reading historical rows does not reinterpret them.
- **Wall time** uses the valid start/end span, not the sum of overlapping steps. Nearest-rank P50/P95/P99 use only timed roots in the selected scope.

### Tokens & Cost

- Tokens are read from Agent `plan` step `usage` and RAG `LLM Generation` step `output.usage`. Missing values display as **Not recorded**, never `0`.
- **No prices are built in.** Configure input/output rates per 1M tokens in **Settings** to calculate cost.
- Unpriced usage displays as **Unknown** (never `0`). Partially priced usage displays as `≥ amount`.
- A missing model can use a labeled project default. A total without an input/output split cannot be priced. Explicit zero is not missing. Count each independent call once, not delegation summaries. The three-level fixture at synthetic rates 2/4 costs `(150 × 2 + 35 × 4) / 1,000,000 = 0.00044`.

### Sensitive Data

**Redact before uploading.** SQLite, backups and raw downloads retain record contents, including any arguments, errors or secrets you leave in them. Raw is the JSON record, not the original file formatting or a safe export. Restrict `OBSERVE_ALLOWED_LOCAL_ROOTS` to a dedicated directory and protect the database. Eval projection does not automatically copy input, answer, arguments, error text, paths or sandbox IDs. Review tool names and all manually supplied fields too.

## Configuration

All environment variables are optional (see [`.env.example`](./.env.example)).

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8082` | HTTP listening port (note: `.env.example` shows `8787` as an example) |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` inside the Docker image) |
| `DATABASE_PATH` | `./data/observe.db` | SQLite database file path (`/data/observe.db` in Docker) |
| `DASHBOARD_DIR` | `dashboard/dist` | Built dashboard directory; API-only mode if absent |
| `OBSERVE_ALLOWED_LOCAL_ROOTS` | `..` (when local) | Path-delimiter-separated roots allowed for read-only local sync. Defaults to the parent directory of `cwd` when `HOST` is `127.0.0.1` / `localhost`; empty (disabled) otherwise |
| `ELPIS_RAG_DATA_DIR` | *(auto-detected)* | Suggested `elpis-rag/data` path for UI quick-fill (never auto-read). Auto-detects `../elpis-rag/data` if within allowed roots |
| `MAX_FILE_MB` | `32` | Maximum size per uploaded file (MB) |
| `MAX_FILES_PER_UPLOAD` | `500` (`200` in Compose) | Maximum files per upload request (the UI batches automatically) |
| `RATE_LIMIT_PER_MINUTE` | `600` | API requests per IP per minute |
| `UPLOAD_RATE_LIMIT_PER_MINUTE` | `120` | Upload requests per IP per minute |
| `CORS_ORIGIN` | *(empty)* | Allowed CORS origin (usually unneeded since Dashboard and API are same-origin) |
| `BIND_HOST` | `127.0.0.1` | Docker Compose only: host address for port binding |

## API Reference

All endpoints return a standard envelope: `{ "success": true, "data": ... }` or `{ "success": false, "code": ..., "message": ... }`.

| Method & Path | Description |
| --- | --- |
| `GET /api/health` | Health check (executes a live SQLite query) |
| `GET` `POST /api/projects` | List projects / knowledge bases (with stats) · Create |
| `GET` `PATCH` `DELETE /api/projects/:id` | Get · Update (`name`, `kbId`, `description`, `defaultModel`) · Delete project and all its data |
| `POST /api/projects/:id/uploads` | Upload files (`multipart/form-data`, `files`, optional `timingMode`) |
| `GET /api/projects/:id/uploads` | List upload history |
| `GET /api/projects/:id/uploads/:uploadId` | Get detailed per-file upload report |
| `POST /api/uploads/auto` | Upload files and auto-route by `knowledgeBaseId` |
| `GET /api/projects/:id/traces` | List traces (`q`, `status`, `source`, `name`, `model`, `hasError`, `hasExecutionError`, `hasOutput`, `includeChildren`, `from`, `to`, `sort`, `order`, `page`, `pageSize`) |
| `GET /api/projects/:id/filters` | Available filter options (names, sources, models) |
| `GET` `DELETE /api/projects/:id/traces/:traceId` | Get trace detail (with all spans) · Delete |
| `GET /api/projects/:id/traces/:traceId/raw` | Download the verbatim uploaded JSON record |
| `POST /api/projects/:id/purge` | Purge traces: `{ "before": <epochMs> }` or `{ "all": true }` |
| `GET /api/projects/:id/analytics` | Root overview & analytics (`from`, `to`, `tzOffsetMinutes`, `source`, `name`) |
| `POST /api/projects/:id/traces/:traceId/eval-preview` | Agent root only. `{suite, variant:{label}, caseId, input, assert, output?}` → `{batch, origin, warnings}`; not stored |
| `GET /api/projects/:id/documents` | Document & chunk quality analysis |
| `GET /api/compare` | Compare knowledge bases (`ids`, `from`, `to`, `tzOffsetMinutes`; defaults to first 6) |
| `GET /api/sync/status` | Local sync status, allowed roots, and last report |
| `POST /api/sync` | Run read-only local sync (`{ "dataDir": "..." }`, optional if saved/suggested) |
| `GET /api/settings/pricing` | Get active currency and model unit prices |
| `PUT /api/settings/pricing/currency` | Set currency (`USD` / `CNY`) |
| `PUT` `DELETE /api/settings/pricing/models/:model` | Upsert · Delete per-1M token price for a model |

## Project Structure

```text
elpis-observe/
├── server/                        # NestJS 12 + better-sqlite3 + Zod
│   ├── src/
│   │   ├── ingest/normalize.ts    # Agent / RAG formats → unified Trace & Span model
│   │   ├── ingest/                # Parsing, SHA-256 idempotent import, auto-routing
│   │   ├── sync/                  # Read-only elpis-rag/data directory sync
│   │   ├── projects/              # Projects & knowledge base metadata
│   │   ├── traces/                # Listing, filtering, detail, raw export, purge
│   │   ├── documents/             # Document & chunk coverage / dirty-chunk analysis
│   │   ├── analytics/             # Live aggregation & multi-KB comparison
│   │   ├── rag/                   # Retrieval hit extraction & control-char checks
│   │   ├── settings/              # Currency, model pricing & cost calculation
│   │   └── db/                    # SQLite connection (WAL) & versioned migrations
│   └── test/                      # Normalization & API tests against real SQLite
├── dashboard/                     # Vue 3 + Vue Router + ECharts (Vite)
│   ├── src/
│   │   ├── pages/                 # Projects, Overview, Documents, Traces, TraceDetail,
│   │   │                          # Analytics, Compare, Upload, Settings
│   │   ├── components/            # SpanTree, SpanDetail, HitsTable, JsonNode, EChart …
│   │   ├── mock/                  # Client-side mock API & sample data for demo build
│   │   └── lib/                   # i18n (en/zh), charts, formatting, theme, upload
│   └── test/                      # Component, page, helper & demo API tests
├── docs/                          # Static landing page (GitHub Pages)
├── Dockerfile                     # Multi-stage Node 22 slim image
└── docker-compose.yml             # Single-container local deployment
```

**SQLite tables:** `projects`, `uploads`, `traces` (with raw payload and content hash), `spans`, `documents`, `chunks`, `model_prices`, `settings`, `schema_migrations`. Analytics are aggregated live over `traces` and `spans` with no pre-aggregation tables.

## Current Limitations

- **No auth or RBAC:** No user accounts or API keys (see the security note above).
- **No real-time SDK push:** Data enters via file upload or local directory sync only.
- **No automatic retention:** Old traces are not expired automatically; purge them manually in Settings or via `POST /api/projects/:id/purge`.
- **No `.zip` upload:** Extract archives before uploading.
- **Rerank before/after view:** Parsing and UI are implemented and unit-tested, but not yet verified against live Elpis output (no rerank step is emitted yet).
- **Single-instance only:** Single-file SQLite + in-process rate limiting.

## Ecosystem

- [`elpis`](https://github.com/fsiaonma/elpis) — Full-stack application & AI framework ([docs](https://fsiaonma.github.io/elpis/)).
- [`elpis-repomap`](https://fsiaonma.github.io/elpis-repomap/) — Verifiable codebase onboarding report generator.
