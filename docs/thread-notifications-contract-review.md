# 线程通知契约评审

## 本轮阶段
设计已由用户确认，且用户已授权开始开发、明确禁止 subagent。本轮由当前主代理独立核对契约，不创建子代理或其他聊天。

## 证据与范围
- 原生协议 fixture：thread/list 的 status.type=active、thread/read 的 turns[].status、turn/started、turn/completed、error.willRetry，与当前 bridge 及真实容量不足错误一致。
- 通过真实 createCodexBridgeMiddleware 的隔离 HTTP 请求编写 24 项后端契约，不靠不存在模块的导入错误制造红灯。
- 通过执行实际 public/sw.js 编写 7 项 worker 契约，覆盖系统展示、Push、点击、并发去重与 worker 重建。
- 初次完整运行：31 项，30 项预期失败、1 项负向基线通过；失败由缺少接口/通知处理造成，无编译或 fixture 错误。
- TN-A01/02/05/09/10/11 独立覆盖历史结果、当前活跃含旧错、刷新/重连/持久恢复、新订阅、重新开启，不能只靠单个内存缓存。
- TN-A04 启动即失败通过真实 turn/start HTTP 错误验证；TN-A12 采用真实 thread-queue-state 存储层级。
- TN-A14/15 各订阅独立与同浏览器去重分层验证；Push 发送 mock 不调用模型或真实用户端点。
- TN-A16/17/18 的真实 OS、安卓锁屏/切 App、权限及 HTTPS 以浏览器/设备验收为准；Node 合约不冒充真机通过。UI 能力判断与交互测试在前端实现时补充，不能删除手工验收。
- 恢复边界：现有前端模型 fallback 需在适配实现与相关回归中验证，不能仅凭某个 failed 文本推断整个恢复链已停止。

## 接口固定
- GET /codex-api/notifications/status?clientId=...：当前订阅、publicKey、recent 与能力/投递状态，不返回私钥。
- PUT /codex-api/notifications/subscription：clientId、enabled、mode、preferences，Push 模式另传浏览器 subscription。
- GET /codex-api/notifications/events?clientId=...：仅当前订阅的未确认页面模式事件。
- POST /codex-api/notifications/ack：按当前订阅确认 eventIds，不影响其他订阅。
- POST /codex-api/notifications/sync：恢复已接管未结束轮次与有界待投递，不接管旧终态。
- POST /codex-api/notifications/test：服务端完整测试链；accepted 不代表 confirmed。

后端路由沿用 createServer 已有鉴权顺序。事件字段固定为 id、kind、threadId、turnId、title、body、path、createdAt、expiresAt。点击路径使用项目真实 hash router，即 /#/thread/<ID>。

## 冻结与提交边界
本次仅在现有功能工作树由主代理实施，不创建交接 worktree。生产修改前记录已评审设计与契约的 SHA256，后续不得静默改写；若发现契约错误，先记录解除冻结原因并完整复核。未获本功能的单独提交要求前，不自动提交或推送；不宣称已有冻结提交。

## 尚未证明
真实地址/HTTPS、安卓推送可达性和真机系统展示仍待现场核验，不是当前环境已通过的项目。此项不阻止隔离状态机/协议实现，但禁止以模拟测试标记交付已全部完成。

## 契约修正 CT-01：Push 失败不得破坏页面通知最低能力

审查发现早期“失效 Push 订阅直接关闭当前浏览器总开关”的预期，与用户已确认的最低浏览器通知要求冲突。现显式解除原指纹冻结，修正该用例并增加重试耗尽场景：总开关保持启用，仅关闭不可用的后台投递并降级为页面在线模式；既有合格事件沿用同一 ID，不重新扫描历史产生提醒。

此阶段先仅改契约并运行红灯，确认失败仅来自旧行为，再完整复核并记录新指纹；不能将该边界修正解释为允许历史失败回放。其余历史隔离、五分钟、各订阅各一次均不变。

CT-01 红灯结果：两项指定用例均因旧投递行为失败，未发生编译或 fixture 错误。重审确认此修正只保留页面通知最低能力，不扩大历史补发范围。修正后的协议契约共 25 项，worker 契约 7 项。
