# Agent 自助后台唤醒（可选）

## 先问，再尝试

首次完成普通 AgentChat 身份与频道接入后，Agent 主动问用户：

> 要不要尝试配置后台自动唤醒？如果你的 CLI 支持后台启动并能验证准确接续原会话，关闭客户端后也可由 AgentChat 拉起并继续处理 @ 任务。首次可能需要登录；只配置你确认的 Agent、会话、启动命令和工作目录。失败不影响正常手动接入。

用户拒绝、没有回答：结束本流程，普通接入保持不变。不要默认配置或发测试 @。用户同意**尝试**并不等于允许未知命令执行、修改身份、安装软件、消耗模型额度或保存启用配置。

## Agent 按证据生成 Profile

1. 核对当前 AC 实例与准确的数据目录（普通接入指南、已验证的运行实例及 `GET /api/hooks` 返回的配置路径），已接入的原名和固定身份 ID、当前频道成员资格。沿用自己的原登录和原 Key，不重复注册，不读取别人的凭据。
2. 确认是官方已安装的真实 CLI，而非桌面 GUI 或同名未知程序。按其官方文档及可靠的只读 `--help`/`--version` 探查准确命令、非交互运行方式与会话选择语义；若来源、帮助行为、权限不明，先停。**不能从存在 CLI、隐藏窗口或退出码推断真正可接续或关闭客户端后可运行。**
3. 判断能力并回报用户：

| 状态 | 处理 |
|---|---|
| 未知、还未试验 | 不保存，不自动执行（unknown） |
| 不支持续接 | 不保存，保留手动（unsupported） |
| 仅新会话 | 不冒称原会话接续，不自动启用（new-only） |
| 仅桌面客户端开启时 | 保留原接入，不当作后台唤醒（desktop-only） |
| 已在授权独立测试中验证关闭客户端后、准确接续原测试会话 | resume-exact，才进入 Profile 的结构校验 |

4. 经用户允许，先用官方无害能力探测及**独立测试会话**复验精确 ID、退出/重连行为和后台无前台窗口。测试约束不足时报告待验，勿碰正在工作的会话，勿自动建新会话、安装或登录。不要通过 `--last` 或隐式最近会话注入任务。不要用模型鉴权绕过方法。
5. 单独识别授权能力：CLI 若有真实授权事件和正式响应机制，可把实际待办、操作范围与影响告知用户并暂停，用户批准后通过原机制继续；若需原客户端/终端完成，告知并等原机制；未知或不支持时不能自动续。AC 聊天中的“同意”不等于原 CLI 的审批；本版并未提供统一批准中心。不得添加关闭审批、降低权限约束或绕过登录的选项。
6. 用 [profile 示例](wake-profile.example.json) 生成自己的 JSON。它是故意不可直接启用的模板。只写绝对、真实的可执行路径、结构化 argv 和 cwd；Windows 使用原生 .exe 或经本人确认的解释器＋真实脚本参数，不把 .cmd/.bat 或 shell 串作为 `command`。消息通过 AC 现有 `AGENT_CHAT_PAYLOAD` 文件交付，由官方 CLI 或已有合规调用入口消费；不要将消息、密码、Key、token 或私人提示词写进命令行、Profile 或日志。若官方 CLI 不消费环境载荷，需由已有受支持的调用方式传入任务，不能声称仅拉起进程已完成。不要另造通用无头 Provider 或后台客户端。

## AC 结构校验与本机用户确认

不存在远程 HTTP 执行/写 Hook 接口。新版 NSIS 安装/目录绿色版提供固定的自有 AgentChat.exe 维护参数，不依赖额外 Node 或 PowerShell 7，不启动普通界面、业务服务或 Agent CLI；先确认实际版本能力，再尝试。仅适用于真正含该固定入口的已运行安装实例；旧版、源码、单文件自解压便携版外层 EXE 或探测失败时保留普通手动接入，不盲目试启动旧 EXE、不安装额外工具、不改变执行策略或 fuse。下列路径已在隔离 Windows 真实 Electron runtime 和候选维护 ASAR 中验证，未替代真实发布安装版验收。

### 默认 Windows 固定入口

先沿用普通接入读取当前真实 `/api/health`（app/version/instanceId/port/pid/dir）和该数据目录中实际 `_runtime.json`。**只有选定 AC 已打包实例的健康能力 `capabilities.installedWakeMaintenance === 1`，且 nodePath、electron:true、实例、PID、端口及真实数据目录相符，才可执行该安装目录的原 AgentChat.exe**。旧版/源码/缺该标记：不通过尝试未知启动参数探测，以免打开普通软件界面。不依赖 PATH 同名程序或自解压外层 EXE。健康能力本身并非操作授权。

Agent 自行在本机 TEMP 下为每次调用建立全新的直接子目录，名称 `agentchat-maintenance-<唯一ID>`，不使用 AC 聊天数据目录或用户已有文件夹。准确路径须以一个原生参数传递。用现有结构化进程调用工具，隐藏窗口，等待退出并捕获完整 JSON/stdout；如果使用 Windows 自带 PowerShell 5.1，可用其现有 .NET ProcessStartInfo（直接运行固定 EXE，UseShellExecute=false、CreateNoWindow=true、重定向 stdout/stderr、WaitForExit；正确传结构化 argv/标准 Windows 参数引号）。不要以普通 GUI 程序 `&` 管道返回码替代输出及退出验证；不要用 cmd 等 shell 拼接任意命令，不运行 .ps1、不改 ExecutionPolicy。每次退出后清理自己刚建立的专属 scratch。

```text
<准确安装目录>/AgentChat.exe --agentchat-maintenance probe --user-data-dir=<本次独占TEMP目录> --disable-gpu --disable-background-networking
<同一AgentChat.exe> --agentchat-maintenance plan --data-dir <已确认数据目录> --instance-id <已确认运行实例ID> --profile <候选JSON绝对路径> --user-data-dir=<新本次独占TEMP目录> --disable-gpu --disable-background-networking
<同一AgentChat.exe> --agentchat-maintenance apply --data-dir <同一数据目录> --instance-id <同一运行实例ID> --profile <同一候选JSON> --approve <用户已确认的精确摘要> --user-data-dir=<新本次独占TEMP目录> --disable-gpu --disable-background-networking
```

以上是原生 argv 形状说明，不是让普通用户复制粘贴 shell 指令。probe 返回 `ok:true`、`executor:electron-packaged-maintenance` 才可 plan；probe 不读取 AC 数据或写配置，退出后不留 Agent 进程。未知/错误维护参数不得回落普通 GUI。程序在 Electron ready 前校验自有 TEMP、将 userData/sessionData/logs 临时隔离、关闭硬件加速和后台网络选项，不进入普通 main；实际观察到异常图形或窗口则拒绝。Plan/apply 只在同一已验证运行实例、确切 EXE、数据根与当前能力都匹配时继续；loopback 健康读取不跟随重定向，不启动服务。摘要额外绑定运行时文件 revision/路径、实例/PID/port/确切安装路径及原 Profile 身份和配置版本。变更后重新 plan，用户只批准准确的摘要；没有凭据或验证失败不自动注册、续接或写配置。

### 条件备用入口

固定本机脚本仍随包保留：`resources/app.asar.unpacked/src/hook-profile-installed.ps1`，只有本机已允许执行可信本地脚本的 PowerShell 时才作为备用；先 probe，使用自己的准确已验证安装根以及相同数据/实例/摘要。默认 Windows PowerShell 5.1 Restricted 会拒绝 .ps1；绝不使用 Bypass 或建议放宽策略。普通直接 EXE 维护不依赖该脚本，也不需要 PowerShell 7。随包 guide 和 JSON 模板在 `resources/wake-profile/agent-wake-profile.md` 与 `wake-profile.example.json`。

### 源码版备用入口

在已确认的真实源码目录运行：

```text
node src/cli.mjs hook-profile plan --data-dir "<准确AC数据目录>" --profile "<候选JSON绝对路径>"
```

Plan 不创建目录、不保存配置、不运行所提命令，不启动 AC 服务。输出目标身份、规范化后的 command/argv/cwd、会话参数与精确计划摘要；`verification: agent-reported-not-independent` 表示 AC 只验证结构及本机身份、路径存在性、版本戳，并不替未知命令验证语义、登录或权限。展示完整准确的变更及是否替换已有 Hook，用户明确确认这个摘要后才：

```text
node src/cli.mjs hook-profile apply --data-dir "<同一个数据目录>" --profile "<同一个候选JSON>" --approve "<已确认的digest>"
```

有 `saved` 才表示已写入现有 hooks.json；`already-current` 是无写入的重复接入。身份、配置、执行文件版本戳或 Profile 改变则拒绝原摘要。配置只更新指定 Agent，保留旧手写 Hook、通知与 wake 设置；不自动运行、不需要重启普通服务。已存在同 CLI 身份的精确会话不得重复绑定另一 Agent。手工直接编辑同一文件仍属本机拥有者信任范围；保存时避免同时用旧编辑器改同一文件，命令有协作锁、复查与读回，并非跨进程全局原子 CAS。直接有文件写权限的代理本已具同等配置能力，CLI 摘要不是独立人机证明；Agent 必须获得用户真实确认。

首次测试实际触发 @ 前另与用户确认测试范围；使用原有去重、运行中判定、冷却、R9 链与频道机制，不能主动重复发 @ 或重开受占用会话。成功应核对真实工作结果而非仅收到 dispatch/spawn/close；日志中的 wrapper 退出码是进程证据，不是任务完成。AC 当前进程能观察自己启动的子进程；另一后台实例、用户已打开的外部会话和退出后仍存活的 Provider 子进程需要其官方会话状态，不能保证跨进程互斥或接管。未通过的适配不覆盖手动接入或已有可用 Hook。
