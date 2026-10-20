# Issue-aware title contract review

## 独立冻结评审
在生产实现前重新对照需求、设计、已安装协议和真实调用链逐项评审，不以首次可运行代替契约成立。origin/main 已刷新为 fac2291；部署基线 cbd1e78，文档提交 26b898c。无匹配的 approved project profile；替代证据来自 AGENTS.md、PROJECT_SPEC.md、现有源码和 CLI 0.153.4 的 ThreadStartParams/TurnStartParams 能力。

## 映射与证据
- TT-01/02 -> src/threadTitle.test.ts：真实 GitLab/GitHub URL、明确文本、长首问、Unicode/空摘要；期望独立于实现。
- TT-03 -> src/server/threadTitle.test.ts：模型/提供商按真实新建响应字段捕获；单飞、限制、失败、有限缓存与输入截断差异。
- TT-04 -> src/server/ephemeralThreadTitle.test.ts：真实 config/read、thread/start、turn/start 与 item/completed、turn/completed 数据形状；临时/只读、禁用工具/MCP/钩子、失败/超时/清理。
- TT-05/06 -> src/composables/useDesktopState.test.ts 的 automatic issue-aware thread titles：复用真实处理器及既有 API 桩，覆盖非阻塞、完整输入、正式名称/缓存、手动竞态、失败和历史刷新。
- TT-07 -> src/api/codexGateway.threadTitles.test.ts；真实 rpcCall 接口及现有 route/gateway 源码。后端已存在的空返回分支必须替换，不另建公开接口。
- TT-08 -> 单飞/最大两 worker/缓存上限/协议超时测试及设计中的请求数审计，无列表全历史读取。

## 草稿执行结论
定向命令仅执行新增标题契约。旧实现出现三个待新增模块的缺失，以及完整输入/模型参数/正式命名/失败后不假持久化的四个预期断言失败；四个共享安全场景已通过。未发现依赖安装、语法错误、fixture 类型语义冲突、真实等待或环境故障。没有通过篡改旧生产接口让测试失效。

## N/A 与冻结
无迁移、分布式状态、子任务交接、新依赖或批量旧标题任务。没有待用户决定项。文档、五个契约文件和本评审冻结；后续补充测试可另建文件，但不得反向修改这些期望。主线程直接实现，不创建额外用户聊天。
