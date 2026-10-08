# Per-thread reasoning effort

## Prerequisites

- The Codex UI is signed in and has at least two existing threads.
- The model selector exposes more than one reasoning effort.

## Steps

1. Open thread A and select a non-default reasoning effort such as `high`.
2. Leave thread A, open thread B, and select a different effort such as `low`.
3. Return to thread A and confirm it still shows `high`.
4. Return to thread B and confirm it still shows `low`.
5. Refresh the page while thread A is selected and confirm it still shows `high`.
6. Change the global Codex reasoning configuration, refresh model metadata, and confirm the manually saved value remains selected in thread A.
7. Open a thread without a saved value and confirm it uses the current global configuration value.

## Expected result

- Reasoning effort is remembered independently for each thread.
- A saved thread value is not overwritten by page refresh or global configuration refresh.
- Threads without a saved value use the global configuration fallback.

## Cleanup

- Restore the desired reasoning effort for the test threads if needed.


## 边界回归步骤

### 前提

- 使用包含边界修复的版本及同一浏览器、同一站点的两个标签页。
- 准备多个分页线程；记录测试前的全局 effort 和各线程选择，以便恢复。

### 操作与预期

1. 给列表第二页的线程 B 选择 `low`，切回第一页线程 A 后刷新。加载第二页、打开 B 后仍为 `low`。
2. 同时打开两个标签页，再分别在 A、B 中选择 `high`、`low`。两个标签页刷新后均保留对应值。
3. 在新会话选择 `high` 并创建 C；另一新会话选择 `low`。回到 C、刷新后，C 仍为 `high`。
4. 清空测试用的新会话手动值，将全局配置设为 `high`。创建 D 并发送首条消息，请求采用 `high`；之后全局改为 `low`，D 没有手动值时跟随 `low`。
5. 在一个标签页清空 A 的手动选择，确认 B 的保存值不变。
6. 归档一个测试线程，确认只清理它的保存值；模拟归档请求失败时保存值不变。
7. 一个标签页修改 A 的值，另一个已打开标签页离开 A 再进入，应读取最新值。

### 回滚与清理

- 恢复原全局配置及测试线程的手动值。
- 仅归档专用测试线程，不对真实工作线程执行归档测试。
- 本次交付不部署，以上浏览器步骤待部署授权后执行；自动测试使用页面状态重建覆盖刷新恢复。
