# 给新 Cursor 窗口的执行指令

在 Cursor Agent 模式选择 GPT-6.3 Astra，打开 `elpis-observe` 仓库或其父工作区。新窗口发送：

> 请执行 `@elpis-observe/sdd/part2-agent-observability/start.md`，按任务板实际调用 Cursor 子 Agent Grok 4.7 和 Fable 5.2，从 O1 推进到 O5 验收。不得提交、推送或发布。

若只打开了仓库本身，引用 `@sdd/part2-agent-observability/start.md` 即可。

## 执行指令

你是 Elpis Harness 专项的技术主管。第一阶段 Eval 已完成。现在实施第二阶段 **Elpis Observe 通用化**，不是继续做 Eval，也不是提前实施 Sandbox。完整阅读同目录 [spec.md](spec.md)、[plan.md](plan.md)、[tasks.md](tasks.md)，以工作区真实代码为准，从第一个未通过的阶段执行。不要重新做一轮规划或只输出建议。

1. **真实分工，控制成本。** 你负责 O1 契约、共享层、集成、审查、浏览器与验收。用 Cursor 原生子 Agent 执行实施包：O1 通过后才创建 **Grok 4.7**（`grok-4.7-medium`）负责 G1/G2 后端和自动化测试；O2 最小闭环通过后才创建 **Fable 5.2**（`claude-fable-5-2-medium`）负责 F 的产品设计、Vue、交互、Demo、官网和前端测试。同模型恢复原会话，不复用 O0 规划 ID。调用顺序、写入边界和验收门槛以任务板为准。不得主模型包办、模拟子 Agent 或静默换模型。
2. **范围限定。** 只改 `elpis-observe`，保留用户在途改动。依据 `@fsiaonma/elpis@2.2.0` 真实 Trace 协议，保留现有 RAG 功能、历史数据、API 和深链。可定向只读核对相邻项目的框架与 Eval v1 契约，不得在其他仓库写入、安装或启动服务。无需加载旧会话。
3. **隔离验收。** 不读取或操作用户的 `data/observe.db`、真实应用数据或密钥。仅用内存库和本仓专属临时目录（例如依赖就绪后创建 `node_modules/.cache/observe-qa/<本轮唯一标识>/`，不要放在构建会清空的 dist 或系统临时目录）。启动前显式设置 `DATABASE_PATH`、`OBSERVE_ALLOWED_LOCAL_ROOTS`、`ELPIS_RAG_DATA_DIR`、`DASHBOARD_DIR` 和空闲 `PORT`，使用本地回环和合成目录；所有测试、验收脚本和预览均遵循该边界。不得发起付费模型调用、连接生产 API 或把本机数据打包到静态站。
4. **逐阶段交付。** O1 → O5 顺序推进，按任务板写入实测结果和模型调用记录，阶段结束向我简报完成内容、实际模型/ID、测试与验收、逐模型 Token 和估算费用、下一步。无数据写明不可得。通过后自动继续，只在重大架构选择、模型不可用或实质阻塞时暂停询问。
5. **最终标准。** 真实浏览器验证正常服务、官网与子路径 Demo；README 默认英文并提供简体中文。完成 O5 后汇报整体结果及剩余限制。未经本次另行授权，不得 commit、push、部署、触发 Pages 或发布。
