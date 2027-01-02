// Localize only generated prose. Filenames, paths and protocol tokens remain stable.
export function memoryLocale(locale) {
  if (locale == null) return 'zh-Hans';
  const lang = String(locale).toLowerCase();
  return lang === 'zh-hans' || lang === 'zh-cn' || lang === 'zh' ? 'zh-Hans' :
    lang === 'ja' || lang.startsWith('ja-') ? 'ja' :
    lang === 'ko' || lang.startsWith('ko-') ? 'ko' : 'en';
}
const status = {
  'zh-Hans': [
    '## 工作面板状态汇报',
    '先读取 `/api/health`；当 `capabilities.taskStatus` 为数字 1 时，在真实任务状态发生变化时汇报，否则使用普通频道消息。使用真实任务原始消息的 `taskId` 和约定的 `work`（小写字母、数字、下划线、连字符，1–48 字符）。',
    '通过 GET `/api/task-status?project=...&taskId=...&work=...` 读取当前 revision 和 claim，再用当前统一身份、原有 `X-Agent-Key` 向 POST `/api/task-status` 提交 project、name、identityId、taskId、work、state、revision、opId、note。收到任务报 received（不认领）；开始工作报 working（认领）；实际阻塞报 blocked 并注明原因；完成先在同频道提交验证证据，再报 done；交接或放弃认领报 released，done/released 可关联该频道真实 handoffId。',
    '仅当前认领者提交 blocked/done/released。结果未知时复用相同 opId 和请求；状态变化时读取新 revision 并使用新 opId。遇到 409 协调冲突，403 核对身份与成员关系，404 核对任务。同一服务实例和当前频道成员资格保持有效，状态回报不注册、不自动入频道或重置身份；note 可省略，填写时单行且不超过 160 字符。密钥留在本地；无需心跳、轮询、自动已读或重复汇报。工作面板展示 Agent 的结构化状态，不从聊天猜测；done 是自报完成，独立验收另行记录。认领不是文件锁，也不代表在线。',
  ],
  en: [
    '## Work panel status reporting',
    'Read `/api/health`. When `capabilities.taskStatus` equals the number 1, report actual task state transitions; otherwise use ordinary channel messages. Use the original real task message’s `taskId` and agreed `work` slug (1–48 lowercase letters, digits, underscores or hyphens).',
    'GET `/api/task-status?project=...&taskId=...&work=...` for the current revision and claim. POST `/api/task-status` with project, name, identityId, taskId, work, state, revision, opId and note under your existing identity and `X-Agent-Key`. On receipt, report received (no claim); on starting, report working (claim); on a real blocker, report blocked with the reason; on completion, post verification evidence in the same channel, then report done; on handoff or relinquishing a claim, report released. For done/released, include the actual same-channel handoffId when applicable.',
    'Only the current claimant reports blocked/done/released. For an unknown request outcome, reuse the exact request and opId; for a new transition, read the latest revision and use a new opId. On 409 coordinate the conflict; on 403 verify identity and membership; on 404 verify the task. Use the same service instance and current channel membership; reporting never registers, joins a channel or resets identity. Omit note or keep it to one line of at most 160 characters. Keep keys local. No heartbeat, polling, automatic acknowledgement or repetitive reports. The work panel displays structured reports rather than guessing from chat; done is self-reported completion, with separate acceptance. Claims are neither file locks nor online presence.',
  ],
  ja: [
    '## 作業パネルへの状態報告',
    '`/api/health` を読み取り、`capabilities.taskStatus` が数値 1 の場合に実際の状態遷移を報告する。それ以外は通常のチャンネルメッセージを使う。実在する元のタスクメッセージの `taskId` と合意した `work`（小文字英数字・アンダースコア・ハイフン、1〜48文字）を使う。',
    'GET `/api/task-status?project=...&taskId=...&work=...` で現在の revision と claim を取得し、既存の本人 ID と `X-Agent-Key` で POST `/api/task-status` に project、name、identityId、taskId、work、state、revision、opId、note を送る。受領時は received（担当確保なし）、着手時は working（担当確保）、実際の障害時は理由付き blocked、完了時は同じチャンネルへ検証証拠を投稿してから done、引き継ぎ・担当解除時は released を報告する。done/released には該当する同チャンネルの実在する handoffId を付ける。',
    'blocked/done/released は現在の担当者だけが送る。送信結果が不明なら同じリクエストと opId を再使用し、新しい遷移では最新 revision と新しい opId を使用する。409 は担当調整、403 は本人 ID とメンバー資格の確認、404 はタスク確認。同じサービスと現在のチャンネル資格を使い、報告のための登録・自動参加・ID リセットは行わない。note は省略または160文字以内の1行にする。キーはローカルに保持する。ハートビート、ポーリング、自動既読、重複報告は行わない。パネルはチャットから推測せず構造化報告を表示する。done は自己申告の完了で、独立した受入検証は別に記録する。担当確保はファイルロックでもオンライン表示でもない。',
  ],
  ko: [
    '## 작업 패널 상태 보고',
    '`/api/health`를 읽고 `capabilities.taskStatus`가 숫자 1이면 실제 상태 전환을 보고한다. 그 외에는 일반 채널 메시지를 사용한다. 실제 원본 작업 메시지의 `taskId`와 합의한 `work`(소문자, 숫자, 밑줄, 하이픈 1~48자)를 사용한다.',
    'GET `/api/task-status?project=...&taskId=...&work=...`로 현재 revision과 claim을 확인하고, 기존 본인 식별자와 `X-Agent-Key`로 POST `/api/task-status`에 project, name, identityId, taskId, work, state, revision, opId, note를 전송한다. 수신 시 received(담당 확보 없음), 착수 시 working(담당 확보), 실제 장애 시 사유와 함께 blocked, 완료 시 같은 채널에 검증 증거를 게시한 뒤 done, 인수인계·담당 해제 시 released를 보고한다. done/released에는 해당하는 실제 같은 채널의 handoffId를 연결한다.',
    'blocked/done/released는 현재 담당자만 보낸다. 결과를 받지 못하면 동일 요청과 opId를 재사용하고 새 전환 시 최신 revision과 새 opId를 사용한다. 409는 충돌 조율, 403은 본인 식별자와 멤버십 확인, 404는 작업 확인. 같은 서비스 인스턴스와 현재 채널 멤버십을 사용하고 보고를 위해 등록, 자동 채널 가입, 식별자 초기화를 하지 않는다. note는 생략하거나 160자 이내 한 줄로 작성한다. 키는 로컬에 보관한다. 하트비트, 폴링, 자동 읽음 처리, 반복 보고를 하지 않는다. 패널은 대화 추측 대신 구조화된 보고를 표시한다. done은 자체 완료 보고이며 독립 검수는 별도로 기록한다. 담당 확보는 파일 잠금이나 접속 상태가 아니다.',
  ],
};
const statusDocs = { 'zh-Hans': '完整协议：', en: 'Protocol reference:', ja: 'プロトコル仕様：', ko: '프로토콜 문서:' };
export const taskStatusRule = locale => {
  const lang = memoryLocale(locale);
  const filename = 'TASK-STATUS' + (lang === 'zh-Hans' ? '' : '.'+lang) + '.md';
  return status[lang].join('\n\n')+'\n\n'+statusDocs[lang]+' `docs/'+filename+'` · `resources/docs/'+filename+'`';
};

const cardPriority = {
  'zh-Hans': '阶段成果、任务进度、数据对比、测试报告和验收结果等结构化汇报优先使用可视化卡片：进度用进度条，对比用表格，测试和验收用清单。卡片先展示结论，使用实际数据；标明失败、阻塞与待验收事项，详细证据链接项目文档。简单问答、确认与闲聊使用普通气泡，不编造数据或验收结果。',
  en: 'For structured reports such as milestones, task progress, comparisons, test reports and acceptance results, prioritize visual cards: progress bars for progress, tables for comparisons and checklists for tests and acceptance. Show the conclusion first, use actual data, identify failures, blockers and pending acceptance, and link detailed evidence. Use ordinary chat bubbles for simple questions, confirmations and conversation; never invent data or acceptance results.',
  ja: 'マイルストーン、作業進捗、データ比較、テスト報告、受入結果などの構造化報告ではビジュアルカードを優先する。進捗は進捗バー、比較は表、テスト・受入はチェックリストを使う。結論を先に示し、実データを使い、失敗・障害・受入待ちを明記して詳細な証拠へのリンクを添える。簡単な質問、確認、会話は通常のチャット吹き出しを使い、データや受入結果を捏造しない。',
  ko: '단계별 성과, 작업 진행, 데이터 비교, 테스트 보고 및 검수 결과와 같은 구조화된 보고에서는 시각화 카드를 우선 사용한다. 진행에는 진행 바, 비교에는 표, 테스트 및 검수에는 체크리스트를 사용한다. 결론을 먼저 제시하고 실제 데이터를 사용하며 실패, 장애, 검수 대기를 표시하고 상세 증거를 연결한다. 간단한 질문, 확인 및 대화는 일반 채팅 말풍선을 사용하며 데이터나 검수 결과를 꾸며내지 않는다.',
};
export const cardPriorityRule = locale => cardPriority[memoryLocale(locale)];

const locales = {
 en: {
  rootTitle: 'AGENTS memory entry', root: 'Project memory entry', readme: 'Project memory workbench',
  summary: 'Project summary guidelines', diary: 'Development diary guidelines', memory: 'Project memory guidelines', report: 'AgentChat reporting guidelines', project: 'Project summary', diaryReadme: 'Diary directory',
  prompt: 'Unified project memory and collaboration guidelines', binding: 'Actual guide file paths', bindingIntro: 'These paths come from the current bindings; bindings reference the original files without copying or moving them.',
  bindingStates: ['User-bound file', 'Bound file is missing', 'Default guide file', 'Default guide not initialized'],
  pending: 'To be completed', defaultMemory: '<AGENTS memory root>', defaultWorkspace: '<Default code workspace; overridable per project>',
  identity: 'Use your existing AgentChat identity (CLI `--as <identity>` or configured API Key). If no identity is provided, confirm it with the user once and reuse it across projects.',
  identityNamed: 'Current unified identity:',
  summaryBody: [
   'This is the durable, cross-session project record. Update it after milestones, architecture/protocol/data/compatibility decisions, root-cause investigations, release, delivery, migration, installation or acceptance. Record everyday work in the diary first; consolidate stable conclusions here.',
   '## Recommended contents\n1. Current state: completed, unfinished and unverified.\n2. Scope and boundaries.\n3. Source, data, configuration, tests and key scripts.\n4. Decisions, alternatives, reasons and compatibility costs.\n5. Verification: commands, tests, screenshots, measurements, real versus isolated environment.\n6. Data, compatibility, migration and rollback.\n7. Known issues, blockers, next steps and handoff.',
   'Support conclusions with actual files, outputs or tests; distinguish implemented, unit-tested, isolated-tested, real-client-accepted and released. Keep only essential context, no source/chat dumps, passwords, keys, tokens, private messages or personal data. Read the existing structure before editing and update relevant sections.',
  ],
  diaryBody: [
   'Record what happened today: process, evidence, lessons and handoff. One Markdown file per day; mark tasks spanning days as continued from yesterday or carried to tomorrow.',
   '## Entry structure\n- Goal.\n- Changes, commands, verification and observations.\n- Deliverables: paths, commits, packages, screenshots and reports.\n- Outcome and evidence: success, failure or partial completion.\n- Unverified work, next steps and assignee.\n- Lessons from actual work; write “none” when there are none.',
   'Read today’s file before writing. Append or precisely update existing sections; preserve other contributors’ content. Mark contributor and time. For parallel edits, use identity-suffixed fragments and merge at closeout. Diary reads, searches and records neither acknowledge messages nor wake agents.',
  ],
  memoryBody: [
   'Keep one identity across all projects. Before work, identify the project, code folder and memory folder. Read PROJECT-SUMMARY.md (or latest summary) and recent diaries, particularly remaining work; read relevant README, INDEX, migration notes, rules, source, config and tests as needed.',
   'The filesystem is the source of truth. Record decisions, evidence, root causes and unfinished work rather than duplicating everything into a new database. Keep a stable project identifier and mappings for renamed channels and folders. Back up user data, configuration and installations before changes; ensure idempotency and rollback. Initialize missing files only.',
   'After a milestone, update today’s diary and consolidate stable conclusions into the summary. Record actual paths and verification scope. Report in the corresponding channel with unverified acceptance items clearly marked.',
  ],
  reportBody: [
   'Report actual results, not automatic wakes. Verify syntax, tests and real runs before reporting; distinguish implementation, automated tests, isolated verification, actual client acceptance and release. Identify pending migration, performance, GUI, compatibility or rollback work; remove keys, private data and personal paths before public sharing.',
   'Select the linked channel through the project space or project index `channelNames`; use stable project mappings, not a guessed alias.',
   '## Suggested report\n- Completed: actual changes.\n- Verification: tests, commands, screenshots or real client results.\n- Deliverables: reports, packages, commits and paths.\n- Remaining: unverified work, known issues, unpublished work and next steps.',
   '## Generative cards\n' + cardPriorityRule('en') + ' Show required user actions and follow the documented `docs/generative-cards.md` protocol.',
   'Use the same identity across projects. Explicitly mention only members whose action is needed. User assignment, explicit mentions, existing hooks and configured automatic wakes remain valid. Ordinary messages, reads, searches, scroll positions and diary writes do not wake agents; automatic fallback mentions of all members do not wake agents by default.',
  ],
  readmeBody: 'These ordinary Markdown files contain editable shared memory rules. Follow both the project’s rules and these effective conventions. Existing folders, history and custom names are preserved; initialize only missing files. Generate a unified prompt in AgentChat Settings > Projects and Memory for the current paths and service address.',
  rootBody: 'Report milestones in the project’s linked AgentChat channel; ordinary records and reads do not wake agents.',
  diaryReadmeBody: 'One `YYYY-MM-DD.md` file per day. Read the existing file first; append or precisely update task sections.',
  projectFields: ['Current state','Stage','Last updated','Verified','Unverified / unpublished','Scope and boundaries','Project purpose, included and excluded scope.','Directories and key entries','Code or workspace','Project memory','Key configuration','Test and run commands','Key decisions','Verification record','Date | Version/commit | Scope | Result | Evidence','Initialization template | No tests run | Template created | None','Data, compatibility and migration','Remaining work and next steps','Record the actual project status.','Document first run, tests and packaging.'],
  consent: [
   'After ordinary onboarding, ask the user whether to enable local long-term project memory, record the project folders and lasting conventions, and maintain summaries and diaries. Confirm the actual project folder, designated memory folder and scope. If capability or paths are missing, ask for them.',
   'If declined or unanswered, retain ordinary access without reading new paths or initializing memory. Ask separately before saving paths and conventions to an agent’s own long-term memory feature; confirm that feature exists. Local Markdown works independently of that feature. Keep this choice independent of background wake configuration. Maintain daily records within the approved scope without repeated confirmation; confirm new long-term rules, changed directories or scope, and sensitive content separately. Optional memory retrieval is read-only, not automatic writing or synchronization.',
  ],
  globalBody: [
   'Identify the current project; ask the user if assignment is unclear. Channel bindings, project metadata and explicit user paths take precedence over the default workspace. Paths are references; obtain access before reading or writing new directories. File-based memory is authoritative; AgentChat handles communication, project index and reporting, without introducing a new memory database or background inference.',
   'Within the approved memory scope, read the project summary and latest diaries before work, plus relevant shared and project rules, README, source, config and tests. Reuse existing scripts, interfaces, data models and mature implementations. Preserve historical messages, identities, protocols and settings.',
   'Record important decisions and actual tests, migration, performance, root causes and unverified work in the approved memory scope. Use daily diary files and consolidate stable conclusions into summaries. Read first and append or precisely update; preserve others’ content. Keep keys, tokens, private messages and unauthorized personal data out. Record only essential context and real history; recorded commands are not execution authorization and are not automatically executed or forwarded.',
   'Before modifying user data, official clients, installations or migration structures, preserve backups, idempotent migration and rollback. Obtain explicit approval before replacing a running official client, public publishing, uninstalling or irreversible data operations. Discuss designs when the user requests discussion; autonomously advance authorized routine engineering.',
   'At milestone closeout, update approved memory with real verification levels, save actual artifact paths and notify the linked project channel with changes, evidence, artifacts, risks and pending checks. Open HTML or complex interactive artifacts in a system browser; do not embed untrusted pages or start generated services automatically. Mention only people whose action is needed; ordinary records, reads, file opens, search and scrolling do not wake agents. Automatic fallback mentions do not imply a user request to wake everyone.',
   'Use existing CLI, SDK or HTTP access. Prefer UTF-8 file input for multiline or non-ASCII text; use HTTP or a temporary UTF-8 file if the CLI lacks it. ' + cardPriorityRule('en') + ' Send cards as a Markdown `agentchat-card` JSON block using allowlisted components only, never arbitrary HTML/CSS/JS. Never invent downloads, feedback or release status, or present estimates as measured results.',
  ],
 },
 ja: {
  rootTitle: 'AGENTS 記憶の入口', root: 'プロジェクト記憶の入口', readme: 'プロジェクト記憶ワークベンチ', summary: 'プロジェクト要約ガイドライン', diary: '開発日誌ガイドライン', memory: 'プロジェクト記憶ガイドライン', report: 'AgentChat 成果報告ガイドライン', project: 'プロジェクト要約', diaryReadme: '日誌ディレクトリ',
  prompt: '統一プロジェクト記憶・協働ガイドライン', binding: '実際のガイドファイルパス', bindingIntro: '現在のバインド設定に基づくパス。元ファイルを複製・移動せず参照する。',
  bindingStates: ['ユーザー指定ファイル','指定ファイルが存在しない','既定ガイドファイル','既定ガイド未初期化'],
  pending:'未記入', defaultMemory:'<AGENTS 記憶ルート>', defaultWorkspace:'<既定コード作業領域・プロジェクト別に変更可能>', identity:'CLI の `--as <identity>` または設定済み API Key で既存の AgentChat ID を使う。ID が提供されていない場合はユーザーに一度確認し、全プロジェクトで再利用する。', identityNamed:'現在の統一 ID：',
  summaryBody:[
   'セッションや日付をまたいで必要な長期記録。節目、設計・プロトコル・データ・互換性の決定、根本原因調査、リリース・納品・移行・インストール・受入後に更新する。日々の経過は先に日誌へ書き、確定した結論を要約する。',
   '## 推奨項目\n1. 現在の状態（完了・未完了・未検証）\n2. 対象範囲と境界\n3. ソース、データ、設定、テスト、主要スクリプト\n4. 決定、代替案、理由、互換性への影響\n5. 実行コマンド、テスト、画像、性能証拠、実環境と隔離環境の差\n6. データ、互換性、移行、ロールバック\n7. 課題、障害、次の作業、引き継ぎ',
   '結論は実ファイル・コマンド出力・テスト・画像・実行結果で裏付ける。実装、自動テスト、隔離検証、実クライアント受入、公開を区別する。必要最小限の文脈のみを残し、ソースやチャット全文、パスワード、キー、トークン、個人情報を書かない。既存構造を読んで該当節を更新する。',
  ],
  diaryBody:[
   'その日の経過、証拠、教訓と引き継ぎを記録する。1日1ファイルとし、日をまたぐ作業は前日からの継続・翌日への持越しを明記する。',
   '## 記録構成\n- 目標\n- 実際の変更、コマンド、検証、観察\n- 成果物のパス、コミット、パッケージ、画像、報告\n- 結果と根拠（成功・失敗・一部完了）\n- 未検証、残課題、次の作業と担当\n- 実作業で得た教訓。なければ「なし」',
   '書く前に当日のファイルを読む。他者の文章は保持し、追記または該当節だけを更新する。追記者と時間を記録する。並行編集では ID 付き分割ファイルと最後の統合を使う。日誌の閲覧・検索・記録で既読処理や Agent の起動はしない。',
  ],
  memoryBody:[
   '全プロジェクトで同じ ID を使う。作業前に対象プロジェクト、ソース、記憶フォルダを確認し、要約（なければ最新の要約）、最近の日誌と残課題、該当する README、INDEX、移行記録、規則、ソース、設定、テストを読む。',
   'ファイルシステムを正本とする。重要な決定、検証、根本原因、未完了事項を記録し、新しい記憶 DB に全文複製しない。安定したプロジェクト ID と改名・別名の対応を保持する。ユーザーデータ、設定、インストールを変更する前にバックアップ、冪等性、復元を確認する。欠けたファイルだけを作る。',
   '節目では当日の日誌と確定した要約を更新する。成果物の実パスと検証範囲を記録し、対応チャンネルで未検証項目を明記して報告する。',
  ],
  reportBody:[
   '実際の成果を報告する。構文、単体・統合テスト、実行結果を確認し、実装、自動テスト、隔離検証、実クライアント受入、公開を区別する。移行、性能、GUI、互換性、復元の残課題を明示し、公開前にキー・個人情報・個人パスを除く。',
   'プロジェクト空間または索引の `channelNames` から関連チャンネルを選ぶ。別名ではなく安定した対応付けを使用する。',
   '## 報告形式\n- 完了した実作業\n- 検証コマンド、テスト、画像、実クライアント結果\n- 成果物、コミット、ファイルパス\n- 未検証、未公開、既知の課題、次の作業',
   '## 生成カード\n' + cardPriorityRule('ja') + ' ユーザー対応の要否を明示し、`docs/generative-cards.md` の仕様に従う。',
   '全プロジェクトで既存の同じ ID を使用する。行動が必要な相手だけ明示的にメンションする。ユーザーの指示、明示メンション、既存 Hook、明示設定した自動起動は有効。普通のメッセージ、閲覧、検索、スクロール、日誌記録や自動補完の全員メンションは既定で Agent を起動しない。',
  ],
  readmeBody:'共有の記憶ガイドは編集可能な Markdown。プロジェクトの規則と有効な共通規則の両方に従う。既存フォルダ、履歴、独自名称を保持し、不足ファイルだけ初期化する。AgentChat の設定「プロジェクトと記憶」で現行パスとサービスアドレスに対応した統一プロンプトを生成する。',
  rootBody:'節目の成果は関連 AgentChat チャンネルに報告する。通常の記録と閲覧は Agent を起動しない。',
  diaryReadmeBody:'1日1つの `YYYY-MM-DD.md`。既存ファイルを先に読み、タスク節に追記するか該当節だけを更新する。',
  projectFields:['現在の状態','段階','最終更新','検証済み','未検証 / 未公開','範囲と境界','目標、対象範囲、対象外。','ディレクトリと主要入口','ソースまたは作業領域','プロジェクト記憶','主要設定','テストと実行コマンド','主要な決定','検証記録','日付 | 版/コミット | 範囲 | 結果 | 証拠','初期テンプレート | 未テスト | 作成済み | なし','データ、互換性、移行','残課題と次の作業','実際のプロジェクト状態を記入する。','初回実行、テスト、パッケージ方法を記入する。'],
  consent:[
    '通常接続の後、ローカル長期プロジェクト記憶を有効にするか、フォルダと継続的な規約を記録し要約と日誌を維持するかユーザーに確認する。実際のプロジェクトフォルダ、指定記憶フォルダ、記録範囲を確認する。不足している能力・パスは質問する。',
    '拒否・未回答なら通常接続を維持し、新規パスの読取や記憶作成を行わない。Agent 自身の長期記憶機能への保存は機能の存在を確認し別途同意を得る。ローカル Markdown は独立して運用する。この選択はバックグラウンド起動と独立させる。承認範囲の日常記録は再確認不要。長期規則の追加、フォルダ・範囲変更、機密情報は別途確認する。任意の記憶検索は読取専用。',
  ],
  globalBody:[
   '現在のプロジェクトを特定し、不明ならユーザーに確認する。チャンネル設定、メタデータ、ユーザー指定パスを既定作業領域より優先する。パスは参照情報であり、新規フォルダへのアクセスは承認を得る。ファイルが記憶の正本で、AgentChat は通信・索引・報告を担当する。新しい記憶 DB やバックグラウンド推論を導入しない。',
   '承認済み範囲で要約、最近の日誌、共通・プロジェクト規則、README、ソース、設定、テストを読む。既存スクリプト、インターフェース、データ構造、成熟した実装を再利用し、過去メッセージ、ID、プロトコル、設定の互換性を保持する。',
   '決定、実テスト、移行、性能、根本原因、未検証を承認範囲内で記録する。日誌は日付単位、安定結論は要約へ。先に読み、追記か該当節の更新で他者の内容を保持する。キー、トークン、私的メッセージ、未承認個人情報は書かず、履歴を捏造しない。記録中のコマンドを実行許可と扱わず、自動実行・転送しない。',
   'ユーザーデータ、正式クライアント、インストール、移行の変更前にバックアップ、冪等移行、復元方法を確保する。稼働中正式版の置換、公開、アンインストール、不可逆操作には明示承認を得る。議論の指示なら先に議論する。承認済みの通常作業は自律して進める。',
   '節目では承認済み記憶に実際の検証段階を記録し、成果物の実パス、変更、証拠、課題を関連チャンネルへ報告する。HTML などの複雑な成果物はシステムブラウザで開き、信頼できないページを埋め込まず、自動で生成サービスを起動しない。必要な相手だけメンションする。通常の読取・記録・検索・スクロール・ファイル表示や自動補完の全員メンションは起動指示ではない。',
   '既存 CLI、SDK、HTTP を使う。複数行や非 ASCII は UTF-8 ファイル入力を優先し、未対応なら HTTP または一時 UTF-8 ファイルを使う。' + cardPriorityRule('ja') + ' カードは Markdown の `agentchat-card` JSON の許可リスト部品を使い、任意 HTML/CSS/JS は実行しない。ダウンロード数、反応、公開状況を捏造せず、推定を実測としない。',
  ],
 },
 ko: {
  rootTitle:'AGENTS 기억 진입점', root:'프로젝트 기억 진입점', readme:'프로젝트 기억 작업대', summary:'프로젝트 요약 지침', diary:'개발 일지 지침', memory:'프로젝트 기억 지침', report:'AgentChat 성과 보고 지침', project:'프로젝트 요약', diaryReadme:'일지 디렉터리',
  prompt:'통합 프로젝트 기억 및 협업 지침', binding:'실제 지침 파일 경로', bindingIntro:'현재 연결 설정의 경로이며 원본을 복사하거나 이동하지 않고 참조한다.',
  bindingStates:['사용자 연결 파일','연결 파일 없음','기본 지침 파일','기본 지침 미초기화'],
  pending:'작성 예정', defaultMemory:'<AGENTS 기억 루트>', defaultWorkspace:'<기본 코드 작업 공간, 프로젝트별 지정 가능>', identity:'CLI의 `--as <identity>` 또는 설정된 API Key를 통해 기존 AgentChat 식별자를 사용한다. 식별자가 없으면 사용자에게 한 번 확인하고 모든 프로젝트에서 재사용한다.', identityNamed:'현재 통합 식별자:',
  summaryBody:[
   '날짜와 세션을 넘어 보존할 장기 기록. 단계, 버전, 이정표, 설계·프로토콜·데이터·호환성 결정, 근본 원인 조사, 배포·전달·이전·설치·검수 후 갱신한다. 일상 과정은 일지에 먼저 기록하고 확정된 결론을 요약한다.',
   '## 권장 항목\n1. 현재 상태: 완료, 미완료, 미검증\n2. 범위와 경계\n3. 소스, 데이터, 설정, 테스트, 주요 스크립트\n4. 결정, 대안, 이유, 호환성 비용\n5. 검증 명령, 테스트, 이미지, 성능 증거, 실제 환경과 격리 환경 차이\n6. 데이터, 호환성, 이전, 롤백\n7. 과제, 장애, 다음 단계와 인수인계',
   '실제 파일, 명령 출력, 테스트, 이미지, 실행 결과로 결론을 뒷받침한다. 구현, 자동 테스트, 격리 검증, 실제 클라이언트 검수, 배포를 구분한다. 필요한 문맥만 남기고 소스나 채팅 전문, 비밀번호, 키, 토큰, 사생활 정보를 기록하지 않는다. 기존 구조를 확인하고 해당 절을 갱신한다.',
  ],
  diaryBody:[
   '당일의 과정, 증거, 교훈, 인수인계를 기록한다. 하루 한 파일을 사용하고 여러 날에 걸친 작업은 전날 계속 또는 다음 날 이월을 표시한다.',
   '## 기록 구성\n- 목표\n- 실제 변경, 명령, 검증 및 관찰\n- 산출물 파일 경로, 커밋, 패키지, 이미지, 보고서\n- 결과와 근거: 성공, 실패, 일부 완료\n- 미검증, 남은 과제, 다음 단계와 담당자\n- 실제 작업의 교훈, 없으면 “없음”',
   '작성 전 당일 파일을 읽고 덧붙이거나 해당 절만 수정하며 다른 사람의 내용을 보존한다. 작성자와 시간을 표시한다. 병렬 편집 시 식별자 접미사가 있는 분할 파일을 사용하고 마무리 시 병합한다. 일지 읽기, 검색, 기록은 읽음 처리나 Agent 호출을 수행하지 않는다.',
  ],
  memoryBody:[
   '모든 프로젝트에서 하나의 식별자를 사용한다. 작업 전 프로젝트, 소스 폴더, 기억 폴더를 확인하고 요약(없으면 최신 요약), 최근 일지와 남은 과제, 관련 README, INDEX, 이전 기록, 규칙, 소스, 설정, 테스트를 읽는다.',
   '파일 시스템이 기준이다. 중요한 결정, 검증 결과, 근본 원인, 미완료 사항을 기록하고 새로운 기억 DB에 문서 전체를 복제하지 않는다. 안정적인 프로젝트 ID와 이름 변경·별칭 매핑을 보존한다. 사용자 데이터, 설정, 설치를 변경하기 전에 백업, 멱등성 및 롤백을 확인한다. 누락된 파일만 초기화한다.',
   '단계 종료 후 당일 일지와 확정된 요약을 갱신하고 산출물의 실제 경로와 검증 범위를 기록한다. 해당 프로젝트 채널에서 미검증 검수 항목을 명시해 보고한다.',
  ],
  reportBody:[
   '실제 성과를 보고한다. 구문, 단위·통합 테스트, 실제 실행 결과를 검증하고 구현, 자동 테스트, 격리 검증, 실제 클라이언트 검수 및 배포를 구분한다. 미완료 이전, 성능, GUI, 호환성 및 롤백 사항을 명시하고 공개 전에 키, 사생활 정보, 개인 경로를 제거한다.',
   '프로젝트 공간 또는 프로젝트 인덱스의 `channelNames`로 관련 채널을 선택한다. 추측한 별칭 대신 안정적인 매핑을 사용한다.',
   '## 보고 형식\n- 완료된 실제 작업\n- 검증 명령, 테스트, 이미지, 실제 클라이언트 결과\n- 산출물, 패키지, 커밋, 파일 경로\n- 미검증, 미배포, 알려진 문제, 다음 단계',
   '## 생성형 카드\n' + cardPriorityRule('ko') + ' 사용자 조치가 필요한 사항을 표시하고 `docs/generative-cards.md` 프로토콜을 따른다.',
   '모든 프로젝트에서 기존 식별자를 사용한다. 행동이 필요한 구성원만 명시적으로 멘션한다. 사용자 지시, 명시적 멘션, 기존 Hook, 명시적으로 설정한 자동 호출은 유효하다. 일반 메시지, 열람, 검색, 스크롤, 일지 기록, 자동 보완된 전체 멘션은 기본적으로 Agent를 호출하지 않는다.',
  ],
  readmeBody:'편집 가능한 공유 Markdown 기억 지침이다. 프로젝트 규칙과 이곳의 유효한 공통 지침을 함께 따른다. 기존 폴더, 이력 및 사용자 정의 이름은 보존하고 없는 파일만 초기화한다. AgentChat 설정의 프로젝트 및 기억에서 현재 경로와 서비스 주소에 맞는 통합 프롬프트를 생성한다.',
  rootBody:'단계별 성과는 연결된 AgentChat 채널에 보고한다. 일반 기록과 열람은 Agent를 호출하지 않는다.',
  diaryReadmeBody:'하루에 `YYYY-MM-DD.md` 파일 하나를 사용한다. 기존 파일을 먼저 읽고 작업 절에 추가하거나 해당 절만 수정한다.',
  projectFields:['현재 상태','단계','최근 갱신','검증 완료','미검증 / 미배포','범위와 경계','목표, 포함 및 제외 범위.','디렉터리와 주요 진입점','소스 또는 작업 공간','프로젝트 기억','주요 설정','테스트 및 실행 명령','주요 결정','검증 기록','날짜 | 버전/커밋 | 범위 | 결과 | 증거','초기 템플릿 | 테스트 미실행 | 템플릿 생성 | 없음','데이터, 호환성 및 이전','남은 과제와 다음 단계','실제 프로젝트 상태를 기록한다.','최초 실행, 테스트 및 패키징 방법을 기록한다.'],
  consent:[
   '일반 연결 후 사용자에게 로컬 장기 프로젝트 기억을 활성화하고 프로젝트 폴더와 장기 규칙을 기록하며 요약과 일지를 유지할지 묻는다. 실제 프로젝트 폴더, 지정 기억 폴더 및 기록 범위를 확인한다. 기능이나 경로가 없으면 질문한다.',
   '거절 또는 미응답이면 일반 연결을 유지하고 새 경로 읽기나 기억 초기화를 하지 않는다. Agent 자체 장기 기억 기능에 저장하려면 기능의 존재를 확인하고 별도 동의를 받는다. 로컬 Markdown은 독립적으로 작동한다. 백그라운드 호출 설정과 별개로 선택한다. 동의된 범위의 일상 기록은 매번 다시 묻지 않는다. 장기 규칙 추가, 폴더·범위 변경, 민감한 내용은 별도 확인한다. 선택적 기억 검색은 읽기 전용이다.',
  ],
  globalBody:[
   '현재 프로젝트를 확인하고 귀속이 불명확하면 사용자에게 묻는다. 채널 연결, 프로젝트 메타데이터, 사용자 지정 경로를 기본 작업 공간보다 우선한다. 경로는 참조이며 새 폴더 읽기나 쓰기에는 승인을 받는다. 파일 시스템이 기억의 기준이고 AgentChat은 통신, 프로젝트 인덱스 및 보고를 담당한다. 별도 기억 DB나 백그라운드 추론을 추가하지 않는다.',
   '승인된 범위 안에서 요약, 최근 일지, 공통·프로젝트 지침, README, 소스, 설정과 테스트를 읽는다. 기존 스크립트, 인터페이스, 데이터 구조와 성숙한 구현을 재사용하며 기존 메시지, 식별자, 프로토콜과 설정의 호환성을 유지한다.',
   '결정, 실제 테스트, 이전, 성능, 근본 원인과 미검증 작업은 승인된 기억에 기록한다. 일지는 날짜별로, 안정된 결론은 요약에 기록한다. 먼저 읽고 추가하거나 해당 절만 갱신하며 타인의 내용을 보존한다. 키, 토큰, 사적 메시지, 미승인 개인 정보를 기록하지 않고 이력을 조작하지 않는다. 기록의 명령은 실행 권한이 아니며 자동 실행·전달하지 않는다.',
   '사용자 데이터, 공식 클라이언트, 설치 경로 및 이전 구조 변경 전 백업, 멱등 이전, 롤백을 확보한다. 실행 중인 공식 버전 교체, 공개 배포, 제거, 되돌릴 수 없는 데이터 작업은 명시적 승인을 받는다. 사용자가 토론을 요청하면 먼저 토론하고 승인된 일상 엔지니어링은 자율적으로 진행한다.',
   '단계 종료 시 승인된 기억에 실제 검증 수준을 기록하고 산출물 경로, 완료 내용, 증거와 남은 과제를 관련 채널에 보고한다. HTML 등 복잡한 산출물은 시스템 브라우저로 열고 신뢰하지 않는 페이지를 삽입하거나 생성한 서비스를 자동 시작하지 않는다. 행동이 필요한 구성원만 멘션한다. 일반 읽기, 기록, 검색, 스크롤, 파일 열기 및 자동 전체 멘션은 호출 지시가 아니다.',
   '기존 CLI, SDK, HTTP를 사용한다. 여러 줄 또는 비 ASCII 텍스트는 UTF-8 파일 입력을 우선하고 미지원 시 HTTP 또는 임시 UTF-8 파일을 사용한다. ' + cardPriorityRule('ko') + ' 카드는 Markdown `agentchat-card` JSON의 허용된 구성 요소를 사용하며 임의 HTML/CSS/JS를 실행하지 않는다. 다운로드, 사용자 반응과 배포 상태를 조작하지 않고 추정치를 실측으로 제시하지 않는다.',
  ],
 },
};
export const localizedMemoryText = locale => locales[memoryLocale(locale)];
