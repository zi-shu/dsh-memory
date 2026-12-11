# 适用于DSH的Rikkahub同款记忆管理功能 插件版

本地 Markdown 记忆库插件。每个会话开始时注入一份记忆清单，模型按需读条目；写入口径只在用户明确要求时触发；整库积累由侧栏「记忆」页手动整理。

编写时间：2026-12-10；v1.0.1 修复：2026-12-11（DSH 0.2.3-alpha.3 起供应商目录改到 `modelController.catalog()`）

## 安装

要求 DSH `^0.2.3-alpha.3`。包里没有依赖、没有构建步骤，`index.js` 与 `client.js` 就是发布物。

- 仓库地址：`install_bundle` 传 `https://github.com/zi-shu/dsh-memory.git`。
- 安装包：从 [Releases](https://github.com/zi-shu/dsh-memory/releases) 下载 `local-dsh-memory-1.0.1.tgz`，用它的绝对路径或 HTTPS 地址安装。资产页面列出该包的字节数与 SHA-256。
- 本地目录：把本仓库放进 profile 依赖，`"@local/dsh-memory": "link:<仓库路径>"`，再把 `@local/dsh-memory` 加进 `dsh.profile.bundles`。

装上后侧栏出现「记忆」图标；库默认建在 `$DSH_HOME/memory`。许可证为 AGPL-3.0。

## 兼容性

| 插件 | DSH | 整理模型下拉 |
|---|---|---|
| v1.0.1 | `0.2.3-alpha.4`（实测）；`0.2.3-alpha.3` 走新接口、更早版本走旧接口兜底（这两段未在真机实测，旧接口分支有单测） | 优先 `modelController.catalog()`，缺该服务时退回 `sessionController.modelCatalog()` |
| v1.0.0 | 只在 `≤ 0.2.3-alpha.2` 有意义（未实测）；`0.2.3-alpha.3` 起目录读不到 | 只认 `sessionController.modelCatalog()` |

老版本的 DSH 不需要留在 v1.0.0：v1.0.1 向下兼容，缺 `modelController` 时自动走旧接口，`engines.dsh` 也与 v1.0.0 相同。只有 DSH `≤ 0.2.3-alpha.2` 且坚持不换插件版本时，1.0.0 才和 1.0.1 等价。

DSH `0.2.3-alpha.3` 把供应商目录从会话控制器搬到设置控制器（Remote 命名空间 `session.modelCatalog` → `models.catalog`）。升级 DSH 后如果下拉变空、页面提示「读不到供应商目录」，就是撞上这次迁移，换 v1.0.1。

## 它做什么

- **注入**：每个会话第一次请求前，把一段带预算的记忆块作为合成用户消息放进上下文（`source.kind = 'memory'`）。内容依次是 `profile.md`、`preferences.md`、条目路径清单、整理状态行、读取规则、写入规则。
- **增量补发**：注入块里记着当时清单的路径集合（放在消息的 `source.paths` 里）。之后每一步都比对一次目录（只 `readdir`，不 `stat`）；目录里出现新条目时，补发一条只列新路径的 `<memory_update>`，插在用户消息之后。插在末尾，前面的消息逐字节不变，所以提示词缓存前缀不受影响。没有新条目就什么都不发。
- 之所以要增量：设计文档 §13 的「注入一次不刷新」会让本会话中途整理出来的条目看不见（实测过：会话开始时库是空的，整理后新条目一直不可见）。增量只补新增，不重发整块。
- **读取**：清单只给路径，模型用现成的 `read` 工具按需读条目，一次最多读 3 个。
- **写入**：只有用户明确说记住、存一下、改一下、忘掉，或说「以后都这样」时才写。固定五步（列类目 → 找最接近的类目 → 没有才新建 → 找同名条目追加或新建 → 查大小超 8 KB 就拆），规则写在注入块里，不新增工具。
- **整理**：侧栏「记忆」页点「记忆整理」，补齐各会话水位之后的新轮次，再跑全库维护（合并同义条目、改名、拆分超限条目、删空类目），结果写进 `.log`。

不做的：定时触发、常驻后台进程、向量检索、云端同步、用户手动勾选注入条目。

## 库结构

```
$DSH_HOME/memory/
  profile.md            关于你
  preferences.md        回复偏好
  preferences/工作目录命名偏好.md     ← 类目目录用英文小写，条目名用中文
  projects/DSH记忆插件开发.md
  people/个人背景与技能.md
  .categories.json      类目目录名 → 中文显示名（记忆页用）
  .state.json           逐会话水位与最近一次结果
  .log                  变更日志
  .settings.json        记忆页保存的设置
```

- 根目录只放两个固定文件，其余条目都在类目目录下，一个条目一个文件。
- **类目目录名只用英文小写短词**（`preferences`、`projects`、`people`、`env`、`topics`…），中文显示名记在 `.categories.json` 里，记忆页显示中文。理由：目录名要跨文件系统、跨操作系统、跨同步工具都稳；条目文件名仍用用户的语言，因为召回靠它。
- 已存在的中文类目不会被拒绝读取；新建类目才要求英文小写。
- 条目正文一行一条，`- [stated]` 开头表示用户亲口说的。
- 单条目上限 8 KB（可调），超了拆成两条。
- 类目名不写死在代码里，模型可以新建；「允许新建类目」关掉后只能往已有类目里写。

## 从哪进

侧栏图标「记忆」→ 记忆页。页内：

| 控件 | 作用 |
|---|---|
| 记忆整理 | 整理待处理会话；超过单次总字符上限先要二次确认 |
| 记忆管理 | 用系统文件管理器打开记忆库目录；打不开就显示路径并尝试复制 |
| 取消整理 | 运行中出现，中止本次整理 |
| 设置（四组） | 整理、注入、存储、安全 |

侧栏图标上有角标：有失败会话或正在运行时显示数量。

## 配置优先级

1. 代码内置默认值。
2. `cordis.patch.yml` 里本插件行的 `config`（给高级用户改默认）。
3. `$DSH_HOME/memory/.settings.json`（记忆页保存的值），优先级最高。

页面保存不重启插件，所以正在整理期间改设置不会中断本次运行。

## 整理的成本控制

| 项 | 默认 | 作用 |
|---|---|---|
| 每次最多会话数 | 8 | 一次点击处理的上限 |
| 每会话轮数 | 12 | 0 表示全部 |
| 每会话字符上限 | 60000 | 超了从最近往回数并截断 |
| 单次总字符上限 | 500000 | 超过要二次确认 |
| 单次操作上限 | 32 | 每次模型输出最多落盘的操作数 |
| 只处理最近天数 | 30 | 0 表示不限 |

点之前先算一次预估并显示出来；跑完把实际结果写进 `.state.json` 与 `.log`。

## 失败怎么处理

- 单个会话失败只跳过并记下原因，继续下一个。
- 写文件失败（权限、磁盘满）整次停止，不继续烧模型。
- 中途被杀：下次启动读到残留的 `running` 记录，显示「上次整理意外中断，已完成 N 个」。
- 用户取消与预算触顶都不算失败，文案分开。
- 命中证件号、卡号的行拒绝落盘，记「拒绝 N 条」。

## 与 AGENTS.md 的分层

| 内容 | 放哪 |
|---|---|
| 命令式规则（怎么干活、别做什么） | `AGENTS.md` |
| 长期事实（你是谁、项目是什么、环境是什么） | 记忆库 |
| 当前任务状态 | 交接卡 |

冲突时以 `AGENTS.md` 为准。

## 接口说明

- 注入挂在 `agent/pre-step` 上，与 `@deepseek-ai/dsh-agent-instructions` 走同一条合成用户消息通道；`source.kind = 'memory'` 是开放的可扩展来源类型，会话恢复时保留。
- 跨会话读取只用 `ctx.sessionQuery`：**先用 `listEvents()` 判有没有新东西，再用 `readSession()` 拿事件正文**。`listEvents()` 返回的 `SessionEventRecord` 只有 `{sessionId, seq, type, time, surface}`，**没有 `data`**——拿它判断「有没有用户发言」永远为假，会让整库看起来 0 个待整理。`readSession()` 返回完整事件，但会做重放校验，所以只在轻量判断通过后才调用。
- 读全文时排除两类事件：`inheritedEventCount` 之前的（属于 fork 父会话，由父会话自己整理）、`surface === 'shadowed'` 的（已被替换，重复摘要会重记）。
- 「正在生成」用 `record.live === true` 加未闭合的 `turn/start` 判断；已落盘的会话即使残留未闭合轮次也照样整理（那是被中断，不是正在跑）。
- 只有注入内容、没有用户发言的会话，会推进水位（记 `applied: 0`），避免每次点整理都重读它的日志。
- 页面数据走本插件注册的 HTTP 前缀路由 `/memory-plugin/api`（auth 为 required），不依赖 Typert Remote 生成。**必须是 handler 路由，不能是 resource 路由**：resource 只服务 GET/HEAD，其它方法在进插件代码之前就被 webserver 以 405 拒掉（`packages/host/webserver/src/index.ts:820`）。
- 模型调用走 `ctx.llm.prepareCall()` + `stream()`，一个会话一次调用，不建独立会话。**派发时必须把 `prepared.config` 原样带回去**：句柄按 `provider / model / reasoningEffort / temperature / maxTokens / stop` 逐字段比对（`packages/llm/llm/src/call-config.ts:66`），少带一个适配器补出来的默认档就会被判「config changed」拒掉。
- 宿主只要求 `webServer` 可选：`ctx.inject(['webServer'])`，没有它插件仍可用于注入。

## 验证状态（2026-12-10）

已实测：

| 项 | 证据 |
|---|---|
| 安装 | `application: applied`，侧栏条目与主面板条目在运行时插槽里可见且 active |
| 注入 | 本会话收到 `source.kind = 'memory'` 的合成用户消息，位置在用户消息之后 |
| 不重复注入 | 同一会话第二次 pre-step 不再插入 |
| 库创建 | 首次运行生成 `profile.md`、`preferences.md`，内容为 UTF-8 |
| 整理写盘 | 模型返回 `write` 操作 → 落盘 `类目/条目.md`，正文带 `- [stated]` 前缀 |
| 水位 | 同一个会话第二次整理为 `nothing-pending`，不重复补记 |
| 预算 | 300 条条目：清单 5986 字符（上限 6000）、总量 6728 字符（上限 20000）、有「已省略 12 条」 |
| 分批 | 20 个待整理会话、批量上限 8 → 完成 8 个、剩 12 个、`outcome = partial` |
| 失败隔离 | 一个会话模型超时 → 记 failure、其余 7 个继续完成 |
| 取消 | 运行中 `cancel` → `outcome = cancelled`，已完成的水位不丢；再点整理只剩未完成的 4 个 |
| 崩溃恢复 | 启动读到残留 `running` 记录 → 「上次整理意外中断，已完成 3 个」 |
| 设置 | 越界值钳制（9999→50、-5→10000），只写用户改动的键，清空库路径回落到默认路径 |
| 模型下拉 | 目录映射、`provider/model` 取值、60 秒缓存、强制刷新、失败退化与错误入日志 |
| POST 动作 | 四个写动作经 handler 路由返回 200；对只接受 POST 的动作发 GET 现在落到 404（说明请求真的进了分发器，没被传输层的 405 拦下） |
| 会话识别 | 4 个模拟会话里认出 2 个待整理：正在生成的（live + 未闭合轮次）跳过、只有注入内容的跳过；fork 继承的父会话消息没有混进转录 |
| 增量读取 | 首次点击 `readSession` 5 次；同一批已整理后再点，`readSession` 0 次（纯水位判断） |
| 模型派发 | 适配器补默认档（`reasoningEffort` / `maxTokens`）后，派发请求逐字段一致；harness 用严格比对模拟 `PreparedLlmCall`，配置不一致会直接抛错 |
| 库迁移 | 在一份真实库副本上跑：3 个中文类目目录改成 `preferences`/`projects`/`people`，中文名进 `.categories.json`；10 个文件的重复 `[stated]` 前缀清掉，59 行事实行数不变；第二次运行无动作（幂等）；中文新类目被拒 `category-not-slug`，英文类目通过并记下 label |
| 增量注入 | 目录不变时一步都不发；追加两个条目后只发一条 `<memory_update>`，只列这两条；提交后再跑不发；再加一条只列这一条；新会话拿到完整块并记下游标 |

未验证：记忆页的实际渲染效果（无浏览器控制，无法目视）。组件已在页面里注册成功，用户截图确认页面能渲染；但模型下拉里的真实供应商列表、改动后的视觉对比、390px 窄窗表现未目视确认。

## 整理用的模型怎么选

页面不让你手填 `provider/model`，而是给一个下拉：选项来自 `modelController.catalog()`——就是输入框上方那个模型选择器用的同一份目录（Remote 上叫 `models.catalog()`），只列当前真的能路由的供应商（有 key、适配器已注册），按供应商分组。

- DSH 0.2.3-alpha.3 起目录挂在设置控制器上；更早的 DSH 没有 `modelController`，插件退回旧的 `sessionController.modelCatalog()`。

- 选「跟随默认模型」则读 `agentDefaultModel` 当前默认。
- 目录读不到时（服务缺失或抛错）退化为手填输入框，并在 `.log` 里留一行原因。
- 目录缓存 60 秒，页面上有「刷新供应商目录」强制重取。
- 不可用的供应商（缺 key、目录拉取失败）收在折叠的明细里，不挡主流程。

## 已知取舍

- 文件名承载语义：清单不扫正文，命名质量直接决定召回；命名规则写进注入块，整理时修正。
- 注入一次不刷新：本轮写的记忆本轮看不到；换来的是缓存不丢。
- 手动触发会漏整理：不点就不积累；注入块里的「上次整理」行让模型可以在会话收尾提一句。
- 整理用单次模型调用而不是完整 agent：省成本、结果可预期，但不会自己读文件再决定要不要写，所以规则全部写进提示词。

## 说在最后

本项目几乎全部工作由 Agent 完成。LLM 为 `DeepSeek-V4.1-Flash`，Harness 为 DSH `v0.2.3-alpha.3`（v1.0.1 修复时运行在 `v0.2.3-alpha.4`）。两个会话完成工作，一个出设计稿 MD 文件，一个 Coding。这种方法可节约 token 用量并提高完成质量。

感谢 RikkaHub 的作者 [@re-ovo](https://github.com/re-ovo)。本项目的原理几乎全部来自 [RikkaHub](https://github.com/rikkahub/rikkahub) 的记忆功能。

---

<div align="center">

### *Human vision. AI precision.*

<sub>人类设计，AI智造</sub>

</div>
