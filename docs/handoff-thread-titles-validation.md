# 接手旧对话标题实现验证

## 基线、范围与实现映射
基线 2626fc69f6a4914770b05f992115692aa2b6bd65；设计 a4b384b；冻结契约 69fea407644b95644af86c54b380aaa109972f92。功能分支 topic/zxc/handoff-thread-title，在原独立工作树中切换后开发；没有改动其他工作树。没有匹配的 approved profile，按设计文档中的真实源码和协议证据验证。

| 条目 | 实现 | 验证 |
| --- | --- | --- |
| HT-01 接手唯一来源 | src/server/threadTitle.ts:32 | 4 种来源路径、3 种拒绝、自引用与重复引用 |
| HT-02 只读和身份 | src/server/threadTitle.ts:59；codexAppServerBridge.ts 的 readThread 注入 | 身份不一致/异常拒绝，真实来源 rollout 指纹不变 |
| HT-03 最近任务上下文 | src/server/threadTitle.ts:39 | 工具/推理/引用/代码过滤及真实两个来源 |
| HT-04 编号与质量 | src/server/threadTitle.ts:48 / :168 | 首问编号优先、歧义保护、Markdown、重复前缀及任务摘要指令 |
| HT-05 降级与竞态 | src/server/threadTitle.ts:110 | fake timers、迟到来源、单飞；原有手动名称竞态回归 |
| HT-06 有限开销 | src/server/threadTitle.ts:59 | 12 条文本候选、4000 字模型输入、普通请求零读取、同新 ID 一次读取 |

## 实际执行
```bash
./node_modules/.bin/vitest run src/threadTitle.test.ts src/server/threadTitle.test.ts src/server/handoffThreadTitle.test.ts src/server/handoffThreadTitle.review.test.ts src/server/ephemeralThreadTitle.test.ts src/server/ephemeralThreadTitle.recovery.test.ts src/api/codexGateway.threadTitles.test.ts src/composables/useDesktopState.test.ts src/composables/useDesktopState.threadTitleRaces.test.ts -t 'issue-aware|ephemeral title|thread title RPC|automatic title native-write|bypasses recent thread-list reuse|handoff title'
./node_modules/.bin/vue-tsc --noEmit
./node_modules/.bin/tsup
node dist-cli/index.js --help
```
70 项定向测试通过，70 项非目标测试明确跳过；没有运行全量单测或全量前端构建。CJS 无独立公开入口，使用本包实际 ESM CLI --help 冒烟检查，不声称 require(CJS) 已验证。CLI 构建 599.85KB（基线 595.19KB），增量约 4.66KB，无新依赖。

## 隔离真实验证
使用同一代码的真实 HTTP 处理器，绑定 127.0.0.1 的随机端口；一致性备份状态库至隔离 CODEX_HOME，继承现有服务环境凭据但不打印、不交付凭据。宿主 CLI 0.163.0，原有模型/提供商；没有启动正常聊天 turn、改名来源或修改生产服务。

- 首问只有“接手/thread/01a15804-9259-7fb2-97b8-0665d34e51f5，继续任务”：生成 `MR !411 · Claude Code切换模型时同步上下文窗口`，耗时 6.136 秒；缓存 0.002 秒。来源历史文件指纹未变。
- 首问只有“接手/thread/01a15853-f081-7240-a1e2-b37ac79cc186，继续任务”：生成 `MR !410 · 多客户端凭据自动续期与helper超时`，耗时 5.994 秒；缓存 0.002 秒。来源历史文件指纹未变。

隔离状态库线程 ID 集合不变，新增持久化线程为 0。测试服务已关闭，没有监听公开地址。首轮真实验证发现重复 MR 前缀和流程式摘要，先补 4 项失败回归再修复；另补 2 项真实临时协议指令测试，冻结契约未改。

## 性能与审查结论
- 普通首问不读取历史，现有正常发送路径不变；不新增列表/历史刷新请求。
- 明确接手才读取一个来源，复用正在运行的主 app-server；未调用来源 resume、archive 或 name/set。只读 wrapper 的恢复分支只处理 turn/start 或 archive，thread/read 不触发修改。
- 来源读取置于现有单飞和 2 任务限额之内；最多等 5 秒，迟到结果不启动第二次摘要。随后模型生命周期仍由原有 45 秒上限回收。
- thread/read 的原生返回仍可能含完整来源历史，只有一个明确来源而非所有会话扫描；本次没有声称其内部 JSON 负载为零。仅提取最近至多 12 条正常文本、每条至多 1200 字，模型输入最多 4000 字。
- 新增文件和函数职责注释使用中文；新增错误/诊断字符串为英文；模型指令为英文。无生成文件、依赖或数据库变更。
- 手动标题前后核验和原生命名写入序列不变，并回归相关用例。

## 当前交付边界
代码和定向验证已完成；本轮没有部署、重启或改名任何现有真实对话。验证结束的活动快照：5900 仍有 2 条活动对话，5910 为 0；不得为上线打断活动 turn。5910 保持不动。已有泛标题不批量覆盖，新逻辑仅在新的后台命名请求生效。未执行浏览器自动化或手工主题截图。

## 耗时分布
- focused-final：1.38 秒，退出 0。
- typecheck-final：12.12 秒，退出 0。
- cli-build-final：0.41 秒，退出 0。
- cli-smoke-final：0.16 秒，退出 0。
主要工作时间为基线和契约评审、实现与真实来源摘要质量复核。环境重试包含一次草稿 shell 长文本转义错误、临时打包入口不存在及多层 shell 转义，改为独立脚本并复用已有 tsup/esbuild；未安装依赖，未触碰生产服务。没有等待活动对话排空或运行全量构建。
