// Sandboxed preload, no general IPC channel or owner credential exposed.
const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame) {
  const prefix='--agentchat-system-locale=';
  const locale=Array.isArray(process.argv)?process.argv.find(value=>typeof value==='string'&&value.startsWith(prefix))?.slice(prefix.length):undefined;
  if (['zh-Hans','en','ja','ko'].includes(locale)) contextBridge.exposeInMainWorld('agentChatSystemLocale',locale);
  contextBridge.exposeInMainWorld('agentChatIdentity', {
    restore: name => ipcRenderer.invoke('agentchat:identity:restore',name),
    bind: (name,key) => ipcRenderer.invoke('agentchat:identity:bind',name,key),
    recover: (name,id) => ipcRenderer.invoke('agentchat:identity:recover',name,id)
  });
}
