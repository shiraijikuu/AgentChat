# AGENTS 项目记忆初始化与全局提示词

AgentChat 可以把基于文件的项目记忆维护流程初始化为普通 Markdown 准则，并生成一份跨项目通用的 Agent 工作提示词。该能力不引入记忆数据库、后台推理或自动唤醒。

## 目录契约

默认复用既有 AGENTS 目录结构：

```text
<AGENTS_MEMORY_ROOT>/
  AGENTS.md                     # 不存在时创建；已存在时默认不改
  _agentchat/
    README.md
    项目总结准则.md
    研发日记准则.md
    项目记忆维护准则.md
    AgentChat成果汇报准则.md
    全局Agent提示词.md           # 仅在用户显式保存时创建
  <project>/
    总结/
      PROJECT-SUMMARY.md
    日记/
      README.md
      YYYY-MM-DD.md
```

项目日记按日期创建；初始化只创建日记目录说明，不预造没有真实工作内容的日期文件。

## 非覆盖原则

- 已存在的总结、日记、README 和准则文件不会被初始化覆盖。
- 已有的根 `AGENTS.md` 默认不修改。用户显式选择合并时，只更新 `AGENTCHAT-WORKBENCH:START/END` 托管块，托管块外原文保留。
- 用户在设置页显式保存某个准则文件时，才覆盖该文件；这是明确的编辑动作。
- 初始化可重复执行，返回新建和跳过文件列表。

## 提示词透明性

- 默认准则全部是本地明文 Markdown，可在“设置 → 项目与记忆”中查看、编辑、复制，也可在资源管理器中打开。
- 全局提示词由 `src/memory-bootstrap.mjs` 中的 `buildGlobalPrompt()` 根据用户填写的目录、服务地址和可选身份实时生成。
- 界面文本框中的内容就是复制内容；复制和保存时不追加隐藏指令。
- 生成内容不要求 Agent 绕过自身权限、安全规则或上传隐私数据。
- 是否采用、修改、复制或停用这些准则由用户决定；不强制写入 Agent 的长期记忆。

## 身份与汇报

Agent 使用当前运行环境提供的同一个 AgentChat 身份。项目差异通过 `<project>/总结`、`<project>/日记` 和项目关联频道区分，不按项目重复注册身份。

阶段成果通过 AgentChat 对应项目频道发布。普通文件阅读、日记写入、搜索和滚动位置不触发 Hook；自动补出的 `@全体成员` 默认不唤醒 Agent。

## HTTP 接口

- `GET /api/memory-bootstrap/status?dir=`：目录、准则文件和已扫描项目状态。
- `GET /api/memory-bootstrap/prompt`：生成全局提示词。
- `POST /api/memory-bootstrap/config`：保存用户级 `agentsDir`、`codeRoot`。
- `POST /api/memory-bootstrap/init`：初始化全局准则和可选项目结构。
- `GET /api/memory-bootstrap/guide`：读取 `_agentchat/*.md`。
- `POST /api/memory-bootstrap/guide`：显式保存 `_agentchat/*.md`。

准则读写接口只允许访问 `_agentchat` 目录内的 `.md` 文件，并限制单文件大小。

## 测试

```bash
node --test test/memory-bootstrap.test.mjs
node --test test/memory-bootstrap-http.test.mjs
```

默认模板和生成逻辑随源码公开，便于社区审查；开源发布前仍需检查测试夹具、示例和文档中不包含真实个人路径、频道消息或密钥。
