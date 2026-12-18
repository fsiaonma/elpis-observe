# elpis-observe

上传 Elpis 项目采集的 Trace 文件，在浏览器里查看每次运行的完整执行过程和统计。

Elpis 自己负责采集（Agent 的 `TraceService`、RAG 的 `RagTraceBuilder` 都会把 Trace 写成 JSON 文件）。本平台不采集数据，只做三件事：**导入这些文件、存起来、可视化**。

- **Trace Detail**：执行链路树 + 时间线，逐步查看输入、输出、错误、Token、检索命中的文档片段
- **Overview / Analytics**：请求量、成功率、耗时分位、Token 与成本、按模型和步骤类型的分布、最慢请求、错误排行
- **Traces**：搜索、筛选、排序、分页
- **Projects**：按项目隔离数据

## 快速开始

需要 Node.js 20 以上（开发时使用 22）。

```bash
npm install
npm run build
npm start          # http://localhost:8082
```

打开页面后新建一个项目，进入「上传数据」，把 Trace 文件或整个目录拖进去即可。

开发模式（Server 监听 8082，Dashboard 由 Vite 提供在 5173 并代理 `/api`）：

```bash
npm run dev
```

测试：

```bash
npm test           # Server 42 个（node --test）+ Dashboard 37 个（vitest）
```

### Docker

```bash
docker compose up -d --build     # http://localhost:8082
```

一个容器同时提供 API 和 Dashboard，SQLite 数据库放在 `observe-data` 卷里（容器内 `/data/observe.db`），带 `/api/health` 健康检查。

> 平台**没有登录功能**，任何能访问到端口的人都能查看和删除数据。因此本地运行和 compose 默认都只监听 `127.0.0.1`。要开放给局域网，设置 `HOST=0.0.0.0`（本地）或 `BIND_HOST=0.0.0.0`（compose），并确保网络可信或在前面加一层带认证的反向代理。

## 支持的文件

| 来源 | Elpis 写到哪里 | 识别依据 |
| --- | --- | --- |
| **Agent Trace**（`@fsiaonma/elpis` 的 `TraceService`） | 配置项 `ai.store.trace` 指向的目录，默认 `.elpis/trace/<runId>.json` | 有 `runId` 和 `steps` |
| **RAG Trace**（elpis-rag 的 `RagTraceBuilder`） | `data/rag-traces/<traceId>.json` | 有 `traceId` 和 `steps` |

文件可以是：单条记录的 `.json`、记录数组、`{ success, data }` 响应包装（把 Elpis 的 Trace 查询接口响应另存为文件）、每行一条记录的 `.jsonl`。可以一次选多个文件或整个目录，非 `.json` / `.jsonl` 文件会被忽略。**不支持 zip**，请先解压。

导入规则：

- **幂等**：以「项目 + Trace ID」为键。重复上传相同内容会跳过（未变化）；内容变了（例如运行结束后重新导出）会更新。
- **逐文件报告**：某个文件损坏或格式不对不影响其他文件，原因会列在上传结果里。
- **父子运行**：Agent 的 `delegation` 步骤带 `childRunId`，子运行的文件上传后会自动关联到父运行，上传顺序无关。子运行默认不计入「请求」，避免重复统计。
- **原样保存**：原始记录完整保存，可在 Trace 详情页下载。

## 数据口径

这些是由采集数据本身决定的，界面上都有相应标注。

**状态**

| 状态 | 含义 |
| --- | --- |
| 成功 | Agent：有最终 `output`。RAG：所有步骤 `ok` |
| 失败 | RAG：有步骤 `status = error` |
| 未完成 | Agent：没有 `output`。可能是出错中止，也可能是导出时还在执行，采集数据里无法区分 |
| 已拦截 | Agent：被 Guardrail 拦截 |

Agent 运行中某个工具失败、但最后仍给出了答案的，状态是「成功」，同时标出失败步骤数。

**耗时**

- RAG 步骤记录了 `startTime` / `endTime`，耗时是准确的。
- Agent 步骤只在完成时打点（`startedAt === endedAt`），记录的耗时为 0。平台用「距上一步结束的间隔」作为近似值，界面上以 `~` 开头并注明是推算。`delegation` 步骤有真实的起止时间。
- Trace 总耗时 = 最后一步结束时间 − 开始时间。
- 分位数（P50 / P95 / P99）用最近秩法，在所选时间范围内的全部根 Trace 上计算。

**Token 与成本**

- Token 取自采集数据：Agent 的 `plan` 步骤 `usage`，RAG 的 `LLM Generation` 步骤 `output.usage`。没有记录的显示为「未记录」，不当作 0。
- 平台**不内置任何价格**。在 Settings 里按模型配置每百万 Token 的输入 / 输出单价后才会计算成本。
- 没有单价的用量显示为**「未知」**，不会算成 0；一部分有单价、一部分没有时显示 `≥ 金额`。
- Agent Trace 不记录模型名。可以给项目设置「默认模型」，这部分用量按默认模型的单价估算，并带「估」标记。

**敏感数据**

脱敏在采集端完成。例如 elpis-rag 把 Prompt 记为 `{ "redacted": true }`，平台只显示「已脱敏」，没有也不会还原原文。平台不对内容做二次处理，采集到什么就保存和展示什么；访问日志不记录请求体。

## 配置

环境变量，全部可选（见 `.env.example`）。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8082` | 监听端口 |
| `HOST` | `127.0.0.1` | 监听地址（Docker 镜像内为 `0.0.0.0`） |
| `DATABASE_PATH` | `./data/observe.db` | SQLite 文件 |
| `DASHBOARD_DIR` | `dashboard/dist` | Dashboard 构建产物；目录不存在时只提供 API |
| `MAX_FILE_MB` | `32` | 单个上传文件的大小上限 |
| `MAX_FILES_PER_UPLOAD` | `200` | 单次请求的文件数上限（界面会自动分批） |
| `RATE_LIMIT_PER_MINUTE` | `600` | 每个 IP 每分钟的 API 请求数 |
| `UPLOAD_RATE_LIMIT_PER_MINUTE` | `120` | 每个 IP 每分钟的上传请求数 |
| `CORS_ORIGIN` | 空 | 允许跨域的来源；Dashboard 与 API 同源，一般不需要 |
| `BIND_HOST` | `127.0.0.1` | 仅 compose：端口绑定的宿主机地址 |

## API

响应统一为 `{ "success": true, "data": … }` 或 `{ "success": false, "code": …, "message": … }`。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查（会实际查询数据库） |
| `GET` `POST /api/projects` | 项目列表（含统计）/ 新建 |
| `GET` `PATCH` `DELETE /api/projects/:id` | 查看 / 修改（名称、描述、默认模型）/ 删除项目及其全部数据 |
| `POST /api/projects/:id/uploads` | 上传文件，`multipart/form-data`，字段名 `files`，可多个 |
| `GET /api/projects/:id/uploads`、`…/uploads/:uploadId` | 上传记录与逐文件结果 |
| `GET /api/projects/:id/traces` | 列表。参数：`q` `status` `source` `name` `model` `hasError` `includeChildren` `from` `to` `sort` `order` `page` `pageSize` |
| `GET /api/projects/:id/filters` | 列表筛选项（名称、来源、模型） |
| `GET` `DELETE /api/projects/:id/traces/:traceId` | Trace 详情（含全部 Span）/ 删除 |
| `GET /api/projects/:id/traces/:traceId/raw` | 下载上传时的原始记录 |
| `GET /api/projects/:id/analytics` | 统计。参数：`from` `to` `tzOffsetMinutes` |
| `POST /api/projects/:id/purge` | 清理数据：`{ "before": 毫秒时间戳 }` 或 `{ "all": true }` |
| `GET /api/settings/pricing` | 货币与模型单价 |
| `PUT /api/settings/pricing/currency` | 设置货币（`USD` / `CNY`） |
| `PUT` `DELETE /api/settings/pricing/models/:model` | 设置 / 删除某个模型的单价 |

命令行上传一个目录：

```bash
PROJECT=<项目 ID>
find .elpis/trace -name '*.json' -print0 \
  | xargs -0 -n 50 sh -c 'curl -sS "http://localhost:8082/api/projects/'$PROJECT'/uploads" $(printf -- "-F files=@%s " "$@")' _
```

## 结构

```
server/      NestJS + better-sqlite3
  src/ingest/normalize.ts    两种采集格式 → 统一的 Trace / Span 模型（新增格式从这里扩展）
  src/ingest/                导入：解析、幂等写入、上传报告
  src/traces/                列表、详情、清理
  src/analytics/             统计聚合
  src/settings/              模型单价与成本计算
  src/db/                    建表与迁移
  test/                      归一化与 API 测试（真实数据库，校验落库与查询结果）
dashboard/   Vue 3 + Vue Router + ECharts，Vite 构建
  src/pages/                 Projects / Overview / Traces / TraceDetail / Upload / Analytics / Settings
  src/components/            SpanTree（链路树 + 时间线）、SpanDetail、HitsTable、JsonNode …
  test/                      工具函数、组件、页面测试
```

数据表：`projects`、`uploads`、`traces`（含原始记录和内容哈希）、`spans`、`model_prices`、`settings`。统计都是在 `traces` / `spans` 上实时聚合，没有预聚合表。

## 目前没有的

- **登录与权限**：没有用户、没有 API Key。见上面关于监听地址的说明。
- **实时接入**：只能上传文件，不接收 SDK 推送。
- **自动过期**：不会自动删除旧数据，需要在 Settings 里手动清理。
- **zip 上传**。
- **Rerank 前后对比**：界面和解析已实现并有单元测试，但 Elpis 目前的采集数据里没有 rerank 步骤，没有用真实数据验证过。
- **多实例部署**：SQLite 单文件 + 进程内限流，只适合单实例。
