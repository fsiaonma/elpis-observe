<div align="center">

# elpis-observe

**从计划到最终回答，追踪一次 Agent 运行。无需知识库。**

面向 [`@fsiaonma/elpis`](https://github.com/fsiaonma/elpis) 与 `elpis-rag` 的轻量级、自托管 Agent / RAG 链路观测平台。<br />
单文件 SQLite 持久化存储，在浏览器中清晰查看每次运行的链路树、耗时、召回命中、文档分块、Token 与成本。

[![Node.js](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![NestJS](https://img.shields.io/badge/NestJS-12-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com/)
[![Vue 3](https://img.shields.io/badge/Vue-3.5-4FC08D?logo=vue.js&logoColor=white)](https://vuejs.org/)
[![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Deploy Site & Demo](https://github.com/fsiaonma/elpis-observe/actions/workflows/pages.yml/badge.svg)](https://github.com/fsiaonma/elpis-observe/actions/workflows/pages.yml)

[在线体验](https://fsiaonma.github.io/elpis-observe/demo/) · [项目主页](https://fsiaonma.github.io/elpis-observe/) · [快速开始](#快速开始) · [API 参考](#api-参考) · [提交反馈](https://github.com/fsiaonma/elpis-observe/issues)

[English](./README.md) · **简体中文**

</div>

---

## 为什么选择 elpis-observe？

即使 `lookup_order` 抛错，Agent 仍可能回答“已发货”。Observe 同时保留这两个事实。按 `runId` 搜索，沿委派链查看失败和重试，再准备回归用例。**Observe 解释运行过程，Eval 判断任务是否合格。** 任何应用都可以按约定格式生成 JSON，无须安装 Elpis 运行时、提供模型密钥、接入 SDK 或启动 Eval 服务。

| 设计原则 | 具体表现 |
| --- | --- |
| **原样保存** | 原始记录带 SHA-256 内容哈希写入 SQLite，按「项目 + Trace ID」幂等导入。任意 Trace 详情页均可直接下载原始 JSON。 |
| **耗时口径透明** | Elpis 2.2 的实测区间可以是 0 ms。区分实测、估算（`~`）、歧义和不可得。 |
| **成本绝不猜数** | 不内置任何模型价格，在 Settings 中按每百万 Token 配置单价后计算。未配置单价显示为**「未知」**（不会算成 `0`）；部分可计价显示 `≥ 金额`；按默认模型估算的用量带「估」标记。 |
| **本地优先** | 无账号、无登录、无外部数据库依赖、无任何外发上报。本地运行与 Docker Compose 默认均仅监听 `127.0.0.1:8082`。 |

## 核心功能

- **链路详情（Trace Detail）** — 交互式执行链路树与时间线瀑布图。逐步查看输入、输出、错误、Token 与检索命中的文档片段；Agent 的 `delegation` 委派子运行会自动关联到父运行，与上传顺序无关。
- **总览与分析（Overview & Analytics）** — 在根 Trace 上实时聚合：请求量、成功率、P50/P95/P99 耗时分位、耗时归因、召回分数分布、Token 与成本、按模型与步骤类型的分布、最慢请求、错误排行，以及按客户端时区对齐的时间分桶。
- **文档与分块（Documents & Chunks）** — 查看 `elpis-rag` 文档入库状态、分块长度分布（最小/最大/P50/P95 及直方图）、检索命中覆盖率，以及含控制字符（如 PDF 解析残留）的异常分块抽样。
- **多知识库对比（Compare Knowledge Bases）** — 横向对比多个知识库，自动高亮配置差异，并直观对比延迟、Top-1 均分、零命中率与分块覆盖率。
- **导入与本地同步（Upload & Local Sync）** — 拖入 `.json` / `.jsonl` 文件或整个目录并获取逐文件报告；支持按 `knowledgeBaseId` 自动归类；也支持一键只读同步本地 `elpis-rag/data` 目录。
- **列表与配置（Traces & Settings）** — 支持搜索、筛选、排序与分页（可切换是否显示委派子运行）。在设置中配置 `USD` / `CNY` 货币、模型单价、项目默认模型与手动清理数据。
- **双语界面** — 内置英文（默认）与简体中文界面切换。

## 在线体验

无需启动后端，直接在浏览器中体验交互式预览：

**[https://fsiaonma.github.io/elpis-observe/demo/](https://fsiaonma.github.io/elpis-observe/demo/)**

本地静态构建只使用合成样例。内置 Agent 应用和 Eval 预览只读；可新建演示应用体验模拟导入。RAG 样例及价格的修改只在内存中，刷新后恢复。演示不接收访客文件、不读本机目录、不请求真实 API。上面的线上链接指向已发布版本，不一定包含当前工作区的改动。

## 快速开始

### Node.js

需要 **Node.js 20+**（开发时使用 Node.js 22）。

```bash
git clone https://github.com/fsiaonma/elpis-observe.git
cd elpis-observe
npm install
npm run build
npm start          # http://127.0.0.1:8082
```

打开 `http://127.0.0.1:8082/projects`。应用对应原项目，不等于 Agent 名称。需要隔离环境时请分别建应用。原有 `/kbs`、`/kb/:id/*`、`/p/:id/*` 和 `/compare` 链接仍可使用。

### 第一次导入

1. **Agent：** 选择「新建应用」，输入 `orders`，进入「导入数据 → Agent Trace」，选择 Elpis 2.2 区间模式。把下面的合成样例保存为 `order.json` 并导入：

```json
{"runId":"order-root","agentName":"orders","createdAt":"2026-12-01T08:00:00Z","input":"Track sample order","output":"已发货","steps":[{"type":"plan","startedAt":1796112000000,"endedAt":1796112000020,"model":"qa-model","usage":{"inputTokens":100,"outputTokens":20,"totalTokens":120}},{"type":"tool","name":"lookup_order","source":"mcp","startedAt":1796112000022,"endedAt":1796112000022,"error":{"code":"TOOL_ERROR","message":"Synthetic timeout"}}]}
```

2. 时间选「全部」，从失败步骤卡片进入 `order-root`。预期 1 个根请求、有最终输出、1 次调用抛错、工具实测 0 ms、120 Token。同一 ID 导入另一应用不会串联。要体验三层委派，可执行 `sh sdd/part2-agent-observability/qa.sh node sdd/part2-agent-observability/vectors.mjs`，只将命令输出目录下的 `orders/` 导入新应用。
3. **RAG：** 使用 RAG 同步入口，指定允许目录下的 `elpis-rag/data`，或切到 RAG 导入页签。RAG 和混合项目保留文档、分块和对比功能。Agent 文件必须明确选择目标应用；只有 RAG 支持按知识库自动归类。

### 准备 Eval v1 用例

在 Agent 根运行上点「准备 Eval 用例」。手填用例集 `shipping`、版本标签 `before`、稳定用例 ID `shipping-1`（不能用运行 ID）、脱敏输入；实际调用和调用成功两条规则都填 `lookup_order`，回答包含填「已发货」。要评估回答，须手动附上已审核的回答；省略不等于显式空串。检查投影步骤和警告，二次确认后分别下载批次 `batch` 和来源 `origin`。只把批次交给 Eval；来源留在本地，应用 ID 与源运行 ID 不是 Eval 报告 ID。修复版改为 `after`，复用用例集、用例 ID、输入和规则。不会自动发送到 Eval。

支持 `stepsCalled`、`stepsSucceeded`、`outputNotEmpty`、`outputContainsAny`。无法表示或不完整的证据会被拒绝，或省略并提示。一次一题，最多 64 KiB、100 个投影步骤、4 层、输出 8192 个 UTF-16 单元。详见[输入和导出契约](sdd/part2-agent-observability/contract.md)。

### Docker Compose

```bash
docker compose up -d --build     # http://127.0.0.1:8082
```

单个容器同时提供 API 与 Dashboard，SQLite 数据库持久化在 `observe-data` 卷中（容器内路径 `/data/observe.db`），并内置 `/api/health` 健康检查。

### 开发与测试

```bash
# 开发模式：NestJS API 监听 8082，Vite Dashboard 监听 5173 并代理 /api
npm run dev

# 本地运行静态演示版（无需后端）
npm run dev:demo -w dashboard

# 按 Pages 子路径构建。两种构建都会替换 dashboard/dist，之后恢复普通版本。
VITE_BASE=/elpis-observe/demo/ npm run build:demo
npm run build

# 使用独立本地路径运行前后端测试
sh sdd/part2-agent-observability/qa.sh npm test
```

> [!WARNING]
> **平台没有内置登录与权限功能。** 任何能访问到端口的人都可以查看和删除数据。因此本地运行与 Docker Compose 默认都只监听 `127.0.0.1`。如需开放给局域网，请仅在可信网络或带认证的反向代理之后设置 `HOST=0.0.0.0`（Node.js）或 `BIND_HOST=0.0.0.0`（Docker Compose）。

## 支持的数据与导入方式

| 来源 | Elpis 默认写入位置 | 识别依据 |
| --- | --- | --- |
| **Agent Trace**（`@fsiaonma/elpis` 的 `TraceService`） | 配置项 `ai.store.trace`（默认 `.elpis/trace/<runId>.json`） | 包含 `runId` 和 `steps` |
| **RAG Trace**（`elpis-rag` 的 `RagTraceBuilder`） | `data/rag-traces/<traceId>.json` | 包含 `traceId` 和 `steps` |
| **本地目录同步**（`elpis-rag`） | `elpis-rag/data/`（`knowledge-bases/`、`documents/`、`rag-traces/`） | 通过 `/api/sync` 只读扫描 |

**支持的文件格式：** 单条记录的 `.json`、记录数组、`{ success, data }` 接口响应包装、每行一条记录的 `.jsonl`。支持一次选择多个文件或整个目录，非 `.json` / `.jsonl` 文件会被自动忽略。**不支持 `.zip` 压缩包**，请先解压。

**导入规则：**

- **幂等写入：** 同项目、同 ID、同内容及时间模式会跳过，修改内容或模式会更新。不同来源不得覆盖同一 ID。默认每文件 32 MiB、每请求 500 文件、每文件 1000 条、每条 Agent 记录最多 10000 步、含根层 16 层。
- **错误隔离：** 单个文件损坏或某条记录格式不对不影响其余内容，具体原因会列在逐文件上传报告中。
- **父子运行关联：** `delegation.childRunId` 只在同一应用内关联。优先内嵌步骤，缺少时用唯一子文件补全。缺失或冲突会提示。循环、自指、多父的歧义边不计子明细。导入独立子文件不会重复累计根请求用量。
- **自动归类：** `POST /api/uploads/auto` 会按 `knowledgeBaseId` 自动归类到对应知识库，若不存在则自动创建占位知识库。
- **原样保存：** 原始 JSON 记录完整保留，可在 Trace 详情页下载。

### 命令行示例

上传已审核的 Agent 记录到现有应用：

```bash
PROJECT='替换为应用ID'
curl -sS -F timingMode=interval -F 'files=@order.json' "http://127.0.0.1:8082/api/projects/$PROJECT/uploads"
```

按 `knowledgeBaseId` 自动归类上传 RAG Trace：

```bash
curl -sS -F "files=@data/rag-traces/trace-001.json" http://127.0.0.1:8082/api/uploads/auto
```

触发本地 `elpis-rag/data` 目录只读同步：

```bash
curl -sS -X POST http://127.0.0.1:8082/api/sync \
  -H 'Content-Type: application/json' \
  -d '{"dataDir":"/path/to/elpis-rag/data"}'
```

## 数据口径

所有统计均直接由采集数据计算得出，并在界面上清晰标注。

### 状态

| 状态 | 含义 |
| --- | --- |
| `success`（成功） | **Agent：** 有最终 `output`。**RAG：** 所有步骤状态均为 `ok`。 |
| `error`（失败） | **RAG：** 存在步骤 `status = error`。 |
| `incomplete`（未完成） | **Agent：** 没有 `output`（可能是出错中止，也可能是导出时仍在执行，采集数据无法区分）。 |
| `blocked`（已拦截） | **Agent：** 被 Guardrail 拦截。 |

根层 Guardrail 使旧状态优先显示 `blocked`，仍可能有输出。`hasOutput` 包括显式空串；它和 `success` 均不代表任务通过。计划与参数拒绝不算实际执行。`TOOL_ERROR` / `SKILL_ERROR` 表示实际执行抛错；重试按同一次运行、同类型同名动作失败或被拒后的再次尝试推断。运行错误率与含执行错误请求占比均以筛选后的根请求为分母（空时为 null）。只有 `tool.source="mcp"` 标记 MCP。可选 `step.sandbox` 的 `executionId`、`operation`、`status`（`success|error|blocked`）仅为应用声明，不代表 Observe 调用了沙箱。

### 耗时

- **RAG 步骤**记录了精确的 `startTime` / `endTime`，耗时准确。
- **Agent 时间模式** `timingMode`：默认 `auto` 保留正区间，起止相等标为歧义。`interval` 保留 Elpis 2.2.0 实测 0 ms。`legacy-point` 对相等打点按同层前一步结束或本层起点估算；`auto` 有依据时也这样估算。缺失或反向时间不可得。读取历史记录不重新解释时间。
- **墙钟时间**为有效起止跨度，不能把并行步骤相加。P50/P95/P99 只使用所选范围内耗时有效的根请求，按最近秩计算。

### Token 与成本

- Token 取自 Agent `plan` 步骤的 `usage` 以及 RAG `LLM Generation` 步骤的 `output.usage`。未记录的显示为「未记录」，不当作 `0`。
- **平台不内置任何价格。** 在 **Settings** 中按模型配置每百万 Token 的输入 / 输出单价后才会计算成本。
- 没有单价的用量显示为**「未知」**（不会算成 `0`）；部分有单价、部分没有时显示 `≥ 金额`。
- 缺模型名时可按项目默认模型估算并标记。仅有总量而无输入/输出拆分时不能计价；显式零不等于未记录。独立调用只计一次，不叠加委派汇总。三层样例按合成单价 2/4 计算为 `(150 × 2 + 35 × 4) / 1,000,000 = 0.00044`。

### 敏感数据

**上传前先脱敏。** SQLite、备份和原始下载会保留记录内容，包括残留参数、错误或凭据。原始下载是单条 JSON 记录，不保留原文件排版，也不是脱敏导出。请将 `OBSERVE_ALLOWED_LOCAL_ROOTS` 限制在专用目录并保护数据库。Eval 投影不自动带入输入、回答、参数、错误全文、路径或 Sandbox ID；仍需审核工具名和全部手填字段。

## 配置

所有环境变量均为可选（参见 [`.env.example`](./.env.example)）。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8082` | 监听端口（注：`.env.example` 中以 `8787` 作为示例） |
| `HOST` | `127.0.0.1` | 监听地址（Docker 镜像内为 `0.0.0.0`） |
| `DATABASE_PATH` | `./data/observe.db` | SQLite 数据库文件路径（Docker 内为 `/data/observe.db`） |
| `DASHBOARD_DIR` | `dashboard/dist` | Dashboard 构建产物目录；不存在时仅提供 API |
| `OBSERVE_ALLOWED_LOCAL_ROOTS` | `..`（仅本机监听时） | 允许只读同步的本地根目录列表（按系统路径分隔符分隔）。`HOST` 为 `127.0.0.1` / `localhost` 时默认允许 `cwd` 的上级目录；否则为空（禁止） |
| `ELPIS_RAG_DATA_DIR` | *（自动探测）* | 前端快捷填充的 `elpis-rag/data` 目录路径（不自动读取）。若存在且在允许范围内会自动探测 `../elpis-rag/data` |
| `MAX_FILE_MB` | `32` | 单个上传文件的大小上限（MB） |
| `MAX_FILES_PER_UPLOAD` | `500`（Compose 中为 `200`） | 单次请求的文件数上限（界面会自动分批） |
| `RATE_LIMIT_PER_MINUTE` | `600` | 每个 IP 每分钟的 API 请求数 |
| `UPLOAD_RATE_LIMIT_PER_MINUTE` | `120` | 每个 IP 每分钟的上传请求数 |
| `CORS_ORIGIN` | *（空）* | 允许跨域的来源；Dashboard 与 API 同源，一般无需配置 |
| `BIND_HOST` | `127.0.0.1` | 仅 Docker Compose：端口绑定的宿主机地址 |

## API 参考

响应统一采用 `{ "success": true, "data": ... }` 或 `{ "success": false, "code": ..., "message": ... }`。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查（会实际查询数据库） |
| `GET` `POST /api/projects` | 项目 / 知识库列表（含统计）· 新建 |
| `GET` `PATCH` `DELETE /api/projects/:id` | 查看 · 修改（`name`、`kbId`、`description`、`defaultModel`）· 删除项目及其全部数据 |
| `POST /api/projects/:id/uploads` | 上传文件（`multipart/form-data`，字段 `files`、可选 `timingMode`） |
| `GET /api/projects/:id/uploads` | 上传记录列表 |
| `GET /api/projects/:id/uploads/:uploadId` | 逐文件上传报告详情 |
| `POST /api/uploads/auto` | 上传文件并按 `knowledgeBaseId` 自动归类 |
| `GET /api/projects/:id/traces` | Trace 列表（参数：`q` `status` `source` `name` `model` `hasError` `hasExecutionError` `hasOutput` `includeChildren` `from` `to` `sort` `order` `page` `pageSize`） |
| `GET /api/projects/:id/filters` | 列表筛选项（名称、来源、模型） |
| `GET` `DELETE /api/projects/:id/traces/:traceId` | Trace 详情（含全部 Span）· 删除 |
| `GET /api/projects/:id/traces/:traceId/raw` | 下载上传时的原始 JSON 记录 |
| `POST /api/projects/:id/purge` | 清理数据：`{ "before": <毫秒时间戳> }` 或 `{ "all": true }` |
| `GET /api/projects/:id/analytics` | 根请求总览与统计（参数：`from` `to` `tzOffsetMinutes` `source` `name`） |
| `POST /api/projects/:id/traces/:traceId/eval-preview` | 仅 Agent 根运行。`{suite, variant:{label}, caseId, input, assert, output?}` → `{batch, origin, warnings}`，不保存 |
| `GET /api/projects/:id/documents` | 文档与分块质量分析 |
| `GET /api/compare` | 多知识库对比（参数：`ids` `from` `to` `tzOffsetMinutes`，默认前 6 个） |
| `GET /api/sync/status` | 本地同步状态、允许根目录与上次报告 |
| `POST /api/sync` | 执行本地只读同步（`{ "dataDir": "..." }`，已保存或探测到时可省略） |
| `GET /api/settings/pricing` | 获取当前货币与模型单价 |
| `PUT /api/settings/pricing/currency` | 设置货币（`USD` / `CNY`） |
| `PUT` `DELETE /api/settings/pricing/models/:model` | 设置 · 删除某个模型的每百万 Token 单价 |

## 项目结构

```text
elpis-observe/
├── server/                        # NestJS 12 + better-sqlite3 + Zod
│   ├── src/
│   │   ├── ingest/normalize.ts    # Agent / RAG 格式 → 统一 Trace / Span 模型
│   │   ├── ingest/                # 解析、SHA-256 幂等导入、自动归类
│   │   ├── sync/                  # elpis-rag/data 本地目录只读同步
│   │   ├── projects/              # 项目与知识库元数据
│   │   ├── traces/                # 列表、筛选、详情、原始下载、清理
│   │   ├── documents/             # 文档与分块覆盖率 / 异常分块分析
│   │   ├── analytics/             # 实时统计聚合与多知识库对比
│   │   ├── rag/                   # 召回命中提取与控制字符检测
│   │   ├── settings/              # 货币、模型单价与成本计算
│   │   └── db/                    # SQLite 连接（WAL）与版本化迁移
│   └── test/                      # 基于真实 SQLite 的归一化与 API 测试
├── dashboard/                     # Vue 3 + Vue Router + ECharts（Vite）
│   ├── src/
│   │   ├── pages/                 # Projects、Overview、Documents、Traces、TraceDetail、
│   │   │                          # Analytics、Compare、Upload、Settings
│   │   ├── components/            # SpanTree、SpanDetail、HitsTable、JsonNode、EChart …
│   │   ├── mock/                  # 演示版客户端 Mock API 与示例数据
│   │   └── lib/                   # 国际化（en/zh）、图表、格式化、主题、上传
│   └── test/                      # 组件、页面、工具函数与演示 API 测试
├── docs/                          # 静态主页（GitHub Pages）
├── Dockerfile                     # 多阶段 Node 22 slim 镜像
└── docker-compose.yml             # 单容器本地部署编排
```

**SQLite 数据表：** `projects`、`uploads`、`traces`（含原始记录与内容哈希）、`spans`、`documents`、`chunks`、`model_prices`、`settings`、`schema_migrations`。所有统计均在 `traces` / `spans` 上实时聚合，没有预聚合表。

## 当前限制

- **无登录与权限：** 没有用户账号或 API Key（详见上方安全提示）。
- **不支持实时推送：** 仅通过文件上传或本地目录同步导入，不接收 SDK 推送。
- **无自动过期：** 不会自动删除旧数据，需在 Settings 中手动清理或调用 `POST /api/projects/:id/purge`。
- **不支持 `.zip` 上传：** 请先解压后再上传。
- **Rerank 前后对比：** 界面与解析已实现并有单元测试，但 Elpis 当前采集数据尚未输出 rerank 步骤，未用真实数据验证。
- **仅支持单实例部署：** SQLite 单文件 + 进程内限流。

## 相关生态

- [`elpis`](https://github.com/fsiaonma/elpis) — 全栈应用与 AI 框架（[文档](https://fsiaonma.github.io/elpis/)）。
- [`elpis-repomap`](https://fsiaonma.github.io/elpis-repomap/) — 可逐行核对的代码库上手报告生成工具。
