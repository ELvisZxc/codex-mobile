# Issue/MR 首问摘要标题

## 需求、范围与基线
2026-10-20 用户确认本设计，并要求实现及在 Codex UI Git 中提交。新对话标题格式为 Issue #123 · 摘要、MR !351 · 摘要；GitHub pull 使用 PR #编号；没有编号只显示摘要。已有对话不批量改名，手动命名优先。只实现并提交，不推送、建 PR/MR 或部署。

origin/main 经实时 fetch 为 fac2291；当前 5910 部署基线 cbd1e78 包含此前修复且包含 origin/main，无新增上游提交。功能分支 topic/zxc/issue-mr-thread-title 从 cbd1e78 创建，独立工作树 /root/workdir/codex-mobile-issue-mr-thread-title；不碰计时显示工作树的未提交修改。没有适用项目 profile；权威来源为 AGENTS.md、PROJECT_SPEC.md、当前真实源码及已安装 CLI 0.153.4 的协议/能力。PROJECT_SPEC.md 的“尚无命名”列表已过时，以已有 renameThread 和标题缓存为准。

## 现有能力与增量
前端 toOptimisticThreadTitle 暂取首行 80 字；requestThreadTitleGeneration 只发送前 300 字；generate-thread-title 后端固定返回空。复用已有后台触发入口、所选模型/提供商、thread/name/set、名称事件和标题缓存。不新增包、数据库表、外部服务、API key 或 UI 控件。

## 完整调用链
首问发送 -> 立即开始正常 turn 并显示临时标题 -> 异步请求 generate-thread-title（完整首问、threadId、实际 model/provider） -> 从完整首问识别首个明确 Issue/MR/PR -> 仅截取摘要输入 -> 独立只读 ephemeral app-server 会话请求短中文摘要 -> 格式化 -> 再核对手动命名状态 -> 原生 thread/name/set -> 已有标题缓存/通知 -> 侧栏和标题栏刷新，刷新后保留。

摘要任务与正常 turn 同时运行，绝不把摘要问题追加到正常聊天。标题 worker 是独立 AppServerProcess，复用当前 provider/auth/proxy 配置，不订阅到 UI 的正常通知通道。thread/start 显式 ephemeral、只读、never approval、关闭记忆/钩子/项目文档/命令/补丁/网络搜索和已配置 MCP，基线指令仅允许摘要。turn 使用简单 JSON 输出 schema；任何工具/审批事件、失败、超时均丢弃摘要并关闭该 worker，绝不中断正常聊天。默认最长 45 秒；同一 threadId 单飞，成功结果有界缓存，最多两个摘要同时执行，超过上限保留临时标题，不排无限队列。

## 编号与摘要
支持 GitLab /issues/N、/merge_requests/N、GitHub /issues/N、/pull/N，以及 Issue #N、MR !N、PR #N 等明确文本。多个引用取首个出现的明确引用；不把裸数字、IP、端口、版本当编号，不猜分支或提交号。编号识别在完整文本上做，不受摘要截断影响。摘要输入最多 4000 Unicode 字符，摘要最多 30 Unicode 字符，默认简体中文，保留必要标识符；清理控制字符和外围引号/Markdown。只有图片或附件且没有文字时不额外发模型请求，保留临时标题。

## 组件、状态与命名
推荐 extractThreadReference / buildThreadTitle（备选 parseIssueReference / formatThreadTitle）：纯文本识别与格式化，位于共享模块。
推荐 createThreadTitleGenerator（备选 createTitleService / generateConversationTitle）：请求校验、单飞、并发上限、有界结果缓存、错误降级，位于 server/threadTitle.ts。
推荐 runEphemeralTitleSummary（备选 summarizeFirstQuestion / requestTitleSummary）：真实 RPC 生命周期、工具拒绝、超时与 worker 回收。
前端只在新建对话发送路径调用，捕获实际 model/provider；手动改名增加本地修订号，生成前后与原生写入前后核验，避免迟到结果覆盖。已有名称通知和缓存优先；生成失败不写空标题、不触碰旧对话。

## 测试矩阵
TT-01 明确 URL/文本编号、首个引用、普通数字拒绝、完整文本 -> shared title tests。
TT-02 简体摘要格式、无编号、Unicode/空摘要/长度清理 -> shared title tests。
TT-03 实际模型/提供商、4000 字输入、单飞/失败/并发上限 -> server generator tests。
TT-04 临时只读会话、MCP/工具禁用、输出 schema、完成/错误/超时、清理 -> ephemeral runner tests。
TT-05 真 sendMessageToNewThread 不阻塞、完整首问、原生命名和缓存 -> useDesktopState 标题契约。
TT-06 手动改名竞态、摘要或原生写入失败、刷新/旧对话不重命名 -> useDesktopState 标题契约。
TT-07 路由参数契约和已有标题缓存复用 -> server/gateway tests 与真实桥接代码审查。
TT-08 性能 -> 每新对话最多一次摘要、同 ID 单飞、最多两 worker、超时及有界缓存测试/调用链审计；不在列表加载时读取全部历史。

N/A：迁移、分布式协调、全量历史重命名、UI 布局/颜色改动、新依赖。文本沿用现有侧栏和标题栏样式，明暗主题不增改 CSS。未授权浏览器自动化，采用状态/协议定向测试和相关类型/CLI 构建验证；不得把未运行浏览器截图说成已验证。完整项目测试/构建不在本期默认范围。
