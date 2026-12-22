# Observe 通用化 · 实施方案

[产品目标与 A1–A7](spec.md) · [调度与门槛](tasks.md) · [新窗口说明](start.md)

以下为 O1 要冻结的设计，不表示已提供这些字段或接口。优先沿用现有代码和测试；与实物冲突先由主管修订契约，不让三个角色各猜一套。

## 1. 产品和存储边界

保留现有 npm workspaces、NestJS 12、better-sqlite3/WAL、Vue 3、ECharts、Vite 与静态 mock。Observe 是独立的 Trace 消费者。**以 `@fsiaonma/elpis@2.2.0` 的落盘格式为兼容基线，不把 Observe 改造成依赖该包启动的应用。** 现有根、server、dashboard 清单均无该运行时依赖。

- 一个现有 `projects.id` 对应一个观测应用；`agentName` 是应用内的维度，非应用标识。一个应用可以包含多种来源，环境需要隔离时建不同项目。跨应用切换，单应用内聚合，不引入全局跨库关联。
- 在项目 DTO 上追加派生能力，例如 `hasAgent`、`hasRag`。根据实际 `source`、`kbId`、已有文档/同步信息判定，支持空、纯 Agent、纯 RAG、混合。空应用优先展示 Agent 导入与独立 RAG 入口；不以 `kbId` 缺失断言“纯 Agent”。不强制给旧行补 `kind`。
- 复用 `POST /api/projects` 和 `/api/projects/:projectId/uploads`，显式项目为归属边界；保留 JSON、数组、`{success,data}`、JSONL 和目录上传。`/api/uploads/auto`、`/api/sync` 仍是 RAG 专用。不要按 Agent 名称自动建库。保留 `(project_id, trace_id)` 唯一键与原始 JSON；遇同项目异来源同 ID 时明确冲突，不覆盖另一来源。
- 现有 `schema_migrations` 为 v1、v2。优先复用 `traces.metadata`、`spans.metadata` 及查询派生，派生字段与上传者声明隔离。必须持久化新索引/字段时 O1 说明必要性和旧行默认值，只追加幂等版本、事务内执行并用合成 v2 副本测重启。不得修改已发布迁移、全量重写历史 raw 或自动扫描用户目录。

## 2. 接入与可信证据

Elpis Agent 文件是带 `runId`、`steps` 的记录，常见 `agentName`、`createdAt`、`input`、`output`。RAG 沿用 `traceId` 和原解析器。未知格式明确说明；兼容现有容器类型与逐文件错误隔离。对新增嵌套处理设置深度、总步数与记录数上限，O1 按真实夹具和原有上传上限冻结边界测试，不递归展开任意 `result`。

**时间。** 在项目上传增加可选 `timingMode=auto|interval|legacy-point`，不传等同 `auto`。`auto` 识别有效正区间；相等时间戳不证明采集版本，明确标注歧义，保留旧推算的近似提示。选择 Elpis 2.2 区间模式后，plan/tool/skill/delegation 的有效起止相等仍是实测 0；旧打点按同层前序间隔推算并带 `~`。无效、反向、缺失时间不得伪装精确 0；区分原始区间、推算、不可得。新增来源信息不改变原始下载。相同原文同模式仍幂等；显式切换解释模式时可重新归一化该条并计为更新，不在读取旧记录时静默重算。墙钟为有效起止跨度；并行步骤可重叠，分类累计时长与墙钟分开展示。

**执行。** 计划中的名称、观察文本不算实际执行。工具/技能成功、`TOOL_ERROR`/`SKILL_ERROR` 执行抛错、未注册/参数拒绝、Guardrail 拦截分开。保留旧 `status` 响应语义，新增独立的步骤错误、拦截、最终输出证据。不能因某一步被拒绝就宣称最终任务失败；有最终回答也不等于任务通过。没有最终输出且无终态证据时保持未完成，不擅自推断取消、失败或仍在执行。

**MCP 和 Sandbox。** Elpis 2.2 的 `tool.source === 'mcp'` 是来源证据，MCP 仍是 Tool 的子集，不重复加总。Sandbox 是可选外部适配器，并非框架必然产生的 Step。支持应用显式提供的 Observe 扩展，例如 `step.sandbox = {executionId, operation, status}`；O1 冻结允许字段、状态与长度，标为“应用声明”，不从函数名或结果字符串推断；无标记展示普通步骤。不得要求改框架、启动 Sandbox 或导出输入引用。

**委派。** 复用 `childRunId` 和 `delegation.steps`。`upsertTrace` 目前会收集所有层级的 `linkedTraceId`，反查使用 `LIMIT 1`，需要分别验证直接父子和嵌套归属。按同应用、同 Agent 来源解析 A→B→C，不能把 C 直接挂到 A。嵌套委派只表达其实际父级，缺文件时可显示内嵌树和“未导入”状态。避免父、子、孙各存一份时重复计数或出现环。

- 以根 Trace 为请求单位。每个委派分支优先使用已提供的内嵌明细，缺内嵌明细时才按同项目唯一有效子文件补全；已有内嵌且与子文件不一致则标记冲突，不把两份相加。不能补全时显式显示覆盖不全。
- 父更新撤销旧引用、子后到、删除与按时间清理后，受影响的关系和统计必须一致。没有任何有效父证据的独立文件恢复为根。循环、自指、多父冲突不得随机选父，不得无限展开；O1 固定冲突展示和不计重规则。跨应用同 ID 永不相连。关系派生不要改写原始 JSON。

## 3. API 与指标口径

沿用 `/api` 与 `{success,data}` / `{success:false,code,message}`。不改名、不删除旧字段。由主管在 O1 固定请求、响应及错误样例，后端和 mock 按同一份预期验证。

- `GET /api/projects/:projectId/analytics` 在 `from/to/tzOffsetMinutes` 上追加 `source`、`name`，与 `/traces` 的来源、根名称、起始时间范围一致。`/filters` 返回当前项目可选项；不要把只存在于子链的名称当作根统计筛选项。混合项目可切来源，Agent 专属指标限定 Agent，RAG 召回/文档指标仅用 RAG 数据。
- 复用 `/traces` 的搜索、排序、分页、`hasError`、`includeChildren` 和详情。列表可显式展开子运行，但统计不因此改变。总览、趋势、慢请求、错误排行、模型、步骤分类和费用都必须受相同范围约束。跨项目切换取消或丢弃迟到响应。
- 输出根请求数和分母；运行错误率沿用根 `status=error` / 根请求数；另列含执行错误的根请求占比、被拦截次数、重试和失败步骤数。不同指标不可互换。分母零为 `null`。沿用最近秩分位数，仅统计有效耗时并标明样本数。
- 用量从可核验的独立调用计一次，不把根汇总、委派汇总、内嵌步骤与独立文件相加。保留 Token 有记录的 0、未记录、仅总量、部分记录的差别。按每百万输入/输出 Token 配价；无报价、缺用量明细不得按 0 计费，部分可计价显示下界，默认模型估算带标记。沿用 `complete/partial/unknown/no_usage`、货币与设置，不内置实际供应商价格。测 `Pricer`、SQL 聚合和 UI 的一致性。

### O1 固定最小验收数据

1. `orders`：A→B→C，根文件内嵌完整子树，并另有 B、C 文件。三个 plan 分别记录输入/输出 `100/20`、`40/10`、`10/5`，每个均显式标同一合成模型。汇总根请求 **1**，输入 **150**、输出 **35**、总量 **185**。合成单价每百万输入 2、输出 4，预期费用 **0.00044**，未配价应显示未知。重复、乱序及只上传完整 A 结果一致。移除内嵌明细但保留引用需验证补全与缺失分支。
2. 一条根含两个并行调用，起止为相对根开始 `[0,100]`、`[20,80]` ms，其他步骤都在该区间内。墙钟 **100 ms**，步骤累计 **160 ms**。另加一个实测 0 ms、旧打点、逆序时间、缺时长及一个 Guardrail 后修正成功的样例。
3. `classify` 与 `orders` 复用 `runId`，缺 usage；混合项目各一条 Agent 和 RAG 根记录，切换来源后各仅 1 条。补齐历史 RAG 上传、同步、文档、对比、原始下载的兼容基准。
4. 使用 [spec 中的订单失败与修复](spec.md) 两条记录，配套 Eval 批次及来源映射；另测未知错误结构、只有计划、失败重试、空回答、无回答、缺子证据、超过 Eval 限制。使用合成隐私标记验证外发边界。

## 4. 与 Eval v1 的最小交接

选单条 Agent 根运行，不做实时联动。建议增加 `POST /api/projects/:projectId/traces/:traceId/eval-preview`，只计算不留存，不向 Eval 发网络请求。输入为人工填写的 `suite`、`variant`、稳定 `caseId`、脱敏任务输入、`assert`，以及可选的**人工确认后填写**的脱敏回答。返回 `{batch, origin, warnings}`；在 UI 二次确认后分别下载 `batch` 和 `origin`。原始下载仍是独立的原有功能，不能当作脱敏导出。

- `batch` 严格遵守已发布到仓库的 Eval v1 格式：`schemaVersion:1`、可选 `synthetic:true`、`suite`、`variant.label`、`cases:[{caseId,input,assert}]`、`observations:[{caseId,output?,steps?}]`。仅支持 `stepsCalled`、`stepsSucceeded`、`outputNotEmpty`、`outputContainsAny`。规则不由 Observe 评判。两批版本必须复用稳定用例与规则，不能直接用每次变化的 runId 当 caseId。
- 服务端按允许字段投影 plan、tool/skill 名称和允许的 `error.code`、嵌套 delegation.steps。不得把被拒绝的计划变成调用，不把未知错误删掉变成功。无法无损表示所需证据时拒绝这次导出或明确省略整类证据并提示未评，不能把缺证伪造成 `steps:[]` 或 `output:""`。不自动填入原始输入、输出、参数、模型上下文、错误全文、文件路径或 Sandbox 引用。
- `origin` 单独记录 `projectId`、源 `runId`、`suite`、`variant.label`、`caseId` 与可选投影位置映射，仅本地追溯。不要在严格的 Eval 批次中添加追踪字段，不伪造 Eval 报告 ID。无自动回写和双向跳转承诺。
- O1 以 Eval `a968e5d` 的 `app/domain/agent-eval.ts`、`agent-import.ts` 为准，核对 ID、错误码、文本长度、64 KiB、100 题、每题 100 步、4 层和输出 8192 单元等限制。只读核对已有源码或产物，**不能在 Eval 仓库安装、构建、启动或写文件**。O4 用本仓隔离验证器调用既有可用的 Eval 校验/评分/对比函数；缺依赖或版本不符时报告未验证，不能用自写替身宣称互通。

## 5. 控制台、静态站与回退

- 建议以 `/projects` 和 `/projects/:projectId/...` 为主入口，先验证再切 `/`。兼容 `/kbs`、`/kb/:projectId/*`、`/p/:projectId/*`、`/compare`、详情 ID、查询和 hash；用命名路由统一生成链接。Agent 场景不显示空的召回、知识库同步或文档面板，混合项目保留 RAG 功能。保留原英文默认与中文切换。
- 复用 `dashboard/src/api.ts`、`mock/demoApi.ts`、`lib/trace.ts`、`ProjectLayout` 和现有页面。静态站只展示审核过的合成/已脱敏数据；Agent 新演示默认只读，原有内存模拟操作明确标识、刷新重置，不接收真实上传、不读本机目录、不调用真实 API。展示两类 Agent、失败重试、委派和原有 RAG 路径。官网保留「在线体验」和 Demo 左上返回官网。
- `npm run build` 与 `npm run build:demo` 都写 `dashboard/dist`。主管串行执行，先验收正常构建，再以 `VITE_BASE=/elpis-observe/demo/` 验证静态资源、深链刷新与子路径，最后恢复普通构建。`.github/workflows/pages.yml` 会在推送 `main` 时发布，未经授权禁止触发。
- 回退先恢复旧首页、路由与 mock，再恢复服务端兼容读路径；新增信息保持可忽略。若有不兼容迁移先停止并说明恢复方案，禁止删库重建。旧数据不可读、跨项目串联、重复计费、外发未审核数据或 Demo 请求真实 API 时停止放行，修复复验后继续。
