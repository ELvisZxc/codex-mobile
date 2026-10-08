# Per-thread reasoning effort preference

## Scope

Remember a manually selected `model_reasoning_effort` independently for each Codex thread in the browser UI.

## Confirmed behavior

- A manual selection is saved under the current thread ID.
- Returning to a thread restores its saved selection, including after a page refresh.
- A thread without a manual selection uses the current app-server `config/read` value as its fallback.
- A manual thread selection takes precedence over later global config refreshes.
- The new-thread composer uses a separate `__new-thread__` context until a real thread ID exists.
- Invalid or malformed saved values are ignored and fall back to the global config.
- Persistence is browser-local; server-side synchronization across devices is out of scope.

## Data contract

Storage key:

```text
codex-web-local.selected-reasoning-effort-by-context.v1
```

Example:

```json
{
  "thread-id": "high",
  "__new-thread__": "medium"
}
```

## Resolution order

```text
thread-specific saved value
  -> new-thread saved value
  -> app-server config/read reasoning effort
  -> existing frontend default
```

## Non-goals

- Do not change the Codex CLI or app-server protocol.
- Do not persist completed turn parameters separately from thread history.
- Do not synchronize this preference between browsers or devices.
- Do not change model, collaboration mode, queue, steer, or approval behavior.

## Acceptance matrix

| ID | Requirement | Contract test | Acceptance |
|---|---|---|---|
| RE-001 | Manual effort is isolated per thread | `useDesktopState.test.ts` | Thread A and B retain different selections after switching |
| RE-002 | Saved effort survives page recreation | `useDesktopState.test.ts` | A recreated state restores the thread value |
| RE-003 | Saved effort wins over global refresh | `useDesktopState.test.ts` | Later `config/read` changes do not overwrite a manual value |
| RE-004 | New-thread preference is used as fallback | `useDesktopState.test.ts` | A thread without a specific value inherits `__new-thread__` |
| RE-005 | Invalid saved values are safe | `useDesktopState.test.ts` | Invalid values fall back to global config |

## Review status

Design confirmed by the user before implementation on 2026-10-08. Contract tests were run against the pre-fix implementation and failed only for the missing persistence behavior.


## 边界修复设计（2026-10-08）

用户确认修复审查发现的四项问题，不合入 `main`，暂不部署。本期只修改前端 reasoning effort 状态及其直接相关测试，不改变模型、Queue、Steer、Plan、图片或计时协议。

### 数据流与职责

```text
下拉框手动选择
  -> useDesktopState.setSelectedReasoningEffort
  -> 读取浏览器中最新的 context map
  -> 仅修改当前 context，保留其他标签页的 context
  -> localStorage 写回 + 更新当前页面内存

页面进入 / config/read 返回
  -> 恢复当前 context 的手动值
  -> 没有手动值时使用缓存的全局默认
  -> 全局配置尚不可用时使用既有前端 medium 兜底

新会话发送
  -> 在 thread/start 前捕获新会话的手动值
  -> thread/start 返回真实 threadId
  -> 仅把捕获的手动值绑定到真实 threadId
  -> 切换当前线程，沿用默认值解析并发送 turn/start

线程分页加载
  -> 未加载的线程不代表已删除，不删除其 reasoning effort
明确归档成功
  -> 仅删除被归档线程的 context
归档失败
  -> 保留保存值
```

### 最小实现边界

- 继续使用 `codex-web-local.selected-reasoning-effort-by-context.v1`；不迁移存储格式。
- 复用现有 `writeSelectedReasoningEffortForContext`，将整表覆盖改为读取最新表后更新单个 context；存储不可用时沿用内存，不抛出异常。
- 不再根据加载中的线程列表清理 reasoning effort。项目隐藏或列表分页不代表线程删除；仅在明确归档成功后清理该 context。
- 新线程只固定用户手动选择，不能把全局默认误保存为手动选择；无手动值的线程仍能跟随后续全局配置。
- 在切换线程及配置刷新时读取最新浏览器状态，使另一个标签页已经写入的值能够恢复。
- 不添加后台循环、存储轮询、网络请求、依赖、锁或服务端同步。
- 同一 context 的顺序写入采用最后一次选择；不承诺两个标签页真正同时进行 read-modify-write 时的事务隔离。本期修复陈旧内存整表覆盖，不引入跨标签页锁。

### 命名与复用

推荐 `defaultReasoningEffort` 表示全局默认，与 `selectedReasoningEffort` 的当前值分开；`globalReasoningEffort` 是可选同义名，但 default 更符合 fallback 职责。保留既有 `setSelectedReasoningEffort` UI 入口，内部使用 `saveSelectedReasoningEffortForContext` 更新一个 context；不新增公开 API。

### 新增验收矩阵

| ID | 场景 | 自动测试 | 预期 |
|---|---|---|---|
| RE-006 | 第二页线程尚未加载 | preserves saved efforts for threads on unloaded pages | 保存值仍存在 |
| RE-007 | 两个已打开标签页分别修改线程 | preserves other tab preferences when saving a context | 两个值均保存 |
| RE-008 | 创建前手动选择，后续新会话改值 | binds a new composer manual effort to the created thread | 原线程仍保持创建时的手动值，重建状态后仍可恢复 |
| RE-009 | 新线程没有手动值 | uses the global effort for a new thread without persisting it as manual | 首次请求采用全局值，并继续跟随全局更新 |
| RE-010 | 一个标签页清空当前选择 | clears only the current context across tabs | 不删除另一线程的保存值 |
| RE-011 | 归档成功与失败 | clears a saved effort only after a successful archive | 成功删除指定 context，失败保留 |
| RE-012 | localStorage 不可访问 | keeps in-memory efforts when browser storage is unavailable | 内存选择及切换仍工作 |
| RE-013 | 另一个标签页更新同一线程 | restores another tab latest effort when reentering a thread | 重新进入时读取最新值 |
| RE-014 | 连续手动选择 | persists manual efforts without additional RPCs | 每次选择至多一次存储写入，不新增 RPC |

### 性能与不适用项

手动选择继续进行一次 JSON 读写，开销随已保存 context 数量线性增长；没有每秒写入、重复网络请求或后台 fanout。测试用存储写次数和 RPC mock 验证调用数量。实际浏览器 profiler、主题截图、Docker 打包和认证矩阵不适用：本期没有样式、布局、认证、运行时或包入口变更，不启动验证服务器，不接触正在运行的 5900/5910。

### 契约评审依据

项目 profile 没有匹配 `ELvisZxc/codex-mobile`；使用当前仓库 `PROJECT_SPEC.md`、现有 context helper、gateway 的 `startThread/startThreadTurn` 类型和 Vitest mock 作为直接依据。契约必须先在基线复现失败，且不依赖墙钟等待；冻结后只修改生产实现。


### 冻结评审结果

- RE-006 到 RE-014 与测试一一对应；RE-011 分为归档成功与失败两个参数用例，其余共享行为由现有 RE-001 到 RE-005 验证。
- 2026-10-08 在 `b2efa67` 生产基线上运行 reasoning effort 测试：7 个断言失败、8 个通过；失败分别对应分页清理、陈旧标签页覆盖、新线程绑定、全局默认、单 context 清空、归档成功清理及另一个标签页的最新值恢复。不存在编译错误或环境依赖导致的假失败。
- 页状态重建、新会话创建、两个页面实例及 gateway mock 均复用本仓库既有测试机制；`nextCursor`、`threadId`、`ReasoningEffort` 和 gateway 响应符合实际类型。
- 存储故障、归档失败和请求数量场景通过，作为实现时必须保留的边界；没有复制图片或计时测试。
- 性能审计使用 100 次手动选择的写入计数与 RPC mock，不依赖 sleep。UI、Docker、认证及服务端同步项为 N/A，理由见本设计性能与不适用项。
- 没有待用户决定的新增范围；用户已授权修复四项问题及其最小安全边界，不部署、不合入 main。冻结后设计与测试文件不得由实现修改。
