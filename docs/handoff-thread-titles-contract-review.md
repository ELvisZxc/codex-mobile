# 接手任务标题契约冻结评审

2026-10-21，依据用户“补上吧”确认的接手任务命名范围独立复核。实现仍为空；未读取生产实现来改写测试预期。本线程直接实现，不进行子线程交接。

| 条目 | 契约与证据 | 结果 |
| --- | --- | --- |
| HT-01 接手意图与唯一来源 | 4 种有效链接、3 种拒绝输入、自引用和重复引用 | 通过 |
| HT-02 只读且校验身份 | readThread 注入调用计数；身份不匹配、无效包装均降级；bridge 只能绑定 thread/read | 通过 |
| HT-03 最近任务语境 | 真实 userMessage.content / agentMessage.text fixture；忽略 commandExecution、reasoning、引用和围栏代码 | 通过 |
| HT-04 明确编号与歧义 | 首问 MR !512 覆盖来源 !411；较新任务覆盖历史 !379；多 MR 不猜；来源标题回退 | 通过 |
| HT-05 降级与并发 | 4 种来源异常、fake timers 5 秒边界、迟到结果、单飞缓存和 2 个任务上限 | 通过 |
| HT-06 有限读取与输入 | 普通输入 0 次读取；同 ID 1 次；大历史只保留最近上下文且输入 <= 4000 Unicode 字符 | 通过 |

## 真实类型与基线
- 无 approved profile 精确匹配 ELvisZxc/codex-mobile，直接核验 AGENTS.md、PROJECT_SPEC.md、原生 API 返回和现有 threadTitle.ts。
- 当前真实 thread/read 返回 {thread:{id,name,turns:[{id,status,items}]}}；用户文本为 content 的 text 项，助手为 agentMessage.text；工具结果不是 agentMessage。
- 当前主 app-server 的 RPC 包装 callRpcWithArchiveRecovery 可复用；bridge 原有显式标题缓存检查、前端命名修订检查和序列化原生写入不修改。
- 现有 42 项标题定向契约已覆盖手动名称优先、失败不影响发送、临时会话无工具和模型提供商，不复制这些测试；完成时运行相关回归。

## 草稿执行证据
- 命令：./node_modules/.bin/vitest run src/server/handoffThreadTitle.test.ts
- 共 22 项：14 failed / 8 passed；耗时 222ms，进程退出 1。
- 失败均为未读取来源、未加入来源上下文或未添加来源 MR 前缀；无解析/导入/fixture 错误，没有真实等待和死循环。
- 生产文件 src/server/threadTitle.ts、src/server/codexAppServerBridge.ts 尚无 diff。
- 8 项通过证明已有原首问编号和拒绝/异常降级基线，不将它们当作新增行为已实现。

## N/A 与范围
没有 UI 样式、聊天链接渲染、模型配置、认证、Docker 启动或正常聊天发送流程修改，因此不扩展到浏览器主题/TestChat/provider Docker 矩阵。没有 migration、submodule、生成文件或新依赖。来源多跳递归和旧对话批量改名不在确认范围。

本评审在首次生产修改前完成，矩阵覆盖完整、fixture 成立，无待决定项。设计和本契约一并冻结；实现后不修改这些文件。发现契约错误则显式解除冻结并重新评审。
