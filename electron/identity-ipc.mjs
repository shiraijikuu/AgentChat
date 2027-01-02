// Narrow native identity interface. The window and frame checks are an
// authority boundary, not a substitute for authentication of arbitrary pages.
export const CHANNELS = Object.freeze({
  restore:'agentchat:identity:restore',
  bind:'agentchat:identity:bind',
  recover:'agentchat:identity:recover',
});
const deny=()=>({ok:false,code:'IDENTITY_NATIVE_UNAVAILABLE',error:'当前页面没有桌面身份维护权限。'});
export function installIdentityIpc({ipcMain,getWindow,getUrl,getAuthority,getEpoch=()=>0,confirmRecovery}) {
  function valid(event) {
    try {
      const win=getWindow(), url=getUrl(), contents=win?.webContents;
      return !!win && !win.isDestroyed() && !!contents && !contents.isDestroyed()
        && typeof url==='string' && event.sender===contents
        && event.senderFrame===contents.mainFrame
        && event.senderFrame.url===url && contents.getURL()===url;
    } catch {return false}
  }
  ipcMain.handle(CHANNELS.restore,(event,name)=>{
    if(!valid(event))return null;
    return getAuthority()?.restore(name)??null;
  });
  ipcMain.handle(CHANNELS.bind,(event,name,key)=>{
    if(!valid(event))return deny();
    return getAuthority()?.bind(name,key)??deny();
  });
  let recovering=false;
  ipcMain.handle(CHANNELS.recover,async(event,name,id)=>{
    if(!valid(event)||recovering)return deny();
    const authority=getAuthority(), before=authority?.describe(name), epoch=getEpoch(),win=getWindow();
    if(!before||before.id!==id||!before.locked)return {ok:false,code:'IDENTITY_CHANGED',error:'身份已改变，请重新确认。'};
    recovering=true;
    try {
      const approved=await confirmRecovery(win,before);
      if(!approved)return {ok:false,code:'IDENTITY_CANCELLED',error:'已取消接管。'};
      if(!valid(event)||getEpoch()!==epoch||getWindow()!==win||getAuthority()!==authority||authority.describe(name)?.id!==id)return deny();
      return authority.recover(name,id);
    }catch{return deny()}
    finally{recovering=false}
  });
}
