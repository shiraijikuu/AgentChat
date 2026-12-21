import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCard, parseCardFences, cardExample, messageSearchText, CARD_PROTOCOL_VERSION } from '../src/card-protocol.mjs';

test('完整示例卡片通过校验并保留白名单组件', () => {
  const r = validateCard(cardExample());
  assert.equal(r.ok, true);
  assert.equal(r.card.version, CARD_PROTOCOL_VERSION);
  assert.equal(r.card.components[0].type, 'row');
  assert.equal(r.card.components[0].children.length, 3);
});

test('未知组件和危险动作被降级或移除，不抛异常', () => {
  const r = validateCard({
    version: '1.0',
    components: [
      { type: 'iframe', src: 'https://example.com' },
      { type: 'button', label: '坏按钮', action: { type: 'eval', code: 'alert(1)' } },
      { type: 'button', label: '外链', action: { type: 'openUrl', url: 'javascript:alert(1)' } },
      { type: 'progress', value: 3 },
    ],
  });
  assert.equal(r.ok, true);
  assert.equal(r.card.components[0].type, 'unsupported');
  assert.equal(r.card.components[1].type, 'unsupported');
  assert.equal(r.card.components[2].type, 'unsupported');
  assert.equal(r.card.components[3].value, 1);
});

test('不支持的主版本明确返回不支持，缺少组件数组失败', () => {
  assert.equal(validateCard({ version: '9.0', components: [] }).supported, false);
  assert.equal(validateCard({ version: '1.0' }).ok, false);
});

test('图片组件允许安全 HTTP URL 与本地图片路径，拒绝脚本和非图片文件', () => {
  const r = validateCard({
    version: '1.0',
    components: [
      { type: 'image', url: 'https://example.com/a.png', alt: '网络图' },
      { type: 'image', localPath: 'E:\\codex\\AGENTS\\demo\\截图\\验收.jpg', alt: '本地图' },
      { type: 'image', url: 'javascript:alert(1)' },
      { type: 'image', path: 'E:\\codex\\AGENTS\\demo\\日记\\note.md' },
    ],
  });
  assert.equal(r.ok, true);
  assert.equal(r.card.components[0].url, 'https://example.com/a.png');
  assert.equal(r.card.components[1].path, 'E:\\codex\\AGENTS\\demo\\截图\\验收.jpg');
  assert.equal(r.card.components[2].type, 'unsupported');
  assert.equal(r.card.components[3].type, 'unsupported');
});

test('从 Markdown 代码块解析卡片，普通代码块不误判', () => {
  const body = [
    '前面的说明',
    '```agentchat-card',
    JSON.stringify(cardExample()),
    '```',
    '```js',
    'console.log("not card")',
    '```',
  ].join('\n');
  const cards = parseCardFences(body);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].card.title, '测试报告');

  const broken = parseCardFences('```agentchat-card\n{bad json}\n```');
  assert.equal(broken.length, 1);
  assert.equal(broken[0].card, null);
  assert.match(broken[0].error, /JSON|Unexpected/i);
});

test('搜索摘要保留卡片可读字段并去掉协议 JSON 包装', () => {
  const card = {
    version: '1.0',
    title: 'Build33 验收卡片',
    components: [
      { type: 'text', text: '表格与进度内容' },
      { type: 'stat', label: '通过率', value: '301/301' },
      { type: 'table', columns: ['模块', '结果'], rows: [['搜索', '可读摘要']] },
      { type: 'button', label: '定位文件', action: { type: 'revealPath', path: 'E:\\demo\\report.md' } },
    ],
  };
  const body = `请看卡片：\n\`\`\`agentchat-card\n${JSON.stringify(card)}\n\`\`\``;
  const text = messageSearchText(body);
  assert.match(text, /Build33 验收卡片/);
  assert.match(text, /表格与进度内容/);
  assert.match(text, /通过率/);
  assert.match(text, /301\/301/);
  assert.match(text, /可读摘要/);
  assert.match(text, /定位文件/);
  assert.match(text, /E:\\demo\\report\.md/);
  assert.doesNotMatch(text, /"components"\s*:/);
  assert.doesNotMatch(text, /agentchat-card/);
});
