# 线程通知实现与验证记录

## 当前结论（2026-10-29）

第一版代码已实现，隔离自动测试和页面检查通过；2026-10-29 通过临时隔离实例由用户使用 Android Chrome 现场确认：页面打开、切换其他 App、锁屏三种状态均收到测试通知。通知代码未部署到 5900，未提交本功能、未推送；临时 5911 实例和临时主机名路由已在验收后停止并恢复原 HTTPS 代理。全部工作由当前主代理完成，未使用 subagent 或其他实现线程。

冻结设计、验收计划中“尚未实现”的文字属于设计阶段快照，保持原样以保留评审指纹；当前状态以本记录为准。不将历史阶段的 documentation-verification.json 作为本次实现通过证据。

- 远端工作树：/root/workdir/codex-mobile-issue-mr-thread-title
- 功能分支：topic/zxc/thread-notifications
- 实现起点/当前 HEAD：a0139c01128d25cd5e61c2d698750a482dfe39af
- 当前已 fetch 的 origin/main：fac2291b0e606c869d4760f56c0f49172214cb79；确认是 HEAD 祖先。
- HEAD 相对 origin/main 包含此前其他功能提交；本通知功能仅是 HEAD 之后的未提交差异，不将此前提交计为本通知功能。
- 本功能无契约 Git 提交；主代理按已评审文件 SHA256 约束实现，CT-01 五份文件均验证未漂移。

## 本次审计补修：漏收开始事件的自动发现

原实现的补查只处理已有 eligible 轮次，已启用但当前名单为空时不会发现新活动；服务恢复或开始帧漏收会导致漏报。新增 3 项补充回归先全部失败，失败均为缺少活跃轮次接管，修复后全部通过：

1. 开始事件漏收时，定时补查从当前 active 快照接管新轮次，其后失败只提醒一次。
2. 服务重建时接管当前仍 active 的新轮次，同线程旧 failed 不产生通知。
3. 同一活跃线程 updatedAt 变化但未收到开始帧时，重新读取并接管当前 inProgress 轮次。

updatedAt 为当前 src/types/codex.ts 的 ThreadSummary/ThreadDetail 数字时间戳，不是臆造的协议字段。派生修订缓存仅保留当前活跃线程，不更改持久化 schema；现有已监控线程修订未变时不读完整历史。实时事件仍为即时主路径，轻量补查约每分钟一次；从未被观察到活动、已经结束的历史轮次仍不会补发。冻结的五份契约文件未改动。

## 实现与验收映射

| 需求 | 实现位置 | 验证与结果 |
| --- | --- | --- |
| NT-01 自动纳入活跃轮次 | src/server/turnNotifications.ts:112、137、198、260 | TN-A02/A03/A07 通过 |
| NT-02 历史结果不重发 | 同文件:102、137、225、260 | TN-A01/A02/A05/A09/A10 通过；历史 failed 不建立资格 |
| NT-03 正常完成保留五分钟 | 同文件:15、102、243 | TN-A06/A07 通过；通知不等待五分钟 |
| NT-04 失败一轮只报一次 | 同文件:182、198、225 | TN-A04/A05/A08/A11 通过；不维护永久错误监控池 |
| NT-05 总开关与分类、排除中间状态 | 组件 ThreadNotifications.vue:12；服务:216、232、240 | TN-A12/A13、类别偏好、模型 fallback 补充用例通过 |
| NT-06 每浏览器独立、同端多窗口去重 | 服务:254、297；public/notification-worker.js:56、72 | TN-A14/A15、endpoint 身份迁移通过 |
| NT-07 系统通知和后台 Push | src/api/turnNotifications.ts:62；worker:56、92 | 协议/展示器模拟与真实加密测试通过；Android Chrome 页面、切 App、锁屏三种状态均由用户现场确认收到 |
| NT-08 停用只影响当前端 | 服务:137；API:82 | TN-A09/A19 通过 |
| NT-09 单路径、有界重试、恢复去重 | 服务:169、297、335；worker:7、56 | CT-01 失效/耗尽后降级 page，原合格事件 ID 保留；worker 重建去重通过 |
| NT-10 有效期、隐私、点击同源线程 | 服务:25、102、250；worker:47、104 | TN-A20、敏感预览不进入锁屏标题、密文篡改拒绝通过 |
| NT-11 区分配置、accepted 与用户确认 | API:112；组件:45、109 | TN-A17/A18 与隔离 UI 通过；未冒充真机已收到 |

源文件行号对应本轮未提交版本；仓库相对路径用于定位，工作树根见上方绝对路径。

## 本轮实际测试

从上述工作树执行，复用原兼容依赖树，web-push 3.6.7 使用本功能隔离安装目录；未修改共享依赖树。新增生产依赖仅用户批准的 web-push，未增加 @types 或其他生产依赖，也未生成受跟踪 lockfile。

### 通知测试：62 / 62

命令：

~~~sh
./node_modules/.bin/vitest run src/server/turnNotifications.contract.test.ts src/turnNotificationWorker.contract.test.ts src/api/turnNotifications.test.ts src/server/turnNotifications.recovery.test.ts src/server/turnNotifications.crypto.test.ts
~~~

- 后端 HTTP 契约 25、worker 契约 7、浏览器 API 12、恢复/性能 15、真实加密/VAPID 3，合计 62 项通过；修复后首次完整通知集 Vitest 耗时 1.00 秒。
- 真实 crypto 测试生成 Web Push 加密请求、使用浏览器侧 ECDH 私钥解密并校验 VAPID 签名，也验证篡改密文被拒绝；**没有向真实 Push 服务发送网络请求**。
- 两类已知错误文案均有覆盖；容量不足依据已核验真实协议，response protection 全量文案目前使用合成 fixture，未取得其真实故障样例。
- 初次续作误用 node --import tsx --test，因仓库未安装 tsx 在加载前失败，不是功能回归；随后使用项目现有 Vitest 重新执行，未为此新增依赖。

### 直接相关旧回归：137 项通过

~~~sh
./node_modules/.bin/vitest run src/server/threadTitle.test.ts src/server/ephemeralThreadTitle.test.ts src/server/ephemeralThreadTitle.recovery.test.ts src/server/handoffThreadTitle.test.ts src/server/handoffThreadTitle.review.test.ts src/composables/useDesktopState.threadTitleRaces.test.ts src/api/codexGateway.threadTitles.test.ts src/threadTitle.test.ts src/server/codexAppServerBridge.authRefresh.test.ts src/server/codexAppServerBridge.archive.test.ts src/server/codexAppServerBridge.inlinePayload.test.ts
./node_modules/.bin/vitest run src/composables/useDesktopState.test.ts -t 'realtime reconnect recovery|automatic.*title|live error|capacity failure|turn start time|persisted start time'
~~~

第一条 122 项通过（1.07 秒）；第二条仅选择相关 15 项，15 项通过、62 项未选中（0.679 秒）。本轮总计 199 项选中测试通过，不代表全项目单测通过。

### 类型、构建和模块入口

~~~sh
./node_modules/.bin/vue-tsc --noEmit
./node_modules/.bin/vite build
./node_modules/.bin/tsup
node dist-cli/index.js --help
cmp public/sw.js dist/sw.js
cmp public/notification-worker.js dist/notification-worker.js
node --check dist/notification-worker.js
git diff --check
~~~

全部通过。上一轮四个检查/构建/烟测合计约 20 秒，其中前端构建 5.40 秒。本次仅修复后端发现逻辑，前端源码与产物未变；再次执行类型检查、CLI 打包及烟测，共约 12 秒，CLI 打包 78 毫秒。公开 CLI 仅支持 ESM，使用最接近公开运行入口的 --help 模块烟测，未虚称直接 CJS require 通过。通知 worker 7513 字节，确认与 dist 副本完全相同。前端主入口 539.59 kB（gzip 166.81 kB），有 >500 kB 的分块体积警告，未扩展无关拆包改造。

## 性能核验与限制

- 确定性测试输入 1000 条模型 delta：新增落盘 0 次、历史 RPC 0 次。
- 周期对账对仍 active 且 updatedAt 未变化的已监控线程：1 次轻量列表查询、0 次完整 thread/read。开启订阅后即使当前监控名单为空，仍每分钟扫描轻量列表以发现新活动；只对未知或修订变化的 active 线程补读，不从历史终态建立资格。
- 复用现有事件流，不创建新 WebSocket；页面设置刷新有 Promise 合并及响应版本检查。
- 每个在线页面最多每 30 秒触发一次设置兜底刷新（另有焦点/事件驱动）；worker 按 clientId 合并页面事件拉取。没有声称多个页面完全不增加状态查询。
- Push 网络请求不占状态串行队列，每次 10 秒超时、最多 3 次；当前单进程顺序投递，不引入消息队列或分布式协调。
- 新开启/重建会读取当前活跃轮次，终态可读取当前线程详情；没有测量海量客户端/长历史线程的线上吞吐或真实安卓耗电。

## 实际页面检查（不是系统送达）

页面：

~~~text
http://127.0.0.1:4173/output/thread-notifications/ui.html?theme=light
http://127.0.0.1:4173/output/thread-notifications/ui.html?theme=light&case=blocked
http://127.0.0.1:4173/output/thread-notifications/ui.html?theme=dark&case=page
~~~

使用真实 ContentHeader、通知组件、样式及 API 客户端；服务响应、权限、PushManager 和 worker 展示均为 fixture 模拟。不调用真实模型、不连接生产 CODEX_HOME、不授予真实通知权限。

| 检查 | 实际结果 |
| --- | --- |
| 浅色 768x1024 | 白色面板，left=406/right=756，无横向溢出；后台配置显示“尚未确认送达” |
| 深色 375x812 | 面板背景 rgb(24,24,27)、文字 rgb(228,228,231)，left=10/right=365.33，无横向溢出 |
| 权限拒绝 | 拒绝文案只出现 1 次，测试按钮禁用 |
| Push 不可用 | 明确显示页面在线通知，提醒保持页面运行，不显示后台已就绪 |
| 测试 accepted | 显示须当前设备核实；不自动 confirmed |
| 浏览器日志 | 本轮页面检查无 error/warn |
| 清理 | 已关闭 fixture 模拟订阅；临时 viewport override 已 reset；保留隔离 4173 按仓库约定供后续验证 |

截图已保存到本地 C:/Users/elvis/Documents/Codex/2026-10-22/new-chat/outputs/thread-notifications/，并复制至远端 /root/workdir/codex-mobile-issue-mr-thread-title/output/thread-notifications/；均标为隔离 UI 证据：

- ui-light-push-768x1024.png
- ui-blocked-light-768x1024.png
- ui-dark-page-375x812.png

## 审查结论与剩余验收

当前定向审查、隔离实例和 Android Chrome 现场验收未发现必须阻止代码阶段交付的问题；用户确认页面打开、切换其他 App、锁屏均收到测试通知。服务器 accepted 没有被用作设备送达证据。新增日志/错误/持久诊断为英文，中文仅在注释、文档和 UI 展示/翻译；订阅秘密与 VAPID 私钥不进入 patch/日志。状态文件在隔离用例抽查为 0600。

已完成的现场验收：

1. 使用临时隔离入口 `https://115.190.137.213.sslip.io/` 和 Android Chrome 登录。
2. 用户在页面打开状态点击测试并确认收到。
3. 用户切换其他 App 后点击测试并确认收到。
4. 用户锁屏后点击测试并确认收到。
5. 验收完成后停止临时 5911 实例、停止临时代理并恢复原 443 配置；5900 未重启，原 IP HTTPS 入口恢复正常。

剩余范围：

1. 通知代码仍未部署到 5900；本轮只完成隔离实例验收。
2. 真实完成／容量失败／流中断结果通知仍未在生产 5900 上触发，避免在未部署代码的情况下影响用户对话；自动测试已覆盖这些协议路径。
3. 当前约束仍为暂不部署，不更换 5900/5910，不重启持久 5173。未来服务变更前仍须确认所有 active/inProgress 已归零。

已安装线上 CLI 在本轮多次校验均为 SHA256 8a92508f4967010776109921ed3a4fb20000070a7ff4ff94904b9a89a81f55fa；只证明该文件未被本轮替换，不将此指纹核验误称为全线上行为验收。

## 证据文件

远端 output/thread-notifications 下：notification-missed-start-red.log、notification-missed-start-green.log、notification-latest-focused.log、notification-related-regressions.log、notification-desktop-regressions.log、notification-final-typecheck.log、notification-final-frontend-build.log、notification-final-cli-build.log、notification-final-cli-smoke.log、notification-final-preflight.log、notification-final-git-evidence.md、reviewed-contract-sha256-ct01.json。完整补丁基于当前 HEAD，包含新增文件，不包含 output、依赖目录或状态私钥。

耗时分布仅对本次续作有可重复计时证据：有效自动测试约 3 秒，上轮类型/构建/烟测约 20 秒，本次后端补修复核约 12 秒；其余用于源码审查、页面操作、证据整理与 SSH 往返。一次错误测试入口在秒级内失败；没有业务服务等待或循环重试，不据此推算前序实现总耗时。
