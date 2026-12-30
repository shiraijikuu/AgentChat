# AgentChat 界面设计规范（V1.0.0 开发期起）

AgentChat 的视觉向 Agent 系列统一设计体系（参考 AgentDesktop 正式版的设计令牌、
`tokens.css` / `base.css` / `components.css` 与 MiniMax 设计基线）收敛，但**不照搬
AgentDesktop 的页面布局**。AgentChat 的产品定位是轻量、开放、低耦合的聊天与协作中心，
信息架构仍以「频道 — 消息流 — 成员」为核心。

本文件只记录 AgentChat 仓库内**实际生效**的令牌与约定，作为后续改 UI 的依据。
视觉改动必须实跑截图核对（浅色 / 深色 / 窄屏），不能只改静态值。

## 1. 主题机制（先读，避免改错地方）

- 权威色板在 `ui/appearance.mjs` 的 `LIGHT` / `DARK` 常量与 `appearanceToCss()`。
  运行时由 JS 把 CSS 变量写到根节点内联样式，覆盖 `ui/index.html` 里的静态 `:root`。
- `ui/index.html` 顶部的 `:root`、`@media (prefers-color-scheme: dark)`、
  `[data-theme="light|dark"]` 只负责**首帧兜底**（JS 尚未执行时不白屏/不闪错主题）。
  调整正式配色时改 `appearance.mjs`，并同步静态兜底块，避免首帧与稳定态色差。
- 变量名是对外契约：已保存的自定义外观、`test/selfcheck.mjs` 都依赖
  `--bg --panel --border --soft --text --muted --accent --bubble --bubble-own`
  以及三档字体串。**不要重命名或改变这些键的精确取值/字体顺序**，新增语义键只能追加。
- 强调色派生由 `accentExtras()` 统一计算：
  - `--accent-hover`：悬停态（浅色压暗 12%，深色提亮 14%）。
  - `--accent-soft`：选中底、柔和高亮、焦点外扩等低透明度强调底。
- 语义状态色：`--ok`（成功/在线）、`--bad`（错误/危险）、`--pending`（等待/搜索关键词）。
  浅色与深色取值不同，由 `appearanceToCss` 按主题给出；自定义主题按背景明暗选择。

### 基础色板（权威值）

| 变量 | 浅色 | 深色 |
| --- | --- | --- |
| `--bg` | `#F6F7F9` | `#0D0F13` |
| `--panel` | `#FFFFFF` | `#14171D` |
| `--border` | `#E3E5E9` | `#262B34` |
| `--soft` | `#EEF0F4` | `#1B1F27` |
| `--text` | `#1C1F24` | `#E6E8EB` |
| `--muted` | `#6B7280` | `#8B929E` |
| `--bubble` | `#FFFFFF` | `#1A1E26` |
| `--bubble-own` | 跟随强调色 | 跟随强调色（深色为派生实色） |
| `--ok` | `#16A34A` | `#2FA97B` |
| `--bad` | `#DC2626` | `#E5484D` |
| `--pending` | `#D97706` | `#D8A31E` |

默认强调色 `#2563EB`（深色由注入逻辑使用更亮的派生表现）。

## 2. 尺度、字体、动效

定义在 `ui/index.html` 的 `:root`：

- 圆角：`--r-xs:3px` `--r-sm:4px` `--r-md:6px` `--r-lg:8px`。
  控件与气泡以 `--r-md` 为主，弹层/卡片可用 `--r-lg`。
- 控件高度：`--ctl-h-sm:28px` `--ctl-h:32px` `--ctl-h-lg:36px`。
- 间距（4px 栅格）：`--sp-1:4` `--sp-2:8` `--sp-3:12` `--sp-4:16` `--sp-5:20` `--sp-6:24`。
- 阴影：
  - `--shadow-menu: 0 8px 24px rgba(15,23,42,.16)`（深色用黑色 `.45`）。
  - `--shadow-modal: 0 18px 48px rgba(15,23,42,.22)`（深色 `.6`）。
- 动效：`--dur-fast:120ms` `--dur-base:180ms` `--ease:cubic-bezier(.2,0,0,1)`。
  只用于悬停/选中/抽屉/弹层等轻量反馈，不做长动画，避免消息量大时增加合成开销。
- 焦点：`--focus`，键盘可达的控件需有可见 `:focus-visible`（一般用 `--accent-soft`
  外扩或 `--focus` 描边），不要直接 `outline:none` 而不补焦点样式。
- 字体：
  - 界面 `--ui-font`：`"Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI",
    "Microsoft YaHei","PingFang SC",system-ui,sans-serif`。
  - 等宽 `--mono-font`：`"Cascadia Mono","Consolas","Microsoft YaHei UI",monospace`
    （命令、路径、id）。
  - `appearance.mjs` 另保留三档用户可选字体（system / segoe-ui / microsoft-yahei），
    顺序被 selfcheck 锁定，勿调。

## 3. 组件约定

- **侧栏**：品牌区、连接状态、频道分组标题与新建按钮、频道列表、全局操作、
  底部当前身份与设置。频道选中用 `--accent-soft` 底 + 强调色文字/指示，不使用重描边。
- **成员列表**：窄屏隐藏；在线点用 `--ok`，状态文字用 `--muted`。
- **顶栏**：当前频道名/主题元信息、搜索、日历、接入等图标按钮；图标按钮统一
  `--ctl-h` 见方或等高、`--r-md` 圆角，悬停 `--soft`/`--accent-soft`。
- **消息区**：他人/自己气泡区分（`--bubble` 与 `--bubble-own`），正文 `--text`，
  时间与元信息 `--muted`；`@mention`、路径、代码用强调/等宽样式。
- **日期分隔**：居中胶囊，弱底 + `--muted` 文字（如「周一 12月14日」）；
  跨结果定位时目标消息短暂高亮（`.msg.flash`），高亮动画结束后不留常驻框。
- **搜索侧栏**：筛选条、结果计数、结果卡片；命中关键词用 `--pending` 半透明底 +
  同色描边（`mark.kw`），避免只用加粗。当前选中结果有明确选中态。
- **日历弹层**：有消息的日期带圆点；选中日强调底；提供「回到今天」。
- **按钮 / 下拉 / 菜单 / 弹窗**：主按钮强调实底，次按钮 `--panel`+`--border`；
  菜单与弹窗分别用 `--shadow-menu` / `--shadow-modal`、`--r-lg`；
  危险操作使用 `--bad`。右键菜单、三点菜单、设置弹窗、接入弹窗保持同一套圆角/阴影/间距。
- **输入区**：多行输入框 `--panel` 底、`--border` 描边、聚焦强调；发送按钮主色。
- **设置 / 更新界面**：沿用同一分组卡片、控件高度与按钮层级，不另起视觉体系。

## 4. 响应式断点

- `max-width: 860px`：隐藏右侧成员栏；频道栏变为左侧抽屉，由顶栏汉堡按钮
  （`#btnNav`）与遮罩（`#navScrim`）控制；选中频道后自动收起抽屉。
  未选择频道的空状态下，频道栏静态铺在顶部，保证仍可切换。
- `max-width: 560px`：进一步隐藏日期完整文字与顶栏次要 meta，消息与输入区不横向溢出。
- 新增的全局入口位于侧栏与空状态内，抽屉打开时自然可达，不需要单独的移动端实现。

## 5. 「接入 Agent」入口

接入弹窗的触发点与生成逻辑保持单一来源，禁止复制多份命令生成代码：

- 频道内顶栏：`#btnHow`（保留原有入口）。
- 侧栏常驻：`#btnHowGlobal`（未进入频道也可打开）。
- 空状态使用线性图标与引导，不放置重复的欢迎页接入按钮（`#btnHowWelcome` 已移除，selfcheck 有对应断言）。

入口都调用 `openHow(preferProject)`；弹窗 `#howDlg` 内用 `#howProject` 下拉选择目标频道，
切换时由 `renderHowGuides(base, project)` 同时刷新两份文本。频道 `<option>` 用 DOM API
（`value`/`textContent`）填充，不拼 HTML 字符串，避免频道名特殊字符破坏属性。

弹窗分两个页签（`.howTabs`/`.howPane`，`setHowTab` 切换，复制按钮只复制当前页签）：

- 默认页签是 `buildHowHttpGuide(base, project)` 生成的 **HTTP / PowerShell** 指南，
  面向安装版、绿色版、便携版和任意没有源码、没有额外 Node 的接入目录；覆盖
  health/members、key 先保存与 `register.usable` 校验、messages/inbox 只读查看、
  显式 ack/cursor 手动段、按需 post 示例与可选 Hook 边界。
- 指南分三段，保证用户复制整段默认脚本时**零消费副作用**：第 1 段只读（注册仅创建/校验身份），
  不调用 `/api/inbox/ack`、不 POST `/api/cursor`、不 POST `/api/post`；ACK 与频道游标只能通过
  `Confirm-InboxPrefix`、`Advance-ChannelCursor` 这类带必填校验的函数或注释示例，在业务处理成功后
  手动执行；发送段默认整段注释，不自动向真实 agent 发测试 `@`。
- 文案必须讲清：inbox ACK 是跨频道高水位，只能确认“从最早一条起连续成功前缀”的最后一条；
  `/api/cursor` 按频道独立推进，`lastId` 必须来自该频道，不能复用跨频道 inbox 的最后一条；
  空 inbox 不调用 ack/cursor。`Advance-ChannelCursor` 模板函数必须在发起请求前校验
  `Done.project` 与 `Channel` 一致（大小写不敏感）且 `Done.project` 存在，否则 throw 且不发
  POST，并引导传入目标频道完整消息对象；这是接入脚本侧的防误写，不改变服务端协议与接口校验。
- 第二页签是 `buildHowCommand(base, project)` 生成的源码 CLI 示例，明确仅在源码仓库根目录可用。

服务地址始终取当前 `location.origin`，**不得硬编码开发机绝对路径、盘符或固定端口**。
示例只能出现占位身份与 `$Key`/环境变量，禁止写入真实密钥、真实 agent id 或本机用户路径；
必须提示名字被锁时停止而非自动 reset，并区分 agent 收件箱/消费游标（`/api/inbox`、
`/api/cursor`）与界面阅读位点（`/api/read-state`）。页签与代码区沿用 `--panel`、`--soft`、
`--border`、`--muted`、`--accent-soft` 等令牌，代码块限高局部滚动，窄屏下页签字号与间距收敛。

## 6. 非目标与边界

- 不引入重量级 UI 框架/组件库；原生 HTML/CSS/ESM 即可，保持安装包体积与内存克制。
- 不为视觉改版改动消息存储、搜索索引、目录解析与更新机制。
- 用户关闭窗口后后台仍可记录消息；普通记录与检索不调用模型、不消耗额度。
- 索引可重建，原始 jsonl 不得被迁移或删除。

## 7. 验收截图

定稿截图在项目档案 `截图/build26-formal/`：

- `00-改版前-旧UI深色.png`：改版前对照（取自 git 旧提交 worktree）。
- `01`–`08`：浅色/深色日期分隔、搜索结果、跨结果定位、日历、窄屏消息与抽屉。
- `09`–`12`：全局接入入口（空状态、弹窗选频道、切换联动、窄屏抽屉）。

改动本文件涉及的组件后，应补/换对应截图并在项目日记记录验证方式。
