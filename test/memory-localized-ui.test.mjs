import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
const html=fs.readFileSync(new URL('../ui/index.html',import.meta.url),'utf8');
function range(start,end){return html.slice(html.indexOf('async function '+start),html.indexOf(end,html.indexOf('async function '+start)))}
const code=range('saveMemoryConfig','async function initMemory')+range('initMemory','async function saveGuide')+range('generateMemoryPrompt','function renderMemoryPreview')
for(const locale of ['zh-Hans','en','ja','ko']){
  test('memory UI passes effective '+locale+' without modifying paths',async()=>{
    const calls=[];const fields={
      memAgentsDir:{value:'F:/工作/AGENTS'},memCodeRoot:{value:'D:/workspace/日本語'},memProjectSelect:{value:'orbit'},
      memMergeRootEntry:{checked:false},memoryInitResult:{hidden:true},memPrompt:{value:''},memPromptPreview:{classList:{contains:()=>false}},meName:{value:'my-agent'}
    };
    const context={getLocale:()=>locale,$:id=>fields[id],setMemoryKey:()=>{},setMemoryHint:()=>{},bindText:()=>{},bindComputed:()=>{},bindDisplayError:()=>{},toast:()=>{},loadMemoryStatus:async()=>{},t:()=>'',URLSearchParams,
      fetch:async(url,opts)=>{calls.push({url,body:opts?.body?JSON.parse(opts.body):null});return {ok:true,json:async()=>({root:{},prompt:'original',initialization:{created:[]}})}}};
    vm.createContext(context);
    vm.runInContext(code,context);
    await context.saveMemoryConfig();await context.initMemory();await context.generateMemoryPrompt();await context.generateMemoryPrompt({regenerate:true});
    assert.equal(calls.length,4);
    assert.deepEqual(calls[0].body,{agentsDir:'F:/工作/AGENTS',codeRoot:'D:/workspace/日本語',locale});
    assert.deepEqual(calls[1].body,{memoryDir:'F:/工作/AGENTS',codeRoot:'D:/workspace/日本語',mergeRootEntry:false,projectId:'orbit',locale});
    for(const call of calls.slice(2)){const q=new URL(call.url,'http://localhost').searchParams;assert.equal(q.get('locale'),locale);assert.equal(q.get('memoryDir'),'F:/工作/AGENTS');assert.equal(q.get('codeRoot'),'D:/workspace/日本語')}
    assert.equal(new URL(calls[3].url,'http://localhost').searchParams.get('regenerate'),'1');
  })
}
