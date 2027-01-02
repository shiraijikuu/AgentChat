import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setLocalePreference, getLocale, bindComputed } from '../ui/i18n.mjs';

const ui=fs.readFileSync(new URL('../ui/index.html',import.meta.url),'utf8');
const start=ui.indexOf('function buildGuidePreflight('),end=ui.indexOf('// 用 DOM 填充频道选项',start);
const mod=await import('../ui/guide-i18n.mjs');
let copyHandler, clipboard;
const button={setAttribute(){},addEventListener(event,handler){assert.equal(event,'click');copyHandler=handler;}};
const elements={howHttpCmd: {setAttribute(){}},howCmd:{setAttribute(){}}};
const v={...mod,getLocale,bindComputed,$:id=>id==='btnCopyCmd'?button:elements[id],bindText(){},setTimeout(){},setHowTab(){},howTab:'http',navigator:{clipboard:{writeText:async value=>{clipboard=value;}}},alert(){assert.fail('unexpected copy error');}};
vm.createContext(v);vm.runInContext(ui.slice(start,end),v);
const renderStart=ui.indexOf('function renderHowGuides('),renderEnd=ui.indexOf('async function openHow(',renderStart);
vm.runInContext(ui.slice(renderStart,renderEnd),v);
globalThis.document={documentElement:{},querySelectorAll:()=>Object.values(elements)};
const copyStart=ui.indexOf("$('btnCopyCmd').addEventListener"),copyEnd=ui.indexOf('\n});',copyStart)+4;
vm.runInContext(ui.slice(copyStart,copyEnd),v);
test('both guide tabs update immediately on UI language switching, including status reporting and copy source',async()=>{
  for(const [pref,languages,locale] of [['system',['fr-FR'],'en'],['zh-Hans',[],'zh-Hans'],['ja',[],'ja'],['ko',[],'ko'],['en',[],'en']]){
    setLocalePreference(pref,languages);
    v.renderHowGuides('http://127.0.0.1:7788','Project_07');
    const guides=[elements.howHttpCmd.textContent,elements.howCmd.textContent];
    for(const [i,tab] of ['http','cli'].entries()){v.howTab=tab;await copyHandler();assert.equal(clipboard,guides[i]);}
    for(const guide of guides){
      assert.match(guide,/\/api\/task-status/);assert.ok(guide.includes('docs/TASK-STATUS'+(locale==='zh-Hans'?'':'.'+locale)+'.md'));
      for(const token of ['received','working','blocked','done','released','taskId','work','revision','opId','X-Agent-Key','AGENTCHAT_NAME','AGENTCHAT_INSTANCE_ID','/api/health','Project_07'])assert.ok(guide.includes(token),token);
      if(locale==='en')assert.doesNotMatch(guide,/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/u);
      if(locale==='ko')assert.doesNotMatch(guide,/[\u3400-\u9fff\u3040-\u30ff]/u);
      if(locale==='ja')assert.match(guide,/[\u3040-\u30ff]/u);
      assert.match(guide,/# .+\/api\/task-status/);
      const guideLines=guide.split('\n');
      const cardAt=guideLines.findIndex(line=>line.includes('docs/generative-cards.md'));
      assert.ok(cardAt>0);
      const cardLines=guideLines.slice(cardAt-1,cardAt+2);
      assert.equal(cardLines.length,3,'exactly three concise card-guidance comments');
      assert.ok(cardLines.every(line=>line.startsWith('# ')),'card guidance must be comments, not executed commands');
      for(const token of ['docs/generative-cards.md','resources/docs/generative-cards.md','agentchat-card','version','"1.0"','components','/api/post','--body-file','progress','table','checklist','file'])assert.ok(cardLines.join('\n').includes(token),token);
      const cardPreference={'zh-Hans':/优先.*卡片.*普通气泡/,'en':/Prefer.*cards.*ordinary chat bubbles/,'ja':/カードを優先.*通常のチャットバブル/,'ko':/카드를 우선.*일반 채팅 말풍선/}[locale];
      assert.match(cardLines[0],cardPreference);

    }
    // Existing executable command lines are unchanged; compare after masking only localized comments/errors.
    const normalize=s=>s.split('\n').filter(x=>x.trim()&&!x.trim().startsWith('#')).map(x=>x.replace(/(?<=# ).*$/,'<comment>').replace(/(?<=throw ')[^']+(?=')/,'<error>').replace(/(?<=Write-Host ')[^']+(?=')/,'<message>')).join('\n');
    if(locale==='zh-Hans')continue;
    assert.equal(normalize(guides[0]),normalize(v.buildHowHttpGuide('http://127.0.0.1:7788','Project_07')));
    assert.equal(normalize(guides[1]),normalize(v.buildHowCommand('http://127.0.0.1:7788','Project_07')));
  }
  setLocalePreference('ja');assert.match(elements.howHttpCmd.textContent,/[\u3040-\u30ff]/u);
  assert.match(elements.howCmd.textContent,/[\u3040-\u30ff]/u);
  v.howTab='http';await copyHandler();assert.equal(clipboard,elements.howHttpCmd.textContent);
});

test('all rendered PowerShell guide variants parse without executing any operation',{skip:process.platform!=='win32'},()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'ac-guide-parse-'));
  try{
    for(const locale of ['zh-Hans','en','ja','ko']){
      setLocalePreference(locale);v.renderHowGuides('http://127.0.0.1:7788','Project_07');
      for(const [i,guide] of [elements.howHttpCmd.textContent,elements.howCmd.textContent].entries()){
        fs.writeFileSync(path.join(temp,locale+'-'+i+'.ps1'),'﻿'+guide,'utf8');
      }
    }
    const cmd="Get-ChildItem -LiteralPath $env:AC_TEST_GUIDE_DIR -Filter *.ps1 | ForEach-Object {$tokens=$null;$errs=$null;[void][System.Management.Automation.Language.Parser]::ParseFile($_.FullName,[ref]$tokens,[ref]$errs);if($errs.Count){$errs | Write-Output;exit 1}}";
    const result=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',cmd],{env:{...process.env,AC_TEST_GUIDE_DIR:temp},encoding:'utf8'});
    assert.equal(result.status,0,result.error?.message||result.stdout+' '+result.stderr);
  }finally{fs.rmSync(temp,{recursive:true,force:true});}
});
