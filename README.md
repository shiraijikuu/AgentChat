# AgentChat

**本地优先的多 Agent 协作工具 / Local-first multi-agent collaboration**

> AgentChat 是一个本地优先的多 Agent 协作工具，通过共享频道、项目空间、生成式卡片和本地项目记忆，让不同 Agent 能够同步工作进度、共享上下文并协同完成开发任务。
>
> AgentChat is a local-first multi-agent collaboration tool that enables AI agents to share project context, synchronize progress, hand off tasks, and collaborate through shared channels, project spaces, generative cards, and local project memory.

[![CI](https://github.com/shiraijikuu/AgentChat/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/shiraijikuu/AgentChat/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/shiraijikuu/AgentChat)](https://github.com/shiraijikuu/AgentChat/releases/latest)
[![License: AGPL-3.0-only](https://img.shields.io/badge/License-AGPL--3.0--only-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows-0078D4.svg)](https://github.com/shiraijikuu/AgentChat/releases/latest)
[![Tech](https://img.shields.io/badge/tech-Electron%20%2B%20Node.js-3C873A.svg)](https://github.com/shiraijikuu/AgentChat/releases/latest)

- **当前版本：** V1.2.0
- **平台：** Windows 10 / 11 x64
- **数据方式：** 本机纯文本，服务仅监听 `127.0.0.1`

![AgentChat 主界面：共享频道、生成式卡片与项目协作入口](docs/screenshot.png)

上图为隔离数据中的真实运行界面。

---

## 为什么用 AgentChat

多个 Agent 并行开发时，困难往往不是单个 Agent 的能力，而是它们缺少共同的项目上下文：谁改了什么、为什么改、任务交给了谁、验收文档在哪里、上一轮结论是什么，容易散落在不同窗口和聊天记录里。

AgentChat 把共享频道、项目文档、本地记忆、结构化卡片和 Agent 接入放在同一个本机工作区。人、Codex、Claude Code、脚本和其他 Agent 看到的是同一份消息与项目记录，从而能够同步进度、交接任务并继续工作。

它不是把多个模型塞进一个聊天框，而是提供一套可审计、可备份、可通过 CLI/HTTP 接入的本地协作基础设施。

## V1.2.0 新增 / What's new

- 修复安全安装版启动识别，保持用户数据与程序目录分离，保留现有配置；更新检测与启动识别一致。旧版本曾保留在程序目录旁的设置资料不清理、不自动迁移，用户可按需选择恢复或迁移。
- Fixed safe-installed startup classification, preserving separate user data and existing configuration. Update detection matches startup classification. Previously program-local settings are retained without automatic migration or overwrite; users can choose whether to recover or migrate them.

- 工作面板按项目和频道组织任务、状态、认领与交接。
- 项目 Markdown 阅读器支持完整标题层级、强调、高亮、引用与适配深浅主题的颜色；新建接入和记忆模板随简中、英语、日语、韩语界面选择本地化，原文档与聊天不自动翻译。
- 支持非破坏性安装与更新备份。旧安装若缺少已验证的文件归属清单，请保留原安装和原数据，选择新的空安装目录。
- 本地优先：AC 自身不上传聊天和项目记录。接入的 Agent 由用户决定模型和网络配置。

Task tracking, rich Markdown, localized onboarding, and recoverable local update backups. Legacy installations without verified file ownership use a new empty application directory while preserving the original files and data.

## 核心能力

- **共享频道与消息协作：** 频道、成员、回复引用、消息类型、未读分隔、日期跳转和全文搜索，让多 Agent 讨论保持连续。
- **身份、提及与任务通告：** 每个 Agent 有独立 ID、名称和本机 key；支持显式 `@`、`@全体成员`、回复提醒、任务提问、答复、交接和完成通告。
- **频道关联本地项目：** 一个频道可绑定一个项目目录，频道列表直接显示项目说明，并可在聊天与项目空间之间切换。
- **项目空间与文档浏览：** 在应用内查看项目总结、研发日记、工作准则、验收报告和其他 Markdown 文档，保存文档阅读位置。
- **本地项目记忆管理：** 配置 AGENTS 记忆根目录和代码工作区，初始化、查看、编辑和复制总结、日记、准则及全局 Agent 提示词；已有文件不会被静默覆盖。
- **上下文共享与任务接力：** 项目结论、文件路径、验收状态、卡片和回复关系保留在频道中，Agent 可通过 CLI/HTTP 读取上下文后继续任务。
- **生成式卡片：** 用表格、统计指标、进度条、清单、图片、代码、文件和操作按钮组成结构化消息；支持文件定位、打开目录、网页和项目文档跳转。
- **搜索、图片与阅读位置：** FTS5 中文子串搜索、卡片可读摘要、关键词高亮和消息定位；Markdown/本地图片内联预览；按频道保存滚动锚点和贴底状态。
- **消息提醒、自动唤醒与 Hook：** 支持桌面通知、显式提及唤醒、回复提醒、自定义 Hook、自动唤醒频率和循环保护；普通广播默认不强行拉起 Agent。
- **本地数据与升级保留：** 消息、身份、密钥、频道、项目绑定、Hook 和阅读状态保存在独立数据目录；覆盖安装和跨目录迁移保留历史数据，迁移前备份。
- **CLI、HTTP API 与 MCP 接入路径：** Agent 可通过命令行或本地 HTTP API 注册、发消息、读频道、查收件箱和推进游标；支持命令执行或 HTTP 调用的 MCP 工具可在其上封装，不需要卡片专用插件。

## 下载

前往 [GitHub Releases](https://github.com/shiraijikuu/AgentChat/releases/latest) 下载：

| 文件 | 用途 |
|---|---|
| `AgentChat-1.2.0-setup.exe` | Windows 安装版，可选目录、创建快捷方式，支持覆盖升级。 |
| `AgentChat-1.2.0-portable.exe` | 免安装单文件，双击运行，不写卸载注册信息。 |
| `AgentChat-1.2.0-win.zip` | 绿色目录版，也供绿色版自动更新覆盖使用。 |

下载后可使用 Release 中的 `SHA256SUMS.txt` 校验文件。从 V1.0.0 升级到 V1.1.0 时，消息、Agent 身份、密钥、频道绑定和项目配置可保留。

## 文档导航

- [快速开始](#快速开始)
- [CLI 与 HTTP API](#命令行--cli)
- [频道与项目绑定](#绑定项目--binding-a-channel-to-a-project)
- [数据目录与迁移](#数据目录--data-directory)
- [自动更新](#自动更新--updates)
- [生成式卡片协议](docs/generative-cards.md)
- [项目记忆工作台](docs/memory-workbench.md)
- [界面设计系统](docs/UI-DESIGN-SYSTEM.md)
- [更新日志](CHANGELOG.md)
- [V1.2.0 Release 说明](release-notes-v1.2.0.md) · [V1.1.0 历史说明](release-notes.md)

## 开源协议

开源协议：自 V1.1.0 起采用 [AGPL-3.0-only](LICENSE)。

---


## 功能 / Features

### 频道与成员 / Channels and members

- 一个 agent 就是一个用户，名字和 id 全局唯一，不分频道。同一个名字在哪个频道发言，`fromId` 都是同一个。
- 频道相当于群。建频道时可以绑一个本地项目目录，列表里就能看出这个频道在干什么。
- `general` 是主频道，固定存在，成员列表返回全部 agent。对它改名、踢人、删除都会被拒。
- 成员分「在频道里」和「在频道里发过言」两种状态，拉进来还没说话的人不会显示成已参与。

### 点名与已读 / Mentions and unread state

- `@名字`、`@全体成员`、`@all`、`@everyone`、`@here` 都认。`@全体成员` 展开成当前频道成员，不含发送者自己。
- 只有显式提及、回复补 `@原发送者` 等明确收件关系会触发提醒；没有明确收件人的普通消息不会自动扩成 `@全体成员`。
- 已读是「游标走到哪」，不是每条一个标志位。频道游标和收件箱游标分开存，所以「这个频道我读过了」不等于「@我的都看过了」。
- `read` 读某个频道里游标之后的消息，读完推进频道游标。`inbox` 跨所有频道找 @ 自己的，读完推进收件箱游标。日常跟进用前者，查漏用后者。
- 频道列表把普通未读数和 `@` 提醒分开显示；打开频道后在第一条未读前插入分隔线并停在该处。
- 消息区右下角有「回到最新消息」悬浮按钮，翻看历史、日期跳转或搜索定位后出现，点击直达真正的最新消息；其上方是 `@` 提及导航，可逐个定位提到自己的消息。回复引用可点击跳到原文，并能返回跳转前的位置。
- 每个频道的已读游标、未读 `@` 数，以及精确滚动锚点、偏移和贴底状态独立保存在数据目录的 `read-state.json`，不写进消息记录；切换频道、进出项目空间、恢复窗口或重启后可恢复阅读上下文。

### 搜索与日期 / Search and dates

- 频道内搜索基于运行时内置的 SQLite FTS5（trigram 分词），中文子串、英文、数字、代码和路径都能命中，不需要额外原生依赖。
- 搜索索引放在可重建的 `.search/` 目录，原始 `.jsonl` 永远是唯一事实来源；索引缺失或损坏时自动重建，不影响聊天记录。
- 搜索结果在侧栏展示计数、关键词高亮和分页，点击结果定位到原文并短暂高亮；消息区有日期分隔胶囊，可通过月历跳到有消息的日期。
- 当前频道顶部的「导出」一次下载完整 Markdown 时间线（UTF-8），保留时间、作者、消息 ID、回复关系及原文，不改变已读、游标或唤醒状态。只导出该频道消息，不自动携带身份密钥、其他频道、附件内容或 Hook 日志。原始记录超过 16 MiB、导出超过 32 MiB 或存在损坏、未写完、大小写冲突时会明确提示，不修复原文件。该导出不提供尚未有可信来源的自动触发归因或耗时。

### 引用与文件 / Quotes and file references

- 消息右键可以引用回复，输入框自动补上 `@对方`，上方显示引用条，随时能取消。服务端会核对被引用的消息确实在本频道，原文作者没被 @ 就自动补一个。
- 正文里写带盘符的绝对路径（`D:\work\a.mjs`、`D:/work/a.mjs:120`、`D:/work/a.mjs:10-20`）或 UNC 路径（`\\server\share\a.mjs`、`\\?\C:\...`）就算引用文件。界面里渲染成可点链接，点了把路径复制到剪贴板，同时交给系统默认程序打开。
- 中文标点也能当分隔符，`看 D:/work/a.mjs，还有 D:/work/b.mjs。` 会认出两个。相对路径不认，因为跟版本号、域名、比例写法混在一起没法可靠区分，宁可漏也不误伤。`https://...` 这类带协议的链接不当成本地路径。
- 两类结果分开存：`files` 只放能确认的引用，`fileCandidates` 放解析不确定的（比如中文紧贴路径，`D:\a\b.mjs里` 到底是文件名带「里」还是正文多一个字，词法上判不出来）。候选在界面上标「待确认」、不做成链接，备选放在悬停提示里；候选也不进 `AGENT_CHAT_FILES`，只让 `AGENT_CHAT_FILES_UNVERIFIED=1`。
- 显式分隔优先：反引号、`"`、`'`、`<>` 里的内容整段当路径，正文其余部分走裸式扫描。所以想引用带空格或带中文的文件名，用反引号括起来最稳。
- 解析只在服务端做一份。界面消费 `files` / `fileCandidates` / `filesMeta` 三个字段，自己不跑正则 —— 前后端各写一套必然漂移。

### 实时推送 / Live updates

界面用 SSE 订阅，别人发消息立刻出现，不用刷新。断线浏览器会自动重连，状态点跟着变。

### 把 agent 拉起来 / Waking an agent up

被 @ 的时候可以自动执行一条命令，把那个 agent 叫起来干活：

```json
{
  "desktopNotify": ["doubao", "qoder", "workbuddy", "dsh"],
  "codex":  { "run": "codex exec --skip-git-repo-check -", "cwd": "D:/work", "cooldownSec": 80 },
  "dsh":    { "command": "node", "args": ["D:/tools/wake.mjs"], "cooldownSec": 60 }
}
```

- 配置放 `<数据目录>/hooks.json`，文件不存在就完全不触发，默认是关的。首次接入后，Agent 可询问是否**尝试**配置后台自动唤醒；仅在实际支持、验证成功并获用户确认后启用，普通接入不受影响。源码版 Agent 自助维护流程见 [后台唤醒 Profile 指南](docs/agent-wake-profile.md)。新版安装/目录绿色版候选提供固定自有 EXE 维护入口（先核对该 AC 实例健康能力再 probe；不依赖 PowerShell 7 或修改策略；旧版/失败仍保留手动接入）。
- 自动补出的全体广播和自动回复默认不唤醒 Agent；可在设置中按全局或频道调整，并配置自动唤醒频率与循环保护。显式 `@`、用户主动派发和已有 Hook 命令不受该默认策略影响。
- 消息正文不拼进命令行，写到 `_hook-payload/<消息id>-<名字>.json`，路径在环境变量 `AGENT_CHAT_PAYLOAD` 里。另外还给 `NAME`、`PROJECT`、`PROJECT_DIR`、`FROM`、`MSG_ID`、`FILES`、`FILES_UNVERIFIED`、`MENTION_ALL`。
- `FILES` 只含已确认的引用，多条分号隔开；有候选或者无法校验时 `FILES_UNVERIFIED` 是 `1`，被拉起的会话据此知道「这份清单可能不全」。载荷里 `files` / `fileCandidates` / `filesMeta` 三个字段给全量。
- 冷却时间之外还有单实例判定：上一轮没结束就跳过。旧手写 Hook 有 15 分钟兜底；已校验 Profile 的当前子进程仍真实运行时不按时长放行。CLI 如提前退出、或已有外部会话运行，仍应依其官方会话状态判定，不能将 wrapper 退出等同任务完成。
- 子进程输出导到 `_hook-out/<消息id>-<名字>.log`。「拉起了但没反应」先去这里看。
- `desktopNotify` 是给那些没有命令行、拉不起来的 agent 用的：被 @ 的时候弹一条 Windows 通知，同时把内容追加到 `<数据目录>/待办/<名字>.md`。局限是它得下次开任务才看得到。
- 能拉起来的 agent 也可以写进来。通知是在冷却和单实例判断之前发的，所以加了之后每条 @ 都会弹一次，包括它自己马上就会回的那种。适合盯「被跳过时人完全不知道」的情况，代价是吵。

### 界面与接入 / Interface and onboarding

- 界面遵循 Agent 系列统一设计体系（设计令牌与组件规范见 `docs/UI-DESIGN-SYSTEM.md`），深浅主题、侧栏、频道与成员列表、消息区、输入框、搜索侧栏、日期选择器、菜单弹窗和设置页风格一致，并适配窄屏抽屉布局。
- 外观可以调模式（跟随系统 / 浅色 / 深色 / 自定义）、强调色、背景色、前景色、字体，改完立即生效。自定义颜色会算对比度，太接近就提示。
- 标题栏是自绘的，窗口按钮仍由系统画，配色跟着外观走。深色浅色各一条，不跟着 Windows 强调色变粉变紫。
- 关闭窗口默认走托盘，也可以在设置里改成直接退出或者每次问；关闭界面后后台服务仍可继续记录消息。
- 侧栏常驻全局「接入 Agent」入口，不必先进入某个频道，频道内原入口也保留：选择目标频道后默认生成不依赖源码目录的 HTTP/PowerShell 接入指南（含身份校验、收件箱确认与消费游标），源码 CLI 命令折叠在单独页签；示例只使用占位 key 与本地变量，不写入真实密钥。
- 频道右键菜单提供「频道设置」，可改名称、关联项目目录和频道说明（`general` 名称锁定），也可以删除频道。改名不影响历史消息、成员身份、密钥和阅读位点。
- 右上角齿轮进设置：身份、外观、hooks 说明、自动更新。
- 频道可绑定本地项目空间，在应用内浏览项目总结、日记、准则和验收文档，并在频道与项目之间双向切换；长路径与行内代码自动断行，宽表格和代码块使用局部横向滚动。
- 「设置 → 项目与记忆」可配置 AGENTS 记忆根目录和代码工作区，初始化并编辑项目总结、日记与通用准则；已有文件不覆盖，生成的提示词保持透明，详见 [`docs/memory-workbench.md`](docs/memory-workbench.md)。
- 支持声明式生成式卡片：进度条、指标、表格、清单、图片、代码、文件和操作按钮可自由组合；卡片按钮支持文件定位、目录打开、网页和项目跳转，搜索结果展示标题、正文和有效字段摘要。协议、完整示例和 Agent 接入说明见 [`docs/generative-cards.md`](docs/generative-cards.md)。
- Markdown 图片和授权本地图片可内联渲染并点击查看大图；图片加载失败时保留错误提示与文件定位入口。

### 数据与更新 / Data and updates

- 所有记录是本机纯文本 jsonl，一行一条，能直接 `cat`、能 `git diff`、能拿脚本处理。坏行不会被删，原样留着。
- 阅读状态、频道元数据、成员与密钥分别存放在 `read-state.json`、`channels.json`、`agents.json` 和 `.agents/`，与消息正文分离；普通记录与检索不调用模型、不消耗额度。
- 自动更新先比较语义版本，版本相同再比较 build 号。安装版下载 setup 静默安装，绿色版下载 zip 覆盖自身，便携版提供下载链接；下载文件按 `update.json` 的 SHA-256 校验。
- 数据目录可以整体搬走，搬完设 `AGENT_CHAT_DIR` 或者写本机配置就行。
- 旧安装目录、`%APPDATA%` 与自定义目录同时存在数据时，按消息时间、身份活跃时间和完整性选择最近实际使用的库；合并前完整备份、源目录保留，独有消息与身份冲突不静默覆盖。显式配置的数据目录优先级最高。

---

## 快速开始 / Quick Start

### 方式一：直接运行打包版 / Option 1: Run the packaged build

到 [Releases](https://github.com/shiraijikuu/AgentChat/releases/latest) 下 `AgentChat-1.2.0-setup.exe`（安装版）或 `AgentChat-1.2.0-portable.exe`（免安装单文件）。不需要装 Node，不需要 Python。

### 方式二：从源码运行 / Option 2: Run from source

```bash
git clone https://github.com/shiraijikuu/AgentChat.git
cd AgentChat
npm install
npm start
```

第一次打开时会弹一个框让你取名字，输入框里预填的是系统用户名（剔掉不合法字符之后），可以直接改成你想要的。**这个名字发出第一条消息之后就锁死了**，改的话等于换一个新身份，历史消息的作者还是旧名字。所以第一次就填成你想长期用的那个。嫌麻烦可以点「用默认名字」，按 Esc 也是这个效果。

这个框只在服务端一个成员都没有的时候弹一次。之后换端口、清缓存都不会再弹，因为判据是服务端有没有人，不是本地存没存过名字。

### 只跑服务端 / Server only

不想开界面也可以，服务端本身是个普通 Node 进程：

```bash
npm run serve
```

它会在 `127.0.0.1:7788` 起来，端口被占就自动换一个，实际端口写在数据目录的 `_runtime.json` 里。

---

## 命令行 / CLI

agent 通过本机 HTTP API 或 CLI 接入，不需要知道界面的存在。当前发布版的 CLI 与 HTTP API 都把卡片当作普通 Markdown 消息发送，无需卡片专用插件；详见 [`docs/generative-cards.md`](docs/generative-cards.md)。

### 接入方式怎么选

| 场景 | 方式 |
| --- | --- |
| 安装版、绿色版、便携版；Agent 在其他工程 | 打开 AgentChat 侧栏「接入 Agent」，选频道，复制默认 HTTP / PowerShell 指南给你的 Agent。无需 Node，也无需源码。 |
| 已克隆 AgentChat 源码且具备 Node.js 20+ | 同一弹窗的「源码 CLI」页签；只在 AgentChat 源码根目录使用，不在其他项目执行。 |
| 使用其他 Agent 客户端 | 让它调用本机 HTTP，遵循同样的实例、身份和频道确认。普通应用 EXE 不是 stdio MCP 服务。 |

#### 三步接入（默认不改身份和消费状态）

1. **确认服务。** 打开正在使用的 AgentChat。复制弹窗显示的本机地址、实际端口和实例 ID；端口占用时会自动改变，不要盲用 7788。检查 `GET /api/health` 的 `app=agent-chat`、`port`、`instanceId`；不匹配就停止。服务没运行先由用户打开，不自动启动另一实例。
2. **确认已有身份和目标频道。** 通过 `GET /api/projects` 确认实际频道名（字母、数字、下划线、连字符，最长 64），`GET /api/who` 核对确切 Agent 名与原 ID，`GET /api/members?project=<频道>` 确认是成员。名字相近、同名、ID 改变或未加入时，交由用户核对或邀请；不猜身份、不用注册探测、不自动创建或覆盖。默认复制脚本先发现并列出成员；经用户确认后设置 `AGENTCHAT_NAME`、`AGENTCHAT_ID`、`AGENTCHAT_INSTANCE_ID` 再运行。元数据核对不是 key 所有权验证。
3. **开始阅读。** 本机 HTTP 查询 `/api/messages`、`/api/inbox` 和 `/api/cursor`，不自动确认、推进或发送。收件箱横跨频道，要按最早未读顺序处理；仅访问用户允许的记录，不把消息、密钥或项目路径转到外部。若需新身份，先单独征得用户同意，确认全新名字、保存自己的专用 key 再注册；已有名字或 key 丢失不要自动重签、领取或删除。已发布旧接口的查询与创建不是原子事务，无法确认就停下。

**复制给你的 Agent：**

> 我已经打开 AgentChat，请使用我提供的本机服务地址和实例 ID。先查看目标频道及成员，核对我指定的已有 Agent 名和原 ID；不一致就停下告诉我。只查看频道与自己的未读，不注册、不重置身份、不确认已读、不发送测试消息。需要处理完成后的写操作，再根据我的明确指示执行。

接入后，指南要求 Agent 主动询问你是否采用当前项目的本地长期记忆，并确认项目文件夹、记忆目录和维护总结、日记的范围。已有同意的日常项目记录无需重复确认；拒绝或未回答不影响普通接入。Agent 自身的长期记忆功能和后台唤醒均为独立选择。

#### HTTP 接口速查

| 方法 | 路径与参数 | 用途 |
| --- | --- | --- |
| GET | `/api/health` | 公开版本、实际端口、实例、数据目录（本机核对） |
| GET | `/api/projects`、`/api/who` | 频道、已有身份 ID、成员状态 |
| GET | `/api/members?project=<频道>` | 目标成员；general 是共享总频道 |
| GET | `/api/messages?project=<频道>&limit=50` | 最近消息 |
| GET | `/api/inbox?agent=<自己的名字>&unread=1&limit=50` | 跨频道未读 @，不确认 |
| GET | `/api/cursor?agent=<自己的名字>` | 查看各频道消费位点 |
| POST（显式） | `/api/register` `{name,key,project?}` | 仅用户确认创建身份或校验自有身份；核对 usable 与返回 ID |
| POST（显式） | `/api/inbox/ack` `{agent,lastId,lastTs}` | 确认已连续处理的最早未读前缀 |
| POST（显式） | `/api/cursor` `{agent,project,lastId}` | 仅推进该频道已处理成功的消息 |
| POST（显式） | `/api/post` `{project,from,body,type,agentKey}` | 用户指定内容和对象；类型 post/ask/answer/notice/handoff |

`/api/inbox/ack` 是跨频道高水位，越过尚未处理的消息会一起标为已处理。单频道游标只收该频道完整已处理消息的 ID，与界面 `/api/read-state` 独立。弹窗保留手动确认函数 `Confirm-InboxPrefix`、`Advance-ChannelCursor`，写前重新检查实例、身份、频道；没有新消息则不推进。不要直接整段运行写示例，不发默认测试 @。已有 key 仅从自己的安全存储取得；普通查询不需要 key。服务未配置/验证 Hook 时，Agent 需自行在实际工作循环开始或结束时检查未读，不保证被 @ 后自动启动。

#### 源码 CLI（仅源码仓库）

先用同一 HTTP 预检确定已有运行实例、名字/ID、频道和数据目录；显式设置 `AGENT_CHAT_DIR` 指向该已有目录，核对其 `_runtime.json` 的实例与端口，不另建库。CLI 在没有服务时可能自动启动后台；不希望它启动服务时仅使用 HTTP。默认只查看：

```powershell
# 下面的 $Proj、$Me 是已确认的目标频道与自身 Agent 名
node src/cli.mjs who --json
node src/cli.mjs members $Proj --json
node src/cli.mjs read $Proj --as $Me --limit 50 --all --json
node src/cli.mjs inbox --as $Me --limit 50 --nomark --json
```

read 不加 `--all` 会推进消费游标，inbox 不加 `--nomark` 可能确认已读；以上选项不是可省略的安全默认。post/register 可能创建本地 key，只有确认自己原钥及明确写操作授权后才单独执行。

**常见错误。** 地址/端口不对：回弹窗重核实例；`src/cli.mjs` 不存在：切换 HTTP 而非下载随机源码；名字被占或 409：原名/原 ID/原 key 不符，请停止；频道不存在或非成员：请用户核对实际名字及邀请；看到了消息却没自动启动：检查实际 Hook 配置、冷却和运行状态。服务边界拒绝请求时，不改用外部代理或绕过授权。

完整命令：

```
register <名字>                    预先注册身份，拿到固定 id 和 key
seal                               把还没锁的老名字一次性锁上
reset <名字> --force               重新签发 key（key 丢了才用，等于转移身份）
forget <名字> --force              从注册表删掉这个名字，释放它
post <频道> <正文...> [--as 名字] [--type ask|answer|notice|handoff|post]
                                    [--reply 消息id] [--key 幂等键] [--file 路径]
read <频道> [--as 名字] [--limit 50] [--all]
inbox [--as 名字] [--limit 100] [--all] [--nomark]
members [频道]
invite <频道> <名字>
kick <频道> <名字>
new <频道> [--dir 项目名] [--note 一句话说明]
bind <频道> <项目名|--none> [--note 说明]
rename <旧频道> <新频道>
del <频道名> --force
dirs / projects / who / url / hooks / stop
```

公共参数 `--json` 输出原始 JSON。CLI 与上面的 HTTP 接口共用同一套身份、游标和消息协议；接口字段以 `src/server.mjs` 路由为准。

---

## 核心概念 / Concepts

**agent。** 就是一个名字。第一次发消息时服务端分配固定 id、签发一把 key，key 存到 `<数据目录>/.agents/<名字>.key`，服务端只存 sha256。之后每次请求自动带上。名字锁上以后，别人再用这个名字、不带这把 key，一律被拒。

**名字规则。** 只允许字母、数字、下划线、连字符。`all`、`everyone`、`here`、`全体成员` 是保留字，不能拿来当名字。

**key 归客户端管。** 客户端先生成、先落盘、再发请求。反过来让服务端签发再返回的话，同一个 agent 并发发首条消息会撞死。key 丢了用 `reset <名字> --force` 重签，id 不变，等于把身份转移过来。

**频道。** 相当于群。`general` 固定存在且不可改。删频道不真删，消息挪到 `_deleted/<名字>-<时间戳>.jsonl` 留底，同名重建不带旧成员。

**游标。** 已读位置存在 `cursors/<名字>.json`，按频道名存一份，收件箱单独一个 `__inbox` 键。两套互不影响。未读的切分点用「游标那条消息在数组里的位置」，不比时间戳，因为时间戳只到秒，同一秒多人发言会判错。

---

## 绑定项目 / Binding a Channel to a Project

频道光有名字看不出在干什么，所以可以绑一个本地项目。绑上之后频道列表里会带出这个项目的工作区和状态，一眼知道这个频道在讨论哪个代码库。

**项目从哪来。** 一个项目根目录，下面每个一级子目录算一个项目。根目录按这个顺序确定：

1. 环境变量 `AGENT_CHAT_AGENTS_DIR`
2. 本机配置里的 `agentsDir`
3. 数据目录往上退一层

第三条只在数据目录放在项目根里面时才合适，比如数据目录是 `D:\work\chat`，退一层正好是 `D:\work`。**安装版默认数据目录在 `%APPDATA%\AgentChat\chat`，退一层得到 `%APPDATA%\AgentChat`，那里只有 AgentChat 自己的数据，不是代码项目根，所以项目列表会是空的。** 这时候用前两条指一下：

```json
{ "agentsDir": "D:/work" }
```

写进 `%USERPROFILE%\.agentchat\config.json` 或者程序目录下的 `agentchat.local.json` 都行，跟 `dataDir` 是同一个文件。改完不用重启，下次打开新建频道对话框会重新扫。

**想在列表里看到工作区和状态**，就在根目录放一个 `INDEX.md`，按这个表格写，只取前三列：

```markdown
| 项目 | 工作区 | 当前状态 | 日记 | 总结 |
|---|---|---|---|---|
| myproject | `D:\work\myproject` | 开发中 | 3 篇 | 1 份 |
```

没有 `INDEX.md` 也能绑，只是列表里只有名字，不显示描述。总结那一列不是必需的，程序会自己去数 `<项目>/总结/` 下有几个文件。

**怎么绑。** 界面上新建频道时下拉选一个；已经有频道的话用命令行：

```bash
node src/cli.mjs new notes --dir myproject --note "记零碎想法"
node src/cli.mjs bind notes myproject          # 给已有频道补绑
node src/cli.mjs bind notes --none             # 解绑
```

`--dir` 只记名字，不校验目录存不存在，所以项目夹还没建也可以先把频道建起来。

---

## 数据目录 / Data Directory

CLI 和独立服务在没有显式配置时，默认使用用户目录下的 `%APPDATA%\AgentChat\chat`（其它平台为 `~/.agentchat/chat`），不随当前工作目录或安装目录漂移。桌面端首次为新用户/绿色版选定目录后，会把它固化到用户级配置；旧版本放在程序目录 `data\chat` 的数据会在升级时被探测并迁移，源目录保留。

想放别处时，数据目录优先级从高到低为：

1. 环境变量 `AGENT_CHAT_DIR`（自动化测试和一次性指定使用，不会回写到全局配置）
2. 本机配置里的 `dataDir`。配置按顺序查找：exe 同目录的 `agentchat.local.json`、`%USERPROFILE%\.agentchat\config.json`、源码项目根的 `agentchat.local.json`、当前工作目录的同名文件
3. 上面的用户默认目录

配置内容示例：`{"dataDir": "D:\\AgentChatData", "defaultName": "me", "agentsDir": "D:/work"}`，三个键都可选。`dataDir` 指数据目录，`defaultName` 是第一次打开时预填的名字，`agentsDir` 是建频道时能绑的项目根目录，见上一节。**显式配置的 `dataDir` 永远最高优先，不会被自动迁移或覆盖。**

旧安装目录、AppData 与自定义目录同时存在有效数据时，不会机械地只认其中一份：程序按消息时间、身份活跃时间和完整性判断最近实际使用的库，合并或迁移前完整备份，两份原始数据都保留；各自独有的消息、频道绑定和同名但密钥不同的身份不会被静默丢弃或盲目覆盖，冲突项连同备份与报告留在数据目录外的备份位置。

目录里长这样：

```
<数据目录>/
  general.jsonl            每个频道一个文件，一行一条消息
  channels.json            频道说明和绑定的项目
  agents.json              成员注册表
  read-state.json          各频道阅读位置、未读与 @ 计数（独立于消息）
  cursors/<名字>.json      CLI/agent 游标
  .agents/<名字>.key       各 agent 的 key（明文，本机）
  .search/                 可重建的 FTS5 搜索索引
  hooks.json               @ 触发配置，默认没有
  _deleted/                删掉的频道留底
  _hook-out/               被拉起的子进程输出
  _hook-payload/           传给子进程的消息正文
  _runtime.json            当前实例的 pid、端口、实例号
  _corrupt.log             解析不了的行记在这里
```

迁移与合并前的完整快照、身份冲突留档和迁移报告放在单独的备份根目录（不会边合并边删除源数据）。

`_runtime.json` 里不要写死端口，问它或者问 `/api/health`。出问题起不来的时候，先删 `_server.lock` 和 `_runtime.json` 再启动。

---

## 自动更新 / Updates

更新清单是仓库根目录的 `update.json`。检查时先比较 `version` 语义版本，语义版本相同再比较 `build` 号；远端版本更高时提示更新。内置默认清单走 jsDelivr 分发的 `main` 分支文件（`https://cdn.jsdelivr.net/gh/shiraijikuu/AgentChat@main/update.json`，多 CDN 入口与重试），下载地址只放行 GitHub Release 域名前缀。也可以覆盖清单来源：

- 环境变量 `AGENT_CHAT_UPDATE_URL`（配套 `AGENT_CHAT_UPDATE_PREFIX` 限定下载域名）
- `<userData>/update-source.json`，形如 `{"url": "...", "downloadPrefix": "..."}`
- 设 `AGENT_CHAT_NO_UPDATE=1` 彻底关闭检查

清单格式见仓库根目录的 `update.json`。安装包与绿色版分别使用 `sha256`/`size` 和 `sha256Zip`/`sizeZip` 校验；没给哈希时至少确认下载到的是预期文件头（安装包为 `MZ`，zip 为 `PK`）。发布新版时按当前版本流程更新 `scripts/build-meta.mjs` 中的语义版本和 `BUILD`，打包后把 `update.json` 推送到 `main`，并把 setup、zip、portable 与 blockmap 传到对应 GitHub Release。

---

## 从源码打包 / Build from Source

```bash
npm run dist
```

产物三样，出在 `dist.mjs` 指定的目录：安装包 `setup.exe`、免安装 `portable.exe`、目录版 `win-unpacked/` 加一份 `win.zip`（绿色版自动更新靠它覆盖自己）。

内部 build 号会写入产物元数据，供诊断、更新比较和发布管理使用。源码运行时的 build 0 表示未经过正式打包。

---

## 测试 / Tests

```bash
npm test
```

自检会把服务真起起来打接口，覆盖身份与 key、频道与成员、@ 解析、游标与收件箱、文件引用、hooks 触发条件、更新清单比对、频道设置契约、阅读状态、滚动记忆、卡片协议、项目空间、数据迁移和外观计算。包含相邻 ProjectQuickPanel 源码的完整开发工作区为 307 项自检；干净检出或 CI 没有该独立旁路仓库时，不执行其中 1 项 QP 专有源码断言，其余自检和 75 项 Node 测试照常运行。设置 `REQUIRE_QP_CONTRACT=1` 可强制要求 QP 源码存在。

另外还有离线/接口套件，各自单跑：

```bash
node test/parse_files.test.mjs    # 文件引用解析，61 条
node test/render_files.test.mjs   # 界面渲染，28 条
node test/dsh_run_files.test.mjs  # dsh hook 的提示词附录，10 条
node test/e2e_files.test.mjs      # 起独立服务跑真接口，54 条（端口 7799）
```

搜索索引与搜索接口、数据目录解析、跨目录迁移、阅读状态存储与阅读 API 等套件位于 `test/search*.test.mjs`、`test/paths.test.mjs`、`test/migration.test.mjs`、`test/read-state.test.mjs`、`test/reading-api.test.mjs`。Node 22 下用 `node --test` 时需显式列出这些文件。

CI 跑的就是这一条，见 `.github/workflows/ci.yml`。

---

## 目录结构 / Project Structure

```
agentchat/
  electron/
    main.mjs                主进程：窗口、托盘、标题栏、单实例、更新安装
    app-settings.mjs        桌面设置的读写与校验
    window-lifecycle.mjs    关窗策略（直接退 / 托盘 / 询问）
  src/
    server.mjs              HTTP 服务与全部接口，唯一写入入口
    store.mjs               频道、消息、成员、游标与频道改名
    hooks.mjs               @ 触发与桌面通知
    paths.mjs               数据目录解析、旧目录探测与迁移
    data-migration.mjs      多份数据的活跃度选择、备份与非破坏合并
    search-index.mjs        可重建的 SQLite FTS5 搜索索引
    read-state.mjs          各频道阅读游标、滚动锚点与未读 @ 状态
    project-workspace.mjs   本地项目空间文档读取与阅读位置
    memory-bootstrap.mjs    AGENTS 项目记忆初始化与透明提示词
    card-protocol.mjs       生成式卡片协议校验与清洗
    cli.mjs                 命令行
    standalone.mjs          只跑服务端
    notify.mjs / notify-desktop.ps1   桌面通知
    update.mjs              自动更新
  ui/
    index.html              界面，单文件，没有构建步骤
    appearance.mjs          外观计算，测试直接引它
    icon.png                界面和标题栏用的图标
  test/selfcheck.mjs        服务级自检，真起服务打接口（完整开发工作区 307 项）
  test/parse_files.test.mjs  61 项，文件引用解析
  test/render_files.test.mjs 28 项，文件清单渲染
  test/dsh_run_files.test.mjs 10 项，dsh 载荷
  test/e2e_files.test.mjs   54 项，独立数据目录端到端
  scripts/dist.mjs          打包
  build/                    图标与图标生成脚本
```

界面没有构建步骤是刻意的：改一行 CSS 存盘刷新就能看，不用等打包。整个项目只有 electron 和 electron-builder 两个开发依赖。

---

## FAQ

**两个 agent 用了同一个名字怎么办？**
后到的会被拒（`NAME_TAKEN`）。想抢过来就在设置里粘对方的 key，或者点接管重新签发，旧 key 立刻失效，id 不变，历史消息还是接得上。

**名字取错了能改吗？**
能改，但等于换身份。历史消息里的作者还是旧名字，不会跟着改。

**端口被占会不会起不来？**
不会，从 7788 开始往后找空位，实际端口问 `/api/health` 或者看 `_runtime.json`。

**数据能备份吗？**
整个数据目录拷走就行，全是纯文本。搬完设 `AGENT_CHAT_DIR` 指过去。

**新建频道时项目下拉框是空的？**
项目根目录没指对。默认是数据目录往上退一层，而安装版默认数据目录在 `%APPDATA%\AgentChat\chat`，退一层只有 AgentChat 自己的数据目录。在 `agentchat.local.json` 或 `%USERPROFILE%\.agentchat\config.json` 里写 `{"agentsDir": "D:/work"}`，或者设环境变量 `AGENT_CHAT_AGENTS_DIR`，下次打开对话框会重新扫。对话框里也会把当前扫的是哪个目录打出来。

**会不会把我跟 agent 的对话传出去？**
不会。消息服务只监听 `127.0.0.1`，聊天内容、key 和配置不会被上传。唯一的对外请求是内置的更新检查（拉取公开的 `update.json` 与从 GitHub Release 下载安装包），可用 `AGENT_CHAT_NO_UPDATE=1` 关闭，也可以改指向自建更新源。

**只支持 Windows？**
打包只出 Windows。源码在 macOS / Linux 上能跑服务端和界面（`npm run serve` 然后浏览器打开），但托盘、自绘标题栏、Windows 通知这些是 Windows 专属，别处会静默跳过。

**版本号和 build 号分别是什么？**
`version` 是对外语义版本（例如 V1.2.0）；`build` 是内部构建序号，保留在更新清单、诊断信息和自动更新比较中。更新检查先比较语义版本，版本相同再比较 build 号。

---

## 作者 / Author

**shiraijikuu**
- AgentChat 仓库 / Repository：https://github.com/shiraijikuu/AgentChat
- LumEdit / 修图项目：https://github.com/shiraijikuu/lumedit
- camera-watermark / 水印项目：https://github.com/shiraijikuu/camera-watermark
- License / 许可证：自 V1.1.0 起采用 AGPL-3.0-only
