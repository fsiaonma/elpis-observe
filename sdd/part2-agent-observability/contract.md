# O1 · Observe 0.1 增量契约
主管维护本文件、`dashboard/src/api.ts`、验收脚本和 README。G 只写 server/src、server/test；F 只写 dashboard/src（除 api.ts）、dashboard/test、docs。保留其他旧字段和 API。所有命令从仓根用 `sh sdd/part2-agent-observability/qa.sh <command>`；临时文件只在 `$QA`，用 `:memory:` 或合成库。指定全新 `OBSERVE_QA_ID` 可共享一轮目录。无 SDK、外部服务或密钥。

## 1 夹具与接口
Demo 模拟导入经 `api.ts` 命名导出 `simulateSampleImport(projectId, mode)`，只在 mock 构建加载合成模块；普通构建不直接引入模拟数据。
`vectors.mjs` 是前后端测试共享的合成输入与期望（仅测试导入，不打包）。运行 `sh sdd/part2-agent-observability/qa.sh node sdd/part2-agent-observability/vectors.mjs` 生成 orders、classify、edges、fixed 和 rag 目录。旧库复现：在基线 3abfe74 的普通构建中用同一 QA ID 启动，POST 创建 legacy，上传 `{success:true,data:[edges.point,rag]}`，`POST /api/sync` 指向该轮 `$QA/rag`，停机或 SQLite backup 留存 v2 副本。旧值 point elapsed=50 inferred，legacy 两根，另一个 qa-kb 一文档一块。

- `POST /api/projects {"name":"orders"}` → 201 `{"success":true,"data":{"id":"…","kbId":null,…}}`。GET 项目/列表追加 `hasAgent,hasRag:boolean`，后者含真实 RAG 来源、KB、文档或同步。空项目两者 false。只在用户进 RAG 流程时访问 sync/documents/compare。主入口 `/projects`、`/projects/:projectId/...`，保留 plan §5 全部别名、query/hash。Agent 导入用 `api.uploads.send(id,files,timingMode?)`。
- `POST /api/projects/:id/uploads` multipart `files`，可选 `timingMode=auto|interval|legacy-point`，默认 auto。32 MiB/文件、500 文件/请求沿用配置；每文件最多 1000 条，每条最多 10000 步（含嵌套），根为 1 最多 16 层，关联展开也限深限量。仅递归 delegation.steps。JSON/数组/包装/JSONL，保留逐文件和逐条错误；同项目同 ID 跨来源拒绝覆盖（含 auto/sync），同原文同模式 unchanged，切模式 updated。例 `200 {success:true,data:{created:3,updated:0,unchanged:0,failed:0,files:[…],…}}`；非法模式或预览 HTTP 400 `{"success":false,"code":40001,"message":"Invalid timingMode"}`（文字可本地化），缺记录 404/40401。保留独立 raw，禁止将它当脱敏数据。
- 证据：`../elpis` Git **v2.2.0** 包名版本、`app/ai/{contracts/index,trace/trace.service,runtime/langgraph/{agent.graph,langgraph-orchestrator.service},tool/executor.service}.ts`。runId/steps，createdAt ISO，output 仅 finalize；plan/skill/tool/delegation 有毫秒区间，其他步骤可能为结束打点。step.model 是可选应用补充，非必有。合成样例只取消费字段。

## 2 详情与归属
- Agent `TraceSummary` 追加 `hasOutput:boolean`（含空串）、`executionErrors,blockedSteps,retries:number`、`coverage:'complete'|'missing'|'conflict'`（委派证据）、`usageStatus:'complete'|'partial'|'unknown'`。`TraceDetail.timingMode` 同上传，旧行可缺。`Span` 追加 `execution:'planned'|'succeeded'|'failed'|'rejected'|'unknown'`（适用时）、`retry?:boolean`、`mcp?:boolean`、`sandbox?:{executionId,operation,status}`、`ambiguousTiming?:boolean`。派生字段与用户 metadata 隔离。RAG 与历史字段可选。`timing` 保留 recorded/inferred，追加 unavailable（elapsedMs=null）；有效正区间实测，interval 相等实测 0，auto 相等标歧义且如 legacy-point 按同层前序结束/起点估算（~），无有效依据、缺失或反向不可用。墙钟取有效跨度含 createdAt，不能用累计替代。旧行不在读时重算时间。
- plan 不是调用，tool/skill 仅相应 TOOL_ERROR/SKILL_ERROR 是实际抛错，NOT_FOUND、INVALID_ACTION、UNKNOWN_ACTION、GUARDRAIL_BLOCKED 等拒绝另列，guardrail 也算拦截。未知错误不判成功。重试为同运行同类型同名失败/拒绝后的再次尝试（启发式）。保留 status，展示输出证据与错误，不能判任务通过。仅 tool.source=mcp 为 MCP；可选应用声明 step.sandbox 只接受 executionId/operation 非空各 ≤128 字符、status=success|error|blocked，只投影这三个键。不得靠名称推断。
- 同项目 Agent 直接父关系，A 内嵌 B 的 C 属 B（B 文件缺失仍要去重），只给可访问文件跳转。优先非空内嵌明细；无时补唯一子文件；均缺 missing，矛盾 conflict 只用内嵌。按 runId 每分支引用全根只计一次；多父/环/自指拒绝歧义边，涉及文件独立成根，冲突边不计子明细，标 conflict，禁止任意挑父。变动后事务内维护或查询派生，解除引用恢复根。不改 v1/v2 或 raw；复用 metadata 和原表，不需新迁移。回退先旧路由与 mock 再旧服务，只读核对后恢复写入，必要时停机恢复升级前一致备份。

## 3 查询和数字
O3 联调增量：`GET .../traces?hasExecutionError=true` 精确筛 `executionErrors>0`，与执行错误请求卡片匹配，保留原 hasError。TraceSummary 加 `parentTraceAvailable?:boolean`，为 false 时只展示父 ID 和未导入提示，不跳转。相同来源/名称/绝对时间范围应穿透卡片、列表、详情和返回。

Agent 切片的输出卡使用独立 `summary.outputCount`（Agent 根且有 output，含 blocked 和空串），`/traces?hasOutput=true` 同口径。混合未切片仍按旧状态标注，不把 successCount 称作有输出数量。旧 status 不改。
`GET /api/projects/:id/analytics?source=elpis-agent&name=orders` 与 `/traces` 同根起始时间 from/to、根名 name、来源 source，保留 tzOffsetMinutes、原分页排序搜索和 includeChildren；`filters` 不推荐子名。所有分组和明细同范围，RAG 只用 RAG。`analytics.summary` 追加 `latencySamples,executionErrorRequests,executionErrors,blockedSteps,retries:number`、`executionErrorRate:number|null`、`usageStatus` 同上。status=error、含执行错误两种比率分母都是根数，空为 null。分位数最近秩，仅有效样本。旧 stepErrorCount 等保留兼容。

`orders` → `data.summary` 匹配 `expected` 中根数/Token/步骤错误，3 次 plan × 合成价 qa-model 2/4 每百万 = (150×2+35×4)/1e6 = 0.00044，未报价 unknown；`classify` 同 runId，缺 usage，null/no_usage。独立调用计一次，不加委派/根汇总。已记录零与缺失分开；缺拆分不免费，部分覆盖显示下界 partial，默认模型 assumedModel。原有 Cost/Currency。`edges.parallel` 100/160ms，`edges.point` 0/约50ms。混合 `[classify,rag]` 两根分别切片各 1。

## 4 Eval
`api.traces.evalPreview(projectId,traceId,body)` → `POST /api/projects/:id/traces/:traceId/eval-preview`，仅 Agent 根，200 data `{batch,origin,warnings:string[]}`。严格请求见 `vectors.mjs:preview`，响应见 `handoff(projectId,false|true)`，仅 variant.label 改 before→after；拒绝 caseId=runId。无持久化/网络。UI 手填脱敏文本，无原值预填；输出可选，未填省略并提示，显式空串与缺失不同；展示预览，二次确认后分别下载紧凑 JSON，编辑后失效。Demo 仅合成预览。

真实 Eval `a968e5d` app/domain/agent-{eval,import}.ts：strict v1，单题（上限100），ID/调用名 `[a-zA-Z0-9_.:-]{1,80}`，suite/variant.label 非空 ≤80、input 非空 ≤2048、output ≤8192 UTF-16 单元，除 output 文本无首尾空白；assert 至少一种 stepsCalled/stepsSucceeded（1–16 个 ID）、outputNotEmpty:true、outputContainsAny（1–16 项非空 ≤128）。每题共 ≤100 步、根层1至4，UTF-8 ≤65536 字节。只投影 plan 的 type、tool/skill 的 type/name/error.code（TOOL_ERROR、SKILL_ERROR、TOOL_NOT_FOUND、SKILL_NOT_FOUND、INVALID_ACTION、UNKNOWN_ACTION、GUARDRAIL_BLOCKED）及 delegation.steps。未知/错配错误、无可靠步骤证据、残缺/冲突、越界拒绝或整类省略并 warnings，不能伪造空数组或成功。无原始输入输出、参数、上下文、路径、错误全文、Sandbox、私有标记。origin 单独仅 projectId/runId/suite/variant/caseId，不生成报告 ID。
