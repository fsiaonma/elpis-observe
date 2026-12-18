<div align="center">

# elpis-observe

**Trace observability with nothing invented.**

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

<br />

<a href="https://fsiaonma.github.io/elpis-observe/demo/">
  <img src="docs/assets/demo-preview.png" alt="elpis-observe dashboard preview showing trace overview, retrieval metrics, latency attribution, and cost estimates" width="960" />
</a>

</div>

---

## Why elpis-observe?

Elpis handles trace collection on its own—Agent's `TraceService` and RAG's `RagTraceBuilder` write JSON files directly. **elpis-observe** injects no SDK, mutates no payload, and does just three things: **import, store, and visualize**.

| Principle | Behavior |
| --- | --- |
| **Verbatim records** | Raw payloads are stored untouched in SQLite with SHA-256 content hashes and idempotent import (keyed by project + Trace ID). Download original JSON from any trace detail page. |
| **Honest timings** | RAG steps use exact `startTime` / `endTime`. Agent steps log on completion (`0 ms`), so inferred durations use the gap since the previous step, prefixed with `~` and explicitly labeled. |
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

The demo runs entirely client-side with bundled sample data (including Agent + RAG workspaces and side-by-side comparison). Changes stay in memory and reset on refresh.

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

Open `http://127.0.0.1:8082`, create a project (or sync a local `elpis-rag/data` directory), go to **Upload**, and drop trace files or an entire folder.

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

# Build the static mock demo bundle
npm run build:demo

# Run all tests (Server: 42 via node --test, Dashboard: 43 via vitest)
npm test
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

- **Idempotent:** Keyed by `(project, traceId)` with SHA-256 content hashing. Unchanged uploads are skipped; modified records (e.g., re-exported after completion) replace the stored trace.
- **Isolated errors:** A malformed file or record never fails the rest of the batch. Detailed reasons are returned in the per-file upload report.
- **Parent-child runs:** Agent `delegation` steps carry `childRunId`. Child runs automatically attach to their parent regardless of upload order, and are excluded from root request counts by default to avoid double-counting.
- **Auto-routing:** `POST /api/uploads/auto` routes traces into projects by `knowledgeBaseId`, automatically creating a placeholder knowledge base if needed.
- **Raw preservation:** Original JSON records are stored verbatim and can be downloaded from any trace detail page.

### CLI Examples

Batch-upload a directory of traces into a project:

```bash
PROJECT=<PROJECT_ID>
find .elpis/trace -name '*.json' -print0 \
  | xargs -0 -n 50 sh -c 'curl -sS "http://127.0.0.1:8082/api/projects/'"$PROJECT"'/uploads" $(printf -- "-F files=@%s " "$@")' _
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

If an Agent run encounters a failed tool call but still produces a final answer, its status is `success` with the failed step count flagged alongside it.

### Latency

- **RAG steps** record accurate `startTime` and `endTime`.
- **Agent steps** are stamped on completion (`startedAt === endedAt`, recorded duration `0 ms`). The UI approximates elapsed time as the interval since the previous step ended, prefixed with `~` and marked as inferred. `delegation` steps carry real start/end timestamps.
- **Trace total duration** = last step end time − start time.
- **Percentiles** (`P50` / `P95` / `P99`) use the nearest-rank method across all root traces in the selected time range.

### Tokens & Cost

- Tokens are read from Agent `plan` step `usage` and RAG `LLM Generation` step `output.usage`. Missing values display as **Not recorded**, never `0`.
- **No prices are built in.** Configure input/output rates per 1M tokens in **Settings** to calculate cost.
- Unpriced usage displays as **Unknown** (never `0`). Partially priced usage displays as `≥ amount`.
- Agent traces do not include a model name. You may assign a **default model** per project; those tokens are priced using that model and labeled `est.`.

### Sensitive Data

Redaction happens on the collector side. For example, `elpis-rag` stores redacted prompts as `{ "redacted": true }`, which the UI renders as **Redacted** without attempting recovery. Access logs never record request bodies.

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
| `POST /api/projects/:id/uploads` | Upload files (`multipart/form-data`, field `files`) |
| `GET /api/projects/:id/uploads` | List upload history |
| `GET /api/projects/:id/uploads/:uploadId` | Get detailed per-file upload report |
| `POST /api/uploads/auto` | Upload files and auto-route by `knowledgeBaseId` |
| `GET /api/projects/:id/traces` | List traces (`q`, `status`, `source`, `name`, `model`, `hasError`, `includeChildren`, `from`, `to`, `sort`, `order`, `page`, `pageSize`) |
| `GET /api/projects/:id/filters` | Available filter options (names, sources, models) |
| `GET` `DELETE /api/projects/:id/traces/:traceId` | Get trace detail (with all spans) · Delete |
| `GET /api/projects/:id/traces/:traceId/raw` | Download the verbatim uploaded JSON record |
| `POST /api/projects/:id/purge` | Purge traces: `{ "before": <epochMs> }` or `{ "all": true }` |
| `GET /api/projects/:id/analytics` | Overview & analytics (`from`, `to`, `tzOffsetMinutes`) |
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
