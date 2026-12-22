# Elpis Observe · O5 本地验收记录

2026-12-23（UTC+8）。**O1–O5 通过，交付在工作区，未发布。** 基线 `main` / `3abfe74d2cf77a161486c08b30856789735ba171`，0.1.0；进入时 `sdd/` 已存在且未跟踪。未更改依赖、锁文件、工作流、迁移版本或其他仓库。旧数据只用旧构建生成的合成副本，未打开用户数据库。模型调用明细见[任务板](tasks.md)，字段见[契约](contract.md)。

## 变更和复现

- 服务端：应用能力、分源导入、时长与执行证据、直接父链和根树补全、同范围统计、费用、严格单条 Eval 投影。相关测试：`server/test/{api,normalize,o2,g2,o3}.test.ts`。
- 控制台：应用工作台、Agent/RAG 双入口、跨应用切换、筛选回链、委派、人工审核导出、合成 mock。含 `dashboard/test/{journey,demoApi,demoMode}.test.ts`。官网、[英文 README](../../README.md)、[简中 README](../../README.zh-CN.md) 同步。
- Node 22.22.0、npm 10.9.4。沿用依赖，基线 `npm ls` 存在 TypeScript 解析偏差（详见 O1），没有为此变更安装。最终 `npm test` 后端 **74/74**、前端 **130/130**，基线 42/43；普通构建、Demo 构建、恢复构建、IDE lint 和 `git diff --check` 通过。

以下命令从 Observe 根目录运行。选择未用过的 QA ID，两个终端使用相同 `Q`、`OBSERVE_QA_ID`；`qa.sh` 为每次调用分配空闲回环端口，业务数据库、合成 RAG、TMPDIR 均在本仓 `node_modules/.cache/observe-qa/<ID>/`，显式使用 `dashboard/dist`。仅将检查脚本指向自己开启的 QA 服务，勿用于常规服务。

```sh
Q=sdd/part2-agent-observability
export OBSERVE_QA_ID="observeQA-$(date +%s)"
echo "$OBSERVE_QA_ID"
sh "$Q/qa.sh" npm test
sh "$Q/qa.sh" npm run build
sh "$Q/qa.sh" node "$Q/vectors.mjs"
sh "$Q/qa.sh" node server/dist/src/main.js
```

第二个终端，填入上一步的 ID 和最后一个监听端口：

```sh
Q=sdd/part2-agent-observability
export OBSERVE_QA_ID='replace-with-the-same-ID'
sh "$Q/qa.sh" node "$Q/check.mjs" 50414 full
sh "$Q/qa.sh" node "$Q/eval-check.mjs"
```

`check.mjs` 会创建合成应用、导入数据、修改合成模型价格、写两份验证批次；请用新目录复跑。`eval-check.mjs` 需要相邻 Eval HEAD 为 `a968e5dc3e626c024163213f72c28589aff26a55` 且已装 `@fsiaonma/elpis@2.2.0` 和 zod。只读读取该提交五个 TypeScript 模块，在 Observe 进程内转译；实际执行 `preflightAgent`（含 `validateBatch`）、`snapshotOf`、`evaluateAgent`、`compareAgent`，补本地比较上下文，不生成虚假报告 ID。不具备版本和依赖时应报告阻塞，不以 mock 替代。

正常服务验收后 Ctrl+C 停止，再串行执行：

```sh
VITE_BASE=/elpis-observe/demo/ sh "$Q/qa.sh" npm run build:demo
sh "$Q/qa.sh" node "$Q/pages-check.mjs"
# 浏览器打开其输出地址下 /elpis-observe/，完成后 Ctrl+C
sh "$Q/qa.sh" npm run build
```

## A1–A7 实测

- **A1 应用独立。** `http://127.0.0.1:50414/` 空库进入 `/projects`。只填 76 字符长名称建应用，名称输入自动聚焦；浏览器自动化 Enter 未触发原生表单提交，点击按钮完成。内存 `File` 触发真实选择控件的 change，`qa.json` + 损坏 JSON 显示新增 1、错误文件 1。另在 `:63401` 分类应用导入 JSONL 新增 1。批量固定向量通过本机 HTTP 导入。订单和分类复用 `order-root`，分类详情仅 2 步、Token 未记录、无订单工具，Agent 页面资源记录无 sync/documents/compare 请求。
- **A2 证据。** `C,A,B` 乱序和相同内容重导无重复根。浏览器实走 `order-root → order-child → order-grand → order-child → order-root`，保留 `list=hasExecutionError=true%26name=orders`。树键盘 ArrowDown 选中 `s1`；旧 `/p/:id/traces/order-root?span=s2.2&list=name%3Dorders#step` 显示 TOOL_ERROR、MCP、实测 0 ms。`point` 切模式更新一次，约 50 ms；`corrected` 拦截 1、重试 1、执行失败 0；`retry` 执行失败 1、重试 1。并行样例仅显式声明步骤显示 Sandbox。反向/缺失步骤显示不可得。`full.mjs` 验缺失→补全→删除→同形冲突→替换；自动化覆盖重复、清理、环、自指、多父、畸形与上限。
- **A3 统计。** 订单总览、列表、分析 1 根；有输出且含实际失败 1，运行错误率 0%。3 个 plan 计一次，150 输入 + 35 输出，`(150×2+35×4)/1e6=0.00044`。单根未配价 unknown，分类 no_usage，已记录 0+0 显示 $0 且有趋势图；仅 88 总量显示缺拆分；部分 ≥$0.00028、默认模型 $0.00028 带估算提示。`parallel` 墙钟 100 ms、步骤 100+60 ms。混合 2 根，切 Agent/RAG 各 1，后者 Top-1 0.910。空分母 null、blocked 仍有输出、空串与缺失由后端测试锁定。
- **A4 交接。** 在 `:50414/projects/:id/traces/order-root/eval` 前后两版手填 `shipping/shipping-1` 同一输入与规则。初始无预填，确认前两按钮禁用、0 个下载，确认后捕获实际下载锚点的两份 Blob 并阻止写入系统下载目录；紧凑 JSON 与预览完全一致，来源只含 projectId/runId/suite/variant/caseId，无 `QA_PRIVATE`。编辑后预览失效。API 两份批次逐字段匹配 `handoff()`，真实评分器 `elpis-2.2.0/v1`：调用/成功/包含回答由 passed/failed/passed → passed/passed/passed，`valid=1, fixed=1, regression=0, incomparable=0`。缺回答不伪造，控制字符 JSON 转义后超过 65536 字节被 400 拒绝。
- **A5 兼容。** 基线服务 `:52797` 按契约生成合成库，SQLite backup 为 `v2.db`，保留基线 `server/dist` 为同轮 `baseline/`。`legacy-check.mjs` 对该副本执行新版启动、再启动、旧版回读：原 2 根、50 ms inferred、原文、文档、对比和升级后新增应用均可读。独立回归包装 JSON、自动归类、同步未变化 1、1 文档/1 分块/命中 100%、两个库对比；`/kb/qa-kb/documents?range=all#chunks` 保留参数和锚点。未引入 v3，未用生产库。复跑旧库验证须先用基线产物重建上述快照，不能用当前版本生成的空库冒充旧库。
- **A6 浏览器和构建。** Cursor Chromium 1366×900 和 375×812，英/简中，实测应用切换、空状态、加载节点、404/重试入口、深链和历史前进/返回。`:56519` 复验修正的仅总量/零值，`:61395` 验证普通 raw 与删除入口。静态 `http://127.0.0.1:56880/elpis-observe/` 中英文切换、在线体验、8 个演示入口、`demo/#/projects`、分类、混合、RAG、对比、旧 `/kbs` 及 `/kb`、品牌返回。`:61699` 复验内置 Agent 只读、合成下载无 API href；`:63608` 新建演示应用模拟导入新增 1/错误 1、不含文件输入，文档级重载 `demo/?fresh=1#/projects/app-orders/traces/order-root/eval` 恢复初始 5 应用、只读预览。检查路由交互期间控制台无捕获的 warn/error，资源与静态服务日志无真实 `/api`。两种宽度页面无整页横向溢出。普通与静态构建串行；恢复产物已断言无 `demoApi-*` 及子路径前缀。
- **A7 边界。** QA 仅使用合成内容，未操作其他仓库、真实数据、密钥、付费模型接口或生产 API。静态脚本检查未包含本机路径、测试隐私标记、数据库或旧 `aiRadarData.json` 引用。README 同一合成 JSON 由最终解析器核验 120 Token、1 错误、0 ms。验收服务进程已退出，清理本轮 18 个目录；仅保留可复现实验源码与普通构建。

## 限制、回退和发布前

- 不是任意日志适配器、线上回放或结算系统。没有跑真实供应商、真实 MCP/Sandbox 或生产负载；重试是基于证据的推断。仅总 Token 无法绘制输入/输出堆叠；多种缺价原因混合时提示列出可能原因。并非每个旧记录都有新证据。未操作系统文件选择器、操作系统下载或 Eval 的 Web 上传/持久化。IDE 的桌面截图可能被窄侧栏裁切，桌面验收同时使用实际 DOM 尺寸、文本和真实交互。
- 升级前停写并做 SQLite 一致备份（含 WAL 状态），保存原应用版本。先在副本验证。若旧记录不可读、项目串联、重复计费、隐私泄漏或 Demo 请求真实 API，立即停止放行；先恢复旧首页、路由和 mock，再恢复旧服务读路径。核对原文、根数、定价、文档后恢复写入；必要时停机恢复一致备份，保留新增数据另行处理，禁止删库重建。
- 发布前另行授权；在干净环境核对锁文件与平台 TypeScript、重跑测试和两种构建、核查静态清单与基址、浏览器和备份回退。Pages 推送 main 会触发，当前未触发。第三阶段 Sandbox 仅保留应用声明字段，不调度、不启动执行器、不传参数或输入引用；新增协议需单独评审。
