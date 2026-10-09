# Ctrl+Enter 一次性 Steer 发送

## 已确认范围

用户于 2026-10-09 确认实现，并授权完成后仅部署至 5910 测试。基线为当前 5910 的 `af68806`；5900 不修改、不重启；不合入 main，不新增依赖。

- 输入框聚焦时，Ctrl+Enter 立即发送当前草稿。本次使用 Steer，不改当前或默认 Queue 设置。
- 无运行中 turn 时按正常新 turn 发送；Enter 发送设置开关不影响 Ctrl+Enter。
- 普通 Enter 遵循现有设置和 Queue/Steer；原有 Cmd+Enter 普通发送行为不改为强制 Steer。
- Shift+Enter 保持换行；含 Shift/Alt 的组合不触发发送。
- 输入法组合确认（包括 keyCode 229）及重复 Enter 事件不发送。
- Ctrl+Enter 优先于文件和 slash 候选确认；普通 Enter 仍先确认候选。
- 空草稿、禁用或不可发送状态继续由既有 onSubmit/canSubmit 拒绝。

## 入口及数据流

```text
textarea keydown
 -> 识别输入法、重复事件和键盘组合
 -> Ctrl+Enter: onSubmit('steer')，只覆盖本次参数
 -> 普通键: 原有候选和输入历史处理，再按设置解析发送模式
 -> 既有 onSubmit/canSubmit，保留图片、文件和 skills
 -> submit payload {mode:'steer'}
 -> App.onSubmitThreadMessage
 -> useDesktopState.sendMessageToSelectedThread(..., 'steer')
 -> 已有 gateway/bridge 处理，不改协议、队列或持久化字段
```

## 模块及命名

在既有 threadComposerInputUtils 中新增纯解析函数，推荐 `resolveComposerSubmitMode`，表示解析一次按键对应的发送模式；候选 `getComposerSubmitMode` / `resolveComposerSendAction`。推荐名称沿用 resolveSlashCommandTrigger 的风格。ThreadComposer.onInputKeydown 调用解析器并提前处理 Ctrl+Enter，不赋值 activeInProgressMode、不调用默认设置更新函数。

无新增 ticker、网络请求、重试、数据库或生成依赖。键盘解析为常量时间；仅合法发送沿用原提交路径。

## 契约矩阵

| ID | 验收行为 | 自动化证据 |
|---|---|---|
| CS-001 | Queue 中 Ctrl+Enter 只发送一次 Steer，下一次普通发送仍 Queue | 真实 Vue handler 的 VM 回归 |
| CS-002 | 开关开/关都支持 Ctrl+Enter；空闲也可发送 | 参数化 handler 回归 |
| CS-003 | 普通 Enter/Cmd+Enter 保留设置与当前模式 | handler 回归 |
| CS-004 | Shift/Alt、IME、229 和 repeat 不发送 | 拒绝矩阵，断言 emit 未调用 |
| CS-005 | 快捷键不被候选吞掉，普通 Enter 候选行为不变 | 文件/slash 候选矩阵 |
| CS-006 | 空草稿及禁用状态不发出 submit | 真实 onSubmit 回归 |
| CS-007 | 同一 payload 保留文字、图片、文件和 skills | 真实 onSubmit 回归 |

## 验证策略与边界

单元测试从真实 ThreadComposer.vue 提取并用已有 TypeScript 编译器执行 onInputKeydown/onSubmit，不复制生产处理逻辑，不新增 @vue/test-utils。复用现有 input utility 测试；部署构建时类型检查。浏览器将验证编译后的真实组件与 5910 页面，优先使用无模型请求的隔离测试页面，避免为测试创建长任务。

性能审计核对单次 keydown 只发出一次 submit、repeat 无重复提交、模式不会持久化修改。UI 没有样式或布局修改。实际发送到外部模型、跨平台实体键盘及浏览器输入法的全部兼容性为 N/A：使用真实 handler 的事件矩阵和浏览器键盘覆盖，不制造模型任务。

## 项目依据

没有匹配 fork 的 approved project profile；依据当前 AGENTS.md、PROJECT_SPEC.md、ThreadComposer props、onSubmit、onInputKeydown 和已有 threadComposerInputUtils 测试建立契约。用户已经确认 Ctrl+Enter 的一次性语义，不扩展为全局快捷键或队列首条消息快捷发送。


## 冻结评审结果

2026-10-09 在未修改生产代码的 af68806 基线上执行 22 条真实 handler 契约：14 条按预期失败、8 条通过。测试草稿的字符串转义问题已在冻结前修正；最后一次运行不存在编译错误、缺少依赖或不真实 fixture 引起的失败。

- CS-001/002：调用真实 onInputKeydown 和 onSubmit，断言 emit 只调用一次、mode=steer、activeInProgressMode 仍为 queue；下一次普通发送仍 queue。
- CS-003：原 Enter/Cmd+Enter 开关及现有 Steer 模式在基线上通过，作为不可回退行为。
- CS-004：真实 KeyboardEvent 字段的结构化 fixture 覆盖 Shift/Alt、isComposing、229 和 repeat；断言 emit 未调用。
- CS-005：使用当前组件的文件/slash ref 字段与真实候选结构；普通 Enter 的 apply 行为在基线上通过，快捷键发送失败仅因为候选优先级未实现。
- CS-006：canSubmit=false 时真实 onSubmit 拒绝提交；共享 canSubmit 计算不修改。
- CS-007：真实 onSubmit 保留既有附件结构，失败仅为 mode=queue 而非 steer。
- 所有条目可反向映射至已确认范围。无生成依赖、后台 loop、协议/权限变化；不需要模型请求完成这些契约。profile 缺失由仓库真实代码和已有测试替代。
- 设计和测试评审通过，冻结后不得因实现失败改写验收预期。部署仅针对 5910，停容器前重新查询所有 thread 状态，并复查历史和 5900 不变证据。
