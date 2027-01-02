import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {createAppSettings,normalizeAppSettings} from '../electron/app-settings.mjs';
import {appearanceToCss} from '../ui/appearance.mjs';
const m=await import('../ui/i18n.mjs').catch(e=>e);
test('locale choice supports four languages, manual override and system fallback',()=>{
 assert.equal(typeof m.resolveLocale,'function');
 assert.equal(m.resolveLocale('system',['zh-TW']),'zh-Hans');assert.equal(m.resolveLocale('system',['fr-FR','ja-JP']),'en');assert.equal(m.resolveLocale('system',['de-DE','zh-CN']),'en');assert.equal(m.resolveLocale('system',['ru-RU','ko-KR']),'en');assert.equal(m.resolveLocale('system',[]),'en');assert.equal(m.resolveLocale('system',['ja-JP','en-US']),'ja');assert.equal(m.resolveLocale('system',['ko-KR']),'ko');assert.equal(m.resolveLocale('system',['en-GB']),'en');assert.equal(m.resolveLocale('system',['fr-FR']),'en');assert.equal(m.resolveLocale('ja',['ko-KR']),'ja');assert.equal(m.normalizeLocalePreference('__proto__'),'system');
});
test('all dictionary keys translate, unknown keys explicit and user interpolation unchanged',()=>{
 assert.equal(typeof m.getMessages,'function');const base=Object.keys(m.getMessages('zh-Hans')).sort();assert.ok(base.length>=30);for(const locale of ['en','ja','ko'])assert.deepEqual(Object.keys(m.getMessages(locale)).sort(),base);
 m.setLocalePreference('en',[]);assert.equal(m.t('nav.channels'),'Channels');assert.equal(m.t('work.note',{note:'中文 日本語 한국어 <b>& literal'}),'Note: 中文 日本語 한국어 <b>& literal');assert.equal(m.t('missing-qa-key'),'missing-qa-key');
});
test('explicit dates show full original year month day without reinterpreting source offset',()=>{
 assert.equal(typeof m.formatYmd,'function');for(const [locale,expected]of [['zh-Hans','2027年1月2日'],['en','Jan 2, 2027'],['ja','2027年1月2日'],['ko','2027년 1월 2일']])assert.equal(m.formatYmd('2027-01-02',locale),expected);
 assert.equal(m.formatWorkDate('2027-01-02T23:59:00-05:00','en'),'Jan 2, 2027 23:59');assert.equal(m.formatYmd('2027-13-02','en'),'2027-13-02');
});
test('desktop locale preference persists only when explicitly changed and keeps old appearance',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ac-i18n-settings-'));t.after(()=>{assert.ok(path.basename(dir).startsWith('ac-i18n-settings-'));fs.rmSync(dir,{recursive:true,force:true})});
 const old={closeAction:'tray',appearance:{mode:'dark',accent:'#123456',background:'#0D0F13',foreground:'#E6E8EB',font:'segoe-ui'}};const file=path.join(dir,'app-settings.json');fs.writeFileSync(file,JSON.stringify(old));const s=createAppSettings({dir});assert.equal(s.snapshot().locale,'system');assert.equal(fs.readFileSync(file,'utf8'),JSON.stringify(old));const result=s.update({locale:'ko'});assert.deepEqual(result.appearance,old.appearance);assert.equal(result.closeAction,'tray');assert.equal(createAppSettings({dir}).snapshot().locale,'ko');assert.throws(()=>s.update({locale:'xx'}));assert.equal(normalizeAppSettings({locale:'xx'}).locale,'system');
});
test('language font fallback uses actual platform families and preserves explicitly selected primary',()=>{
 assert.match(appearanceToCss({font:'system'},{locale:'ja'}).fontFamily,/Yu Gothic UI/);assert.match(appearanceToCss({font:'system'},{locale:'ko'}).fontFamily,/Malgun Gothic/);const s=appearanceToCss({font:'microsoft-yahei'},{locale:'ja'}).fontFamily;assert.ok(s.startsWith('"Microsoft YaHei"'));assert.match(s,/Yu Gothic UI/);
});
test('desktop first-open uses Windows preferred locale instead of overridden Chromium language',()=>{
 const pre=fs.readFileSync(new URL('../electron/identity-preload.cjs',import.meta.url),'utf8'), main=fs.readFileSync(new URL('../electron/main.mjs',import.meta.url),'utf8'), ui=fs.readFileSync(new URL('../ui/index.html',import.meta.url),'utf8');
 const run=(args,mainFrame=true)=>{const exposed={};vm.runInNewContext(pre,{process:{isMainFrame:mainFrame,argv:args},require:()=>({contextBridge:{exposeInMainWorld:(name,value)=>exposed[name]=value},ipcRenderer:{invoke:()=>{throw Error('unexpected invoke')}}})});return exposed;};
 for(const locale of ['zh-Hans','en','ja','ko'])assert.equal(run(['--agentchat-system-locale='+locale]).agentChatSystemLocale,locale);
 assert.equal(run(['--agentchat-system-locale=fr']).agentChatSystemLocale,undefined);assert.equal(run(['--agentchat-system-locale=ja'],false).agentChatSystemLocale,undefined);
 const body=ui.match(/function browserLanguages\(\) \{[^\n]+\}/)[0];
 const read=(locale)=>vm.runInNewContext(body+';browserLanguages()', {window:{agentChatSystemLocale:locale},navigator:{languages:['ja-JP'],language:'ja-JP'}});
 assert.equal(m.resolveLocale('system',Array.from(read('zh-Hans'))),'zh-Hans');assert.equal(m.resolveLocale('system',Array.from(read(undefined))),'ja');
 assert.match(main,/additionalArguments:\s*\[.*--agentchat-system-locale=.*nativeSystemLocale\(\)/);assert.match(main,/app\.getPreferredSystemLanguages\(\)/);
});