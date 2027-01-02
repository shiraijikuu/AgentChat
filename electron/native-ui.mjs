import {translate} from '../ui/i18n.mjs';
// Reusable presentation data only; menu callbacks and confirmation indices belong to the original main process.
export function nativeUi(locale,actions={}) {
 const t=(key,params)=>translate(locale,key,params);
 return {
  menu:[{label:t('native.menu.file'),submenu:[{label:t('native.menu.browser'),click:actions.openBrowser},{label:t('native.menu.copy'),click:actions.copyAddress},{type:'separator'},{label:t('native.menu.quit'),click:actions.requestQuit}]},{label:t('native.menu.view'),submenu:[{role:'reload',label:t('native.menu.reload')},{role:'toggleDevTools',label:t('native.menu.devtools')},{type:'separator'},{role:'resetZoom',label:t('native.menu.actualSize')},{role:'zoomIn',label:t('native.menu.zoomIn')},{role:'zoomOut',label:t('native.menu.zoomOut')}]}],
  tray:[{label:t('native.tray.open'),click:actions.showWindow},{type:'separator'},{label:t('native.tray.quit'),click:actions.requestQuit}],
  close(canHide){const buttons=canHide?[t('native.close.tray'),t('native.tray.quit'),t('common.cancel')]:[t('native.tray.quit'),t('common.cancel')];return {type:'question',title:t('native.close.title'),message:t('native.close.message'),detail:t(canHide?'native.close.detailTray':'native.close.detailNoTray'),buttons,defaultId:0,cancelId:buttons.length-1,noLink:true};},
  recover(identity){return {type:'warning',title:t('native.recover.title'),message:t('native.recover.message',identity),detail:t('native.recover.detail'),buttons:[t('common.cancel'),t('native.recover.accept')],defaultId:0,cancelId:0,noLink:true};},
  startup(error,dir){return {title:t('native.start.title'),detail:t('native.start.detail',{error,dir})};}
 };
}
