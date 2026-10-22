# 接手旧对话时继承任务标题

## 需求与验收
2026-10-22 用户确认“匹配到 thread 的都加上”：只要首问含唯一合法来源引用就尝试继承任务，不再要求接手关键词；普通单词 thread 不触发。原 HT-01 中“无接手意图不读取”的冻结预期在本次确认范围内解除，其余契约不变。

2026-10-21 用户先说明“新建对话，让它读取历史的一个对话，继承并且继续工作”，随后确认“补上吧”。沿用已确认的首问摘要功能，不增加 UI 控件或新的客户端 RPC。新对话首问只有接手链接时，基于来源任务而非“接手继续”措辞命名；识别 MR !411 / MR !410 等来源任务引用。手动标题优先，不改旧对话、不批量补名。

| 编号 | 需求 | 验收 |
| --- | --- | --- |
| HT-01 | 识别唯一合法 UUID 线程引用，不依赖接手关键词 | thread/<UUID>、threads/<UUID> 有无前导斜杠均可，兼容 codex/网页 URL；无效/多个不同引用不读取 |
| HT-02 | 只读明确来源对话，身份必须匹配 | 一次 thread/read(includeTurns=true)，不创建/恢复/归档/改名来源 |
| HT-03 | 来源最近任务上下文参与摘要和编号 | 最新正常用户/助手文本，忽略工具日志/引用块/代码块；较新任务优于旧引用 |
| HT-04 | 明确编号优先及歧义保护 | 新首问明确编号优先；来源同条消息多个不同 MR 不猜；背景/已合并引用不作为当前任务 |
| HT-05 | 保持原有保护和降级 | 单飞、最多两 worker、有界缓存、手动名称保护；读取异常/不匹配/超时降级原首问 |
| HT-06 | 保持有限开销 | 无合法引用的普通首问零额外读取；每个成功接手命名最多一次来源读取；模型输入仍最多 4000 Unicode 字符 |

## 现有能力与复用
基线 /root/workdir/codex-mobile-issue-mr-thread-title，HEAD 2626fc69f6a4914770b05f992115692aa2b6bd65；origin/main 实时 fetch 为 fac2291b0e606c869d4760f56c0f49172214cb79，已为 HEAD 祖先。独立 topic/zxc/handoff-thread-title 分支，本线程负责修改，不创建或委派新的用户聊天。没有匹配的 approved 项目 profile，直接核对 AGENTS.md、PROJECT_SPEC.md、src/server/threadTitle.ts 和现有测试及真实 thread/read 返回结构。

复用 createThreadTitleGenerator 的校验/单飞/缓存/并发限制；runEphemeralTitleSummary 的模型/提供商、临时只读会话及 45 秒回收；复用 bridge 主 app-server 的 thread/read 与归档恢复包装；复用现有前端 requestThreadTitleGeneration、原生命名和手动改名时序保护。来源上下文属于标题后端，不向前端传回历史或增加列表加载工作。

## 完整调用流程
```mermaid
flowchart TD
  A[新对话首问正常发送] --> B[后台 generate-thread-title]
  B --> C{显式标题是否已保存}
  C -->|有| D[保留既有标题]
  C -->|无| E[单飞与并发限制]
  E --> F{唯一合法线程引用 UUID}
  F -->|否| G[原首问摘要]
  F -->|是| H[只读来源 thread/read]
  H --> I{身份匹配且有有效上下文}
  I -->|否或失败超时| G
  I -->|是| J[筛选最近任务文本与编号]
  J --> K[复用隔离临时摘要 worker]
  G --> K
  K --> L[已有前端改名保护和原生持久化]
```

## 组件职责与状态
- src/server/threadTitle.ts：接手引用解析、来源结果校验、上下文裁剪和编号选择；不新增进程、存储或轮询器。
- createThreadTitleGenerator 新增可选 options.readThread 注入；普通调用兼容；来源读取置于现有单飞任务内，不重复读取。
- bridge 只注入既有 app-server 的只读 thread/read，结果仍只有 title。前端、手动改名逻辑不变。
- 来源最多读取一次、不递归追溯接手链、不扫描其他会话；来源读取最多 5 秒，超时后忽略迟到结果，继续原首问摘要。已有模型 worker 最长 45 秒不变；因此接手标题最坏多 5 秒，不阻塞正常 turn。

## 接口与编号策略
readThread(threadId) 返回原生 {thread:{id,name,turns}}；只接受 id 与引用一致的结果，忽略非 userMessage / agentMessage 项。最近至多 12 条有效文本消息、每条至多 1200 Unicode 字符进入上下文候选；最终摘要输入仍限制 4000 Unicode 字符。最新消息优先出现在模型输入中，避免截断丢失当前任务。

编号优先级：新首问显式 Issue/MR/PR > 来源最近可信文本中唯一的明确引用 > 来源标题的唯一引用。忽略引用块、代码块、以及明确说明是历史/背景/已合并的段落；同一候选存在不同编号时跳过，不随意取第一个。没有足够证据只生成任务摘要、不拼接猜测编号。原有普通首问“第一个明确引用”规则保持不变。

来源信息用于提示模型总结被继续的任务，引用编号单独确定性提取后复用 buildThreadTitle 格式化。读取失败或来源无有效任务文本时保留原首问路径。模型仍禁用工具、MCP、钩子和项目文档；本次不让模型自行读取来源或执行它的历史指令。

## 幂等、并发与兼容
同一新 threadId 的重复请求复用同一个来源读取及摘要；成功缓存仍最多 128 个，最多 2 个正在命名的任务（包含来源读取）。原请求 model/modelProvider 不改变。既有手动标题前后检查和原生命名序列化不动。来源字段不新增客户端/持久化 schema；没有新依赖、数据库 migration 或分布式协调。

## 术语和命名候选
| 对象 | 候选 | 推荐与含义 |
| --- | --- | --- |
| 引用解析 | extractHandoffThreadId / parseHandoffThreadReference | 推荐 extractHandoffThreadId，提取唯一来源 ID |
| 上下文解析 | resolveHandoffTitleContext / loadInheritedTitleContext | 推荐 resolveHandoffTitleContext，只读解析任务语境 |
| 读取注入 | readThread / readSourceThread | 推荐 readThread，复用真实 RPC 语义 |
既有 createThreadTitleGenerator / runEphemeralTitleSummary 名称保持不变，没有新的客户端公开接口。

## 范围与待确认问题
已确认范围：支持唯一合法线程引用（无需接手关键词），来源最近任务摘要、编号优先、歧义保护和手动标题保护。N/A：UI 布局/主题/聊天链接渲染没有变更；不触发 TestChat 链接渲染门禁；不运行浏览器自动化、全量单测或全量构建。不更改模型、认证、Docker 启动或正常聊天收发，因此不扩大到 provider/auth Docker 矩阵。只做定向服务/标题回归、类型检查和相关 CLI 构建。

不做：自动从任意后续助手消息持续改标题、旧对话批量改名、多来源选择、跨来源递归、来源不可读时猜测编号。现有泛标题不无条件覆盖，避免误伤手动名称。生产重启必须先确认所有活动任务归零；5910 不动。没有尚待决定的设计项。
