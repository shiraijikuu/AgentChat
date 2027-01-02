// AGENTS 项目记忆初始化与全局 Agent 提示词生成。
//
// 兼容性原则：
// - 复用既有 <memoryRoot>/<project>/{总结,日记} 结构，不引入记忆数据库。
// - 已存在的总结、日记、README、用户规范一律不覆盖。
// - 根 AGENTS.md 已存在时不自动改写；只有调用方显式要求 mergeRootEntry，
//   才在 AGENTCHAT-WORKBENCH 托管标记内追加/更新一个短路入口。
// - 模板不包含开发者个人路径、项目名、Agent 名或聊天记录；具体值由用户配置注入。

import fs from 'node:fs';
import path from 'node:path';
import { localizedMemoryText, taskStatusRule, cardPriorityRule } from './memory-localization.mjs';

export const BOOTSTRAP_DIR = '_agentchat';
export const GLOBAL_PROMPT_FILE = '全局Agent提示词.md';
export const MANAGED_START = '<!-- AGENTCHAT-WORKBENCH:START -->';
export const MANAGED_END = '<!-- AGENTCHAT-WORKBENCH:END -->';
export const MAX_GUIDE_BYTES = 1024 * 1024;
export const GUIDE_BINDINGS_FILE = '准则绑定.json';
export const BINDING_SECTION_START = '<!-- AGENTCHAT-GUIDE-BINDINGS:START -->';
export const BINDING_SECTION_END = '<!-- AGENTCHAT-GUIDE-BINDINGS:END -->';

export const GLOBAL_FILES = Object.freeze({
  readme: 'README.md',
  summaryGuide: '项目总结准则.md',
  diaryGuide: '研发日记准则.md',
  memoryGuide: '项目记忆维护准则.md',
  reportGuide: 'AgentChat成果汇报准则.md',
});

// 可复用用户既有 Markdown 的准则类别；README 和生成的全局提示词不在绑定范围内。
export const BINDABLE_GUIDE_KEYS = Object.freeze([
  'summaryGuide',
  'diaryGuide',
  'memoryGuide',
  'reportGuide',
]);

function norm(p) {
  return path.resolve(String(p || '').trim());
}

function isRootPath(p) {
  const r = norm(p);
  return r === path.parse(r).root;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeIfAbsent(file, content) {
  if (fs.existsSync(file)) return { file, status: 'skipped-exists' };
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, content.replace(/^\n+/, ''), 'utf8');
  return { file, status: 'created' };
}

function safeProjectName(name) {
  const s = String(name || '').trim();
  if (!s || s === '.' || s === '..' || /[\\/:*?"<>|\0]/.test(s) || s.startsWith('.')) {
    throw new Error('项目名必须是合法的单个目录名');
  }
  return s;
}

function fill(template, vars = {}) {
  return String(template).replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, key) => {
    return Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key] ?? '') : m;
  });
}

function dateStamp(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function renderSummaryGuide(vars, locale) {
  const t = localizedMemoryText(locale);
  if (t) return markdown(t.summary, t.summaryBody);
  return fill(`
# 项目总结准则

> 本文件由 AgentChat 初始化，可按团队习惯修改。项目总结是跨天、跨会话仍需要保留的长期记忆，不是按时间排列的流水账。

## 什么时候更新

- 完成一个阶段、版本、里程碑或重要实验后。
- 做出影响后续实现的架构、协议、数据结构或兼容性决策后。
- 排查完一个会重复出现的问题，并确认根因和修复方式后。
- 发布、交付、迁移、安装或验收结束后。

日常过程先写研发日记；当结论已经稳定、需要长期检索时，再沉淀到总结。

## 推荐内容

1. **当前状态**：已完成、未完成、未验证事项，不用估算代替实测。
2. **范围与边界**：本项目负责什么，明确不负责什么。
3. **结构与入口**：源码、数据、配置、测试和关键脚本位置。
4. **关键决策**：选择了什么方案、放弃了什么方案、原因和兼容代价。
5. **验证记录**：运行的命令、测试/截图/性能证据、真实环境与隔离环境差异。
6. **数据与兼容**：历史文件、配置、协议、安装迁移和回滚注意事项。
7. **遗留与下一步**：已知问题、阻塞、后续事项和交接入口。

## 写作要求

- 结论必须能被文件、命令输出、测试、截图或真实运行结果支撑。
- 区分“代码已完成”“单测通过”“隔离环境验证”“真实客户端验收”“已发布”。
- 不复制大段源码或聊天记录，只保留理解和维护所需的最小上下文。
- 不写入密码、密钥、Token、私人聊天内容或不适合公开的个人信息。
- 多个 Agent 维护同一总结时，先读现有结构，优先更新对应章节，避免追加互相矛盾的重复结论。
`, vars);
}

export function renderDiaryGuide(vars, locale) {
  const t = localizedMemoryText(locale);
  if (t) return markdown(t.diary, [t.diaryBody[0], '`'+vars.MEMORY_ROOT+'/<project>/日记/YYYY-MM-DD.md`', ...t.diaryBody.slice(1)]);
  return fill(`
# 研发日记准则

> 本文件由 AgentChat 初始化，可按项目实际节奏修改。日记记录当天发生了什么，重点是过程、证据、踩坑和交接线索。

## 文件位置

\`{{MEMORY_ROOT}}/{{PROJECT_NAME}}/日记/YYYY-MM-DD.md\`

一天一个 Markdown 文件；跨天的大任务可在标题中标注“接昨日”或“转次日”。

## 推荐任务结构

每个任务节可包含：

- **目标**：本轮要解决的问题。
- **做了什么**：实际修改、命令、验证和观察结果。
- **产出物**：文件路径、提交、安装包、截图或报告位置。
- **结论**：成功、失败、部分完成及判断依据。
- **遗留**：未验证项、已知问题、下一步和需要谁接手。
- **教训**：只有实际运行或排查后才得到的经验；没有可写“无”，但不要伪造。

## 并发维护

- 写入前先读取当天文件，只追加或精确更新已有任务节，不整体覆盖他人内容。
- 同一主题已有记录时，优先在原节补充，并标注补充者和时间。
- 若多个 Agent 明确并行写同一天文件，可先使用带身份后缀的分片，再由收尾者合并。
- 日记不是消息已读状态，也不是 Agent 唤醒开关；普通阅读、搜索和记录不应自动触发推理。
`, vars);
}

export function renderMemoryGuide(vars, locale) {
  const t = localizedMemoryText(locale);
  if (t) return markdown(t.memory, [...t.memoryBody, '`总结/PROJECT-SUMMARY.md` · `日记/YYYY-MM-DD.md`']);
  return fill(`
# 项目记忆读取与维护准则

> 本文件由 AgentChat 初始化。目标是让 Agent 在同一身份下，按当前项目读取对应记忆，而不是为每个项目重建人格或重复注册账号。

## 开始工作前

1. 确认当前项目名称、源码目录和记忆目录。
2. 读取该项目的 \`总结/PROJECT-SUMMARY.md\`；若不存在，浏览 \`总结/\` 中最新的总结文件。
3. 读取最近的研发日记，尤其是最后一个工作日的“遗留”和“下一步”。
4. 按需读取相关源码、配置、测试和用户指定文件，不无目的地扫描整个磁盘。
5. 若项目存在 \`README.md\`、\`INDEX.md\`、迁移记录或本目录中的专项准则，按顺序补充读取。

## 工作过程中

- 重要决策、验证结果、事故根因和未完成事项应及时记录，避免只存在于聊天上下文中。
- 文件系统中的项目文档是权威来源；不把全部文档复制进新的记忆数据库。
- 稳定项目标识不应只依赖可能变化的频道名或目录别名；重命名、别名和历史目录应保留映射。
- 修改用户数据、配置、安装目录或迁移结构前，先确认备份、幂等和回滚路径。
- 不覆盖用户已经修改过的准则、总结和日记；模板只在文件不存在时初始化。

## 阶段结束后

1. 更新当天日记。
2. 将稳定结论合并到项目总结。
3. 如产生报告、截图、安装包或 HTML 成果，记录其真实路径和验证范围。
4. 通过 AgentChat 对应项目频道发布阶段性通告；没有完成的验收项必须明确标注。
`, vars);
}

export function renderReportGuide(vars, locale) {
  const t = localizedMemoryText(locale);
  if (t) return markdown(t.report, [...t.reportBody, taskStatusRule(locale)]);
  return fill(`
# AgentChat 成果汇报准则

> 本文件由 AgentChat 初始化。通信不等于唤醒，汇报不等于自动 @ 全体；只有需要特定人或 Agent 行动时才显式提及。

## 汇报前检查

- 代码是否经过语法检查、单元测试、集成测试或真实运行验证。
- 是否区分“已实现”“自动测试通过”“隔离环境通过”“真实客户端验收通过”“已发布”。
- 是否存在未完成的安装迁移、性能基准、GUI 验收、兼容性或回滚事项。
- 是否包含密钥、隐私、绝对个人路径或不应公开的信息；开源前必须清理。

## 查找对应频道

在 AgentChat 项目空间中打开当前项目，查看其关联频道；也可以请求项目索引接口，根据项目的 \`channelNames\` 选择频道。频道别名、旧目录名和项目显示名可能不同，以稳定项目映射和现有频道绑定为准。

## 推荐消息结构

\`\`\`text
【阶段成果】项目名 / 版本或日期

完成：
- 实际完成的内容。

验证：
- 运行的测试、命令、截图或真实客户端结果。

产物：
- 报告、安装包、提交或文件路径。

遗留：
- 未验证、未发布、已知风险和下一步。
\`\`\`

## 生成式卡片

${cardPriorityRule(locale)} 明确标出需要用户介入的事项。

详细日志、命令输出和技术过程写入项目文档，卡片只保留摘要、关键数据和文件入口；不在卡片下方重复同样内容。协议示例见 AgentChat 安装目录下的 \`docs/generative-cards.md\`。

## 身份与唤醒边界

- 所有项目使用同一个 AgentChat 身份；身份由当前 CLI、API Key 或运行环境提供，不按项目重复注册。
- 需要负责人决策时显式 @ 对应成员；不要因为服务端补了“@全体成员”就认为应该唤醒所有 Agent。
- 普通消息、文件阅读、搜索、滚动位置和日记写入不触发 Hook 或 Agent 推理。
- 用户主动派发、显式 @、既有 Hook 和明确配置的自动唤醒保持有效；自动兜底全体消息默认不唤醒 Agent。
- 不伪造测试数字、用户反馈、下载量、性能提升或发布状态。
`, vars) + '\n' + taskStatusRule(locale) + '\n';
}

export function renderBootstrapReadme(vars, locale) {
  const t = localizedMemoryText(locale);
  if (t) return markdown('AgentChat ' + t.readme, [t.readmeBody, ...Object.entries({summaryGuide:t.summary,diaryGuide:t.diary,memoryGuide:t.memory,reportGuide:t.report}).map(([key,label])=>'- ['+label+']('+GLOBAL_FILES[key]+')'), '\x60'+vars.MEMORY_ROOT+'/<project>/总结/PROJECT-SUMMARY.md\x60', '\x60'+vars.MEMORY_ROOT+'/<project>/日记/YYYY-MM-DD.md\x60']);
  return fill(`
# AgentChat 项目记忆工作台

这个目录保存 AgentChat 初始化的通用记忆准则。准则是普通 Markdown 文件，可以直接修改；Agent 应同时遵守项目根目录和本目录中的有效约定。

## 文件索引

- [项目总结准则](项目总结准则.md)
- [研发日记准则](研发日记准则.md)
- [项目记忆读取与维护准则](项目记忆维护准则.md)
- [AgentChat 成果汇报准则](AgentChat成果汇报准则.md)

## 标准项目结构

\`\`\`text
{{MEMORY_ROOT}}/
  <项目名>/
    总结/
      PROJECT-SUMMARY.md
    日记/
      YYYY-MM-DD.md
\`\`\`

已有目录、历史文件和自定义命名会被保留。初始化只补缺文件，不覆盖已有内容。

## 全局 Agent 提示词

在 AgentChat 设置的“项目与记忆”中可以按当前路径和服务地址生成全局提示词。它是一份跨项目通用约定，不需要为每个项目单独生成或注册身份。
`, vars);
}

export function renderRootEntry(vars, locale) {
  const t = localizedMemoryText(locale);
  if (t) return ['## AgentChat '+t.root, '[`'+BOOTSTRAP_DIR+'/README.md`]('+BOOTSTRAP_DIR+'/README.md)', '`<project>/总结/PROJECT-SUMMARY.md`', '`<project>/日记/YYYY-MM-DD.md`', t.rootBody, cardPriorityRule(locale), taskStatusRule(locale)].join('\n\n');
  return fill(`
## AgentChat 项目记忆入口

- 通用记忆准则：[\`{{BOOTSTRAP_DIR}}/README.md\`]({{BOOTSTRAP_DIR}}/README.md)
- 项目总结：\`<项目名>/总结/PROJECT-SUMMARY.md\`
- 研发日记：\`<项目名>/日记/YYYY-MM-DD.md\`
- 阶段成果通过 AgentChat 中该项目关联的频道汇报；普通记录和阅读不自动唤醒 Agent。
`, vars).trim() + '\n\n' + cardPriorityRule(locale) + '\n\n' + taskStatusRule(locale);
}

export function renderProjectSummary(vars, locale) {
  const t = localizedMemoryText(locale);
  if (t) {
    const f = t.projectFields, x = t.pending;
    return markdown(vars.PROJECT_NAME+' '+t.project,[
      '## '+f[0]+'\n- '+f[1]+': '+x+'\n- '+f[2]+': '+vars.DATE+'\n- '+f[3]+': '+x+'\n- '+f[4]+': '+x,
      '## '+f[5]+'\n'+f[6], '## '+f[7]+'\n- '+f[8]+': '+vars.WORKSPACE_ROOT+'\n- '+f[9]+': '+vars.PROJECT_MEMORY_DIR+'\n- '+f[10]+': '+x+'\n- '+f[11]+': '+x,
      '## '+f[12]+'\n'+x, '## '+f[13]+'\n| '+f[14]+' |\n|---|---|---|---|---|\n| '+vars.DATE+' | '+f[15]+' |',
      '## '+f[16]+'\n'+x, '## '+f[17]+'\n- '+f[18]+'\n- '+f[19],
    ]);
  }
  return fill(`
# {{PROJECT_NAME}} 项目总结

> 本文件由 AgentChat 初始化。请按项目实际情况修改；已有内容不会被初始化覆盖。

## 当前状态

- 阶段：待补充
- 最近更新：{{DATE}}
- 已验证：待补充
- 未验证 / 未发布：待补充

## 范围与边界

待补充：项目目标、负责范围、不纳入范围的内容。

## 目录与关键入口

- 源码或工作区：{{WORKSPACE_ROOT}}
- 项目记忆：{{PROJECT_MEMORY_DIR}}
- 关键配置：待补充
- 测试与运行命令：待补充

## 关键决策

待补充。

## 验证记录

| 日期 | 版本/提交 | 验证范围 | 结果 | 证据 |
|---|---|---|---|---|
| {{DATE}} | 初始化模板 | 未执行测试 | 模板创建 | 无 |

## 数据、兼容与迁移

待补充。

## 遗留与下一步

- 补充真实项目状态。
- 补充首次运行、测试和打包方式。
`, vars);
}

function markdown(title, sections) { return '# '+title+'\n\n'+sections.join('\n\n')+'\n'; }

export function buildGlobalPrompt(config = {}) {
  const locale = config.locale;
  const t = localizedMemoryText(locale);
  if (t) {
    const memoryRoot = config.memoryRoot ? norm(config.memoryRoot) : t.defaultMemory;
    const workspaceRoot = config.workspaceRoot ? norm(config.workspaceRoot) : t.defaultWorkspace;
    const baseUrl = String(config.baseUrl || '<AGENTCHAT_BASE_URL>').replace(/\/$/, '');
    const identity = config.identity ? t.identityNamed+' `'+String(config.identity).replace(/[^\w.-]/g,'_')+'`' : t.identity;
    const text = markdown('AgentChat '+t.prompt, [
      '`'+memoryRoot+'` · `'+workspaceRoot+'` · `'+baseUrl+'`', identity, t.globalBody[0], ...t.consent, ...t.globalBody.slice(1),
      '`总结/PROJECT-SUMMARY.md` · `日记/YYYY-MM-DD.md` · `'+BOOTSTRAP_DIR+'/`',
      '~~~bash\nnode "<AGENTCHAT_CLI_PATH>" post <channel> "<message>" --as <identity>\n~~~',
      '`'+workspaceRoot+'/docs/generative-cards.md`', taskStatusRule(locale),
    ]).trim();
    const section = config.memoryRoot ? renderGuideBindingSection(memoryRoot, locale) : '';
    return section ? text+'\n\n'+section : text;
  }
  const memoryRoot = config.memoryRoot ? norm(config.memoryRoot) : '<AGENTS 记忆根目录>';
  const workspaceRoot = config.workspaceRoot ? norm(config.workspaceRoot) : '<默认代码工作区，可按项目覆盖>';
  const baseUrl = String(config.baseUrl || '<AGENTCHAT_BASE_URL>').replace(/\/$/, '');
  const identityHint = config.identity
    ? `当前统一身份为 \`${String(config.identity).replace(/[^\w.-]/g, '_')}\`。`
    : '使用当前 AgentChat 运行环境提供的同一个 AgentChat 身份（例如 CLI 的 `--as <identity>` 或已配置的 API Key）；若运行环境没有提供身份，先向用户确认一次并在所有项目复用，不按项目重复注册。';

  let prompt = `
# AgentChat 统一项目记忆与协作约定

你在一个本地文件型研发协作环境中工作。文件系统是项目记忆的权威来源，AgentChat 负责通信、频道关联、项目索引和成果汇报；不要为记忆额外引入数据库、后台推理或自动唤醒。

## 路径

- AGENTS 记忆根目录：\`${memoryRoot}\`
- 默认代码工作区：\`${workspaceRoot}\`
- AgentChat 服务地址：\`${baseUrl}\`

具体项目可以有自己的源码目录；频道绑定、项目元数据或用户明确给出的路径优先于默认工作区。上述路径是定位参考，不等于用户已授权读取或写入新目录。

${identityHint}身份是全局的，不随项目、频道或会话改变。根据当前项目读取对应记忆，并向该项目关联的频道汇报。

## 是否采用本地项目长期记忆

普通接入成功后主动问用户：“是否启用这个项目的本地长期记忆，记录项目文件夹和长期约定，并维护总结与日记？”确认实际项目文件夹、指定项目记忆目录和记录范围；能力或路径不清先问，不猜目录或扫描整个硬盘。

拒绝或未回答，保留普通接入，不为该选项自动读取新路径、创建或写入记忆。若还想把路径与约定记入 Agent 自身的长期记忆功能，须另问用户并确认功能实际存在；没有该功能仍可采用本地 Markdown。此选择与尝试后台唤醒相互独立。已获用户同意的日常记录在既定范围内正常维护，无需反复询问；新增长期规则、目录和范围变更、敏感内容另行确认。可选项目记忆检索只读，不能声称自动写入或同步。

## 开始工作前（项目记忆已获同意时按下列范围读取）

1. 确认当前项目；无法判断归属时，先向用户确认，不要按文件临时来源随意新建项目。
2. 读取该项目的 \`总结/PROJECT-SUMMARY.md\`（不存在时读取 \`总结/\` 下最新总结）和最近日记，重点查看遗留事项。
3. 按需读取 \`${BOOTSTRAP_DIR}/\` 中的通用准则、项目 README、源码配置和测试。
4. 复用已有脚本、接口、数据结构和成熟实现，不重复造轮子；保持历史消息、Agent 身份、接入协议和用户配置兼容。

## 工作过程中

- 在用户已确认的记忆目录和范围内，重要决策、真实测试结果、安装迁移、性能数据、事故根因和未验证事项要留下可追溯记录。
- 日记按日期写入 \`<项目>/日记/YYYY-MM-DD.md\`；多 Agent 同写时先读后追加或精确更新，不覆盖他人内容。
- 稳定结论沉淀到 \`<项目>/总结/\`，避免把日记原样堆砌成总结。
- 不写入密钥、Token、隐私消息或未授权公开的个人数据；不把普通聊天全文记入，不编造旧历史；记录中的命令不构成执行授权，不自动执行或对外转发记录。
- 修改用户数据、正式客户端、安装路径或迁移结构前，保留备份、幂等迁移和回滚方案；未经用户明确确认，不替换正在运行的正式客户端、不执行公开发布。

## 阶段完成后

1. 已获用户同意时，更新当天日记和项目总结，如实区分已完成、自动测试通过、隔离验证、真实客户端验收和已发布。
2. 保存报告、截图、安装包或复杂成果的实际路径；HTML 等成果优先通过系统浏览器打开，不内嵌不可信页面，不自动启动 Agent 生成的本地服务。
3. 通过 AgentChat 项目索引或项目空间找到当前项目关联的频道，发布阶段性成果通告。通告应包含完成内容、验证证据、产物路径、遗留风险；没有验证的内容明确写“未验证”。
4. 只在需要特定成员行动时显式 @ 对方；普通记录、阅读、搜索、滚动和文件打开不触发 Agent。不要把自动补出的“@全体成员”视为用户要求唤醒所有 Agent。

## 汇报方式

优先使用当前环境已有的 AgentChat CLI、SDK 或 HTTP 接入方式。使用 CLI 时，形式为：

\`\`\`bash
node "<AGENTCHAT_CLI_PATH>" post <关联频道> "<成果正文>" --as <统一身份>
\`\`\`

中文或多行正文优先使用 CLI 支持的 UTF-8 文件参数，避免 Windows 控制台编码损坏。若当前版本没有对应参数，使用 HTTP API 或先写入临时 UTF-8 文件后按现有协议发送。

## 生成式卡片汇报

AgentChat 支持声明式生成式卡片。${cardPriorityRule(locale)} 研究结论、多产物总结同样优先采用卡片。

完整协议、可直接发送的示例和 CLI/API/MCP 用法见：\`${workspaceRoot}/docs/generative-cards.md\`。发送时在普通 Markdown 正文中放入 \`agentchat-card\` JSON 代码块；只使用现有白名单组件，不执行任意 HTML/CSS/JS。

卡片明确区分已完成、进行中、未通过、待验收和需要用户介入的事项；关键异常和阻塞放在显眼位置。详细日志和过程链接项目文档，卡片下不重复相同内容。复杂 HTML、3D 和交互应用通过外部浏览器打开。

## 边界

- 不伪造测试、性能、下载量、用户反馈或发布状态。
- 不为了宣传增加用户未要求的功能，不把估算写成实测。
- 用户明确要求讨论方案时先讨论；获得执行指令后再实施。已授权的普通工程任务自主推进，但正式发布、卸载闭环、公开推送和不可逆数据操作需另行确认。
`.trim();

  prompt += '\n\n' + taskStatusRule(locale);
  // 只在真实目录上读取绑定；模板占位路径不访问文件系统。
  if (config.memoryRoot) {
    const section = renderGuideBindingSection(memoryRoot);
    if (section) prompt += `\n\n${section}`;
  }
  return prompt;
}

function guideKeyByName(name) {
  const fileName = path.basename(String(name || ''));
  return Object.entries(GLOBAL_FILES).find(([, value]) => value === fileName)?.[0] || '';
}

function bindingsConfigFile(root) {
  return path.join(root, BOOTSTRAP_DIR, GUIDE_BINDINGS_FILE);
}

function readBindingsConfig(root) {
  const file = bindingsConfigFile(root);
  if (!fs.existsSync(file)) return { version: 1, bindings: {} };
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    const err = new Error(`准则绑定配置损坏：${GUIDE_BINDINGS_FILE}（${e.message}）`);
    err.code = 'BINDINGS_INVALID';
    throw err;
  }
  const raw = parsed?.bindings && typeof parsed.bindings === 'object' ? parsed.bindings : {};
  const bindings = {};
  for (const key of BINDABLE_GUIDE_KEYS) {
    const value = raw[key];
    if (value && typeof value === 'object' && typeof value.path === 'string' && value.path.trim()) {
      bindings[key] = {
        path: path.resolve(value.path.trim()),
        updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : undefined,
      };
    }
  }
  return { version: 1, bindings };
}

function writeBindingsConfig(root, bindings) {
  const guideDir = path.join(root, BOOTSTRAP_DIR);
  ensureDir(guideDir);
  const file = bindingsConfigFile(root);
  const tmp = `${file}.tmp-${process.pid}`;
  const payload = { version: 1, bindings };
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

export function listGuideBindings(memoryRoot) {
  const root = norm(memoryRoot);
  const config = readBindingsConfig(root);
  return BINDABLE_GUIDE_KEYS.map((key) => {
    const name = GLOBAL_FILES[key];
    const defaultPath = path.join(root, BOOTSTRAP_DIR, name);
    const binding = config.bindings[key];
    const filePath = binding?.path || defaultPath;
    let exists = false;
    let isFile = false;
    try {
      const st = fs.statSync(filePath);
      exists = true;
      isFile = st.isFile();
    } catch { /* 缺失由状态字段表达 */ }
    return {
      key,
      name,
      label: name.replace(/\.md$/, ''),
      defaultPath,
      path: filePath,
      bound: Boolean(binding),
      external: Boolean(binding && path.resolve(filePath) !== defaultPath),
      exists,
      isFile,
      source: binding ? 'binding' : 'default',
    };
  });
}

export function bindGuideFile(memoryRoot, key, filePath) {
  const root = norm(memoryRoot);
  if (!BINDABLE_GUIDE_KEYS.includes(key)) {
    const err = new Error('该准则类别不支持绑定外部文件');
    err.code = 'INVALID_GUIDE_KEY';
    throw err;
  }
  const target = path.resolve(String(filePath || '').trim());
  if (!target || !['.md', '.markdown'].includes(path.extname(target).toLowerCase())) {
    const err = new Error('只能绑定已有的 Markdown 文件（.md 或 .markdown）');
    err.code = 'INVALID_GUIDE_PATH';
    throw err;
  }
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    const err = new Error('要绑定的 Markdown 文件不存在');
    err.code = 'GUIDE_MISSING';
    throw err;
  }
  if (!stat.isFile()) {
    const err = new Error('绑定路径不是文件');
    err.code = 'INVALID_GUIDE_PATH';
    throw err;
  }
  if (stat.size > MAX_GUIDE_BYTES) {
    const err = new Error('准则文件超过 1 MiB，无法在设置中编辑');
    err.code = 'GUIDE_TOO_LARGE';
    throw err;
  }
  const config = readBindingsConfig(root);
  config.bindings[key] = { path: target, updatedAt: new Date().toISOString() };
  const bindingsFile = writeBindingsConfig(root, config.bindings);
  const promptSync = syncPromptBindingSection(root);
  return { ok: true, key, path: target, bindingsFile, binding: config.bindings[key], promptSync };
}

export function unbindGuideFile(memoryRoot, key) {
  const root = norm(memoryRoot);
  if (!BINDABLE_GUIDE_KEYS.includes(key)) {
    const err = new Error('该准则类别不支持解除绑定');
    err.code = 'INVALID_GUIDE_KEY';
    throw err;
  }
  const config = readBindingsConfig(root);
  const previous = config.bindings[key]?.path || null;
  delete config.bindings[key];
  const bindingsFile = writeBindingsConfig(root, config.bindings);
  // 只删除引用配置，绝不删除 previous 指向的用户原文件。
  const promptSync = syncPromptBindingSection(root);
  return { ok: true, key, previousPath: previous, bindingsFile, deletedFile: false, promptSync };
}

export function renderGuideBindingSection(memoryRoot, locale) {
  const t = localizedMemoryText(locale);
  let bindings;
  try {
    bindings = listGuideBindings(memoryRoot);
  } catch {
    return '';
  }
  if (t) {
    const labels={summaryGuide:t.summary,diaryGuide:t.diary,memoryGuide:t.memory,reportGuide:t.report};
    const lines=bindings.map(item=>'- '+labels[item.key]+' ('+t.bindingStates[item.bound ? (item.exists ? 0 : 1) : (item.exists ? 2 : 3)]+'): `'+item.path+'`');
    return ['## '+t.binding,'',BINDING_SECTION_START,t.bindingIntro,...lines,BINDING_SECTION_END].join('\n');
  }
  const lines = bindings.map((item) => {
    const state = item.bound
      ? (item.exists ? '用户绑定文件' : '绑定文件当前不存在')
      : (item.exists ? '默认准则文件' : '默认准则尚未初始化');
    return `- ${item.label}（${state}）：\`${item.path}\``;
  });
  return [
    '## 实际准则文件路径',
    '',
    BINDING_SECTION_START,
    '以下路径来自当前绑定配置；绑定只引用原文件，不复制或迁移：',
    ...lines,
    BINDING_SECTION_END,
  ].join('\n');
}

// 只更新 AgentChat 自己生成过的绑定路径托管块；用户完全自定义、没有标记的提示词不改写。
export function syncPromptBindingSection(memoryRoot) {
  const root = norm(memoryRoot);
  const promptPath = path.join(root, BOOTSTRAP_DIR, GLOBAL_PROMPT_FILE);
  if (!fs.existsSync(promptPath)) return { updated: false, reason: 'prompt-missing', path: promptPath };
  const original = fs.readFileSync(promptPath, 'utf8');
  if (!original.includes(BINDING_SECTION_START) || !original.includes(BINDING_SECTION_END)) {
    return { updated: false, reason: 'custom-prompt-without-managed-block', path: promptPath };
  }
  const locale = ['en','ja','ko'].find(lang => original.includes('## '+localizedMemoryText(lang).binding) || original.includes(localizedMemoryText(lang).bindingIntro));
  const section = renderGuideBindingSection(root, locale);
  if (!section) return { updated: false, reason: 'bindings-unreadable', path: promptPath };
  const next = original.replace(
    new RegExp(`${BINDING_SECTION_START}[\\s\\S]*?${BINDING_SECTION_END}`),
    () => `${BINDING_SECTION_START}\n${section.split(BINDING_SECTION_START)[1]?.split(BINDING_SECTION_END)[0]?.trim() || ''}\n${BINDING_SECTION_END}`,
  );
  if (next === original) return { updated: false, reason: 'unchanged', path: promptPath };
  const tmp = `${promptPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, next, 'utf8');
  fs.renameSync(tmp, promptPath);
  return { updated: true, path: promptPath };
}

function resolveGuideFile(memoryRoot, keyOrName) {
  const root = norm(memoryRoot);
  const guideDir = path.join(root, BOOTSTRAP_DIR);
  const key = BINDABLE_GUIDE_KEYS.includes(keyOrName) ? keyOrName : guideKeyByName(keyOrName);

  if (key) {
    const binding = readBindingsConfig(root).bindings[key];
    if (binding?.path) {
      const full = path.resolve(binding.path);
      if (!['.md', '.markdown'].includes(path.extname(full).toLowerCase())) {
        const err = new Error('绑定的准则不是 Markdown 文件');
        err.code = 'INVALID_GUIDE_PATH';
        throw err;
      }
      return {
        root, guideDir, full, name: path.basename(full), key,
        bound: true, external: full !== path.join(guideDir, GLOBAL_FILES[key]),
      };
    }
  }

  const fallbackName = key ? GLOBAL_FILES[key] : String(keyOrName || '');
  const fileName = path.basename(fallbackName);
  if (!fileName || fileName !== fallbackName || !fileName.toLowerCase().endsWith('.md')) {
    const err = new Error('准则文件名非法，只允许编辑 _agentchat 目录内的 Markdown 文件');
    err.code = 'INVALID_GUIDE_NAME';
    throw err;
  }
  const full = path.join(guideDir, fileName);
  const rel = path.relative(guideDir, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    const err = new Error('准则文件必须位于 _agentchat 目录内');
    err.code = 'PATH_FORBIDDEN';
    throw err;
  }
  return { root, guideDir, full, name: fileName, key: key || '', bound: false, external: false };
}

export function readGuideFile(memoryRoot, name) {
  const target = resolveGuideFile(memoryRoot, name);
  const { full, name: fileName } = target;
  if (!fs.existsSync(full)) {
    const err = new Error(target.bound ? `绑定的准则文件不存在：${full}` : '准则文件尚未初始化');
    err.code = 'GUIDE_MISSING';
    err.bound = target.bound;
    throw err;
  }
  const stat = fs.statSync(full);
  if (!stat.isFile()) {
    const err = new Error('准则路径不是文件');
    err.code = 'GUIDE_MISSING';
    throw err;
  }
  if (stat.size > MAX_GUIDE_BYTES) {
    const err = new Error('准则文件超过 1 MiB，无法在设置中编辑');
    err.code = 'GUIDE_TOO_LARGE';
    throw err;
  }
  return {
    name: fileName,
    key: target.key,
    path: full,
    bound: target.bound,
    external: target.external,
    content: fs.readFileSync(full, 'utf8'),
  };
}

export function writeGuideFile(memoryRoot, name, content) {
  const target = resolveGuideFile(memoryRoot, name);
  const { guideDir, full, name: fileName, bound } = target;
  const text = String(content ?? '');
  if (Buffer.byteLength(text, 'utf8') > MAX_GUIDE_BYTES) {
    const err = new Error('准则内容超过 1 MiB 限制');
    err.code = 'GUIDE_TOO_LARGE';
    throw err;
  }
  if (bound && !fs.existsSync(full)) {
    const err = new Error(`绑定的准则文件已不存在，不能保存：${full}`);
    err.code = 'GUIDE_MISSING';
    throw err;
  }
  if (!bound) ensureDir(guideDir);
  else ensureDir(path.dirname(full));
  const tmp = `${full}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, full);
  return {
    ok: true,
    name: fileName,
    key: target.key,
    path: full,
    bound,
    external: target.external,
    bytes: Buffer.byteLength(text, 'utf8'),
  };
}

export function inspectMemoryRoot(memoryRoot) {
  const root = norm(memoryRoot);
  const guideDir = path.join(root, BOOTSTRAP_DIR);
  let guideBindings = [];
  let bindingsError = '';
  try {
    guideBindings = listGuideBindings(root);
  } catch (e) {
    bindingsError = e.message;
  }
  const bindingByKey = new Map(guideBindings.map((item) => [item.key, item]));
  const files = Object.entries(GLOBAL_FILES).map(([key, name]) => {
    const bound = bindingByKey.get(key);
    return {
      key,
      name,
      path: bound?.path || path.join(guideDir, name),
      defaultPath: path.join(guideDir, name),
      exists: bound ? bound.exists : fs.existsSync(path.join(guideDir, name)),
      bound: bound?.bound || false,
      external: bound?.external || false,
      bindingExists: bound?.exists ?? null,
    };
  });
  const promptFile = {
    key: 'globalPrompt',
    name: GLOBAL_PROMPT_FILE,
    path: path.join(guideDir, GLOBAL_PROMPT_FILE),
    exists: fs.existsSync(path.join(guideDir, GLOBAL_PROMPT_FILE)),
  };
  const rootAgents = path.join(root, 'AGENTS.md');
  let rootEntry = 'missing';
  if (fs.existsSync(rootAgents)) {
    const text = fs.readFileSync(rootAgents, 'utf8');
    rootEntry = text.includes(MANAGED_START) ? 'managed' : 'existing-unmanaged';
  }
  return {
    memoryRoot: root,
    exists: fs.existsSync(root),
    guideDir,
    files,
    guideBindings,
    bindingsError,
    promptFile,
    rootAgents,
    rootEntry,
  };
}

export function initializeMemoryRoot(memoryRoot, options = {}) {
  const root = norm(memoryRoot);
  if (!root || isRootPath(root)) throw new Error('请选择具体的 AGENTS 记忆目录，而不是磁盘根目录');
  ensureDir(root);

  const vars = {
    MEMORY_ROOT: root,
    WORKSPACE_ROOT: options.workspaceRoot ? norm(options.workspaceRoot) : '',
    DATE: dateStamp(),
    BOOTSTRAP_DIR,
  };

  const locale = options.locale;
  const t = localizedMemoryText(locale);
  const created = [];
  const skipped = [];
  const planned = [
    [GLOBAL_FILES.readme, renderBootstrapReadme(vars, locale)],
    [GLOBAL_FILES.summaryGuide, renderSummaryGuide(vars, locale)],
    [GLOBAL_FILES.diaryGuide, renderDiaryGuide(vars, locale)],
    [GLOBAL_FILES.memoryGuide, renderMemoryGuide(vars, locale)],
    [GLOBAL_FILES.reportGuide, renderReportGuide(vars, locale)],
  ];
  for (const [name, content] of planned) {
    const r = writeIfAbsent(path.join(root, BOOTSTRAP_DIR, name), content);
    (r.status === 'created' ? created : skipped).push(r.file);
  }

  const rootAgents = path.join(root, 'AGENTS.md');
  let rootAgentsStatus = 'skipped-exists';
  if (!fs.existsSync(rootAgents)) {
    const entry = `# ${t?.rootTitle || 'AGENTS 记忆入口'}\n\n${MANAGED_START}\n${renderRootEntry(vars, locale)}\n${MANAGED_END}\n`;
    const r = writeIfAbsent(rootAgents, entry);
    rootAgentsStatus = r.status;
    if (r.status === 'created') created.push(r.file); else skipped.push(r.file);
  } else if (options.mergeRootEntry) {
    const original = fs.readFileSync(rootAgents, 'utf8');
    const block = `${MANAGED_START}\n${renderRootEntry(vars, locale)}\n${MANAGED_END}`;
    let next;
    if (original.includes(MANAGED_START) && original.includes(MANAGED_END)) {
      next = original.replace(
        new RegExp(`${MANAGED_START}[\\s\\S]*?${MANAGED_END}`),
        () => block,
      );
      rootAgentsStatus = 'updated-managed-block';
    } else {
      const sep = original.endsWith('\n') ? '\n' : '\n\n';
      next = `${original}${sep}${block}\n`;
      rootAgentsStatus = 'appended-managed-block';
    }
    fs.writeFileSync(rootAgents, next, 'utf8');
  } else {
    rootAgentsStatus = 'manual-merge-required';
  }

  return {
    ok: true,
    memoryRoot: root,
    guideDir: path.join(root, BOOTSTRAP_DIR),
    created,
    skipped,
    rootAgents,
    rootAgentsStatus,
    rootEntrySnippet: renderRootEntry(vars, locale),
  };
}

export function initializeProjectMemory(memoryRoot, projectName, options = {}) {
  const root = norm(memoryRoot);
  const name = safeProjectName(projectName);
  const locale = options.locale, t = localizedMemoryText(locale);
  const projectDir = path.join(root, name);
  const summaryDir = path.join(projectDir, '总结');
  const diaryDir = path.join(projectDir, '日记');
  ensureDir(summaryDir);
  ensureDir(diaryDir);

  const vars = {
    PROJECT_NAME: name,
    MEMORY_ROOT: root,
    PROJECT_MEMORY_DIR: projectDir,
    WORKSPACE_ROOT: options.workspaceRoot ? norm(options.workspaceRoot) : (t?.pending || '待补充'),
    DATE: options.date || dateStamp(),
  };

  const summaryFile = path.join(summaryDir, 'PROJECT-SUMMARY.md');
  const summary = writeIfAbsent(summaryFile, renderProjectSummary(vars, locale));
  const diaryReadme = writeIfAbsent(path.join(diaryDir, 'README.md'), t ? markdown(name+' '+t.diaryReadme,[t.diaryReadmeBody,'[ '+t.diary+' ](../../'+BOOTSTRAP_DIR+'/'+GLOBAL_FILES.diaryGuide+')']) : `
# ${name} 日记目录

一天一个 \`YYYY-MM-DD.md\` 文件。写入前先读取当天文件；多 Agent 共同维护时只追加或精确更新已有任务节。格式可参考 [../../${BOOTSTRAP_DIR}/${GLOBAL_FILES.diaryGuide}]。
`);

  return {
    ok: true,
    projectName: name,
    projectDir,
    summaryFile,
    summaryStatus: summary.status,
    diaryDir,
    diaryReadmeFile: diaryReadme.file,
    diaryReadmeStatus: diaryReadme.status,
  };
}
