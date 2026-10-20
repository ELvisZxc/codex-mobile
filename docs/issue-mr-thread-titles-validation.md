# Issue/MR 首问标题验证与性能审查

## 范围与提交基线
部署基线 cbd1e78；设计 26b898c；冻结契约 5a54f6d。独立 topic/zxc/issue-mr-thread-title 工作树直接实现，没有编辑计时工作树、安装依赖、推送、创建 PR/MR 或部署服务。

## 需求到实现与验证
| 条目 | 生产实现 | 证据 |
| --- | --- | --- |
| 完整首问识别与格式 | src/threadTitle.ts:9 / :32 | 12 个纯格式测试 |
| 模型/提供商与输入上限 | src/server/threadTitle.ts:25 | 7 个服务测试 |
| 临时只读、禁用工具/钩子/MCP、超时 | src/server/threadTitle.ts:70 | 5 个协议契约及 2 个恢复测试 |
| 正常发送不等待、正式名称/缓存 | src/api/codexGateway.ts:3497；src/composables/useDesktopState.ts:4298 | 真实处理器标题契约及 gateway 测试 |
| 手动写入时序与刷新临时名 | useDesktopState.ts:4287 / :4920 | 7 个新增竞态/缓存计数测试 |
| 路由与已有名称优先 | src/server/codexAppServerBridge.ts:7456 / :7951 | 桥接源码审查、临时 worker 实测 |

最终定向命令：
```bash
./node_modules/.bin/vitest run src/threadTitle.test.ts src/server/threadTitle.test.ts src/server/ephemeralThreadTitle.test.ts src/server/ephemeralThreadTitle.recovery.test.ts src/api/codexGateway.threadTitles.test.ts src/composables/useDesktopState.test.ts src/composables/useDesktopState.threadTitleRaces.test.ts -t "issue-aware|ephemeral title|thread title RPC|automatic title native-write|bypasses recent thread-list reuse"
./node_modules/.bin/vue-tsc --noEmit
./node_modules/.bin/tsup
node dist-cli/index.js --help
```
42 项定向测试通过（其余 70 项有意未运行），Vitest 最终 677ms；vue-tsc 退出 0，最终约 10 秒；CLI ESM 构建 73ms、595.19KB，公开入口 --help 退出 0。本包只有 ESM CLI，没有独立 CJS 公共入口，因此使用最近的公开 ESM CLI 入口检查，没有声称 require(CJS) 已通过。没有运行项目全量测试、全量前端构建或浏览器自动化。

## 真实模型和目标运行时
使用现有服务的环境凭据（未打印或保存密钥）、实际模型 openai/gpt-6-sol 和提供商 fasthub。宿主 CLI 0.161.0 验证 5473ms；与 5910 一致的 CLI 0.153.4 独立子进程验证 4437ms。均输出 MR !351 · 一体机验收改动的部署失败回滚审查。两个临时线程在各自状态库中均为零行、sessions/archived_sessions 中均无其文件。没有中断主 app-server 或改变正式服务配置。

## 性能审查
- 正常 turn/start 不等待摘要，标题只是新对话一次独立请求；刷新/加载历史不启动摘要。
- 同 threadId 单飞；每 middleware 最多 2 个摘要 worker，成功结果缓存最多 128；不存在无界队列。
- 模型输入最多 4000 Unicode 字符，摘要 30 字符，响应检查上限 4096，整个 RPC 生命周期最长 45 秒；首问完整文本只用于一次编号识别，不发送附件或历史正文。
- 正常成功路径额外 generate-thread-title、thread/name/set、标题缓存 PUT 各一次。计数来自真实状态处理器的可控 RPC 桩；原生通知先/后到达和重复帧均不额外 PUT。没有做浏览器 Network 抓包或前端帧率测量。
- 不扫描全部聊天历史，只复用已有显式标题缓存。源码与调用计数未发现新增列表请求扇出或刷新时重复摘要。
- 首问全文会在这一次后台请求中传输；模型输入另行截断。这是本功能的单次额外文本开销，不宣称为零成本。

## 审查与剩余风险
冻结文档与契约 SHA256 全部一致；git diff --check 通过；新增错误字符串为英文，中文仅为注释、引用解析或用户标题。
已修复审查发现的写入竞态、临时首句名抢占、启动中审批事件延迟回收和重复缓存请求，均先复现再定向验证。已有对话不批量改名；模型/网络错误、并发上限或超时仍保留临时标题，不影响正常聊天。手工明暗主题/刷新浏览器用例未执行；需要部署后按手工文档验收，不能把本次 CLI/状态测试说成已部署。

## 耗时说明
主要耗时为设计、实现和独立竞态审查；定向测试/类型检查/CLI 构建的直接执行见上。环境排查包含 HTTPS fetch 握手失败后改用 SSH、独立测试进程未继承服务环境凭据；未新增 API key。存在少量命令转义及补充测试 fixture 重试，未触碰正式服务；没有长时间编译或等待正式服务排空。
