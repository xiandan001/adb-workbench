'use strict';
function fit(bounds,screen){
  const display=screen.getDisplayMatching(bounds);
  const area=display.workArea;
  const width=Math.min(area.width,Math.max(320,bounds.width));
  const height=Math.min(area.height,Math.max(240,bounds.height));
  return {x:Math.max(area.x,Math.min(bounds.x,area.x+area.width-width)),
    y:Math.max(area.y,Math.min(bounds.y,area.y+area.height-height)),width,height};
}
function limitPanel(main,screen){
  let current;
  main.webContents.setWindowOpenHandler(({url,frameName})=>{
    if(url!=='about:blank'||frameName!=='workbench-panel'||current&&!current.isDestroyed())return {action:'deny'};
    return {action:'allow',overrideBrowserWindowOptions:{autoHideMenuBar:true,minWidth:320,minHeight:240,
      webPreferences:{nodeIntegration:false,sandbox:true,contextIsolation:true,webSecurity:true}}};
  });
  main.webContents.on('did-create-window',win=>{
    current=win;
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',event=>event.preventDefault());
    const move=()=>{if(!win.isDestroyed())win.setBounds(fit(win.getBounds(),screen));};
    move();screen.on('display-removed',move);
    win.once('closed',()=>{screen.removeListener('display-removed',move);current=null;});
  });
}
module.exports={fit,limitPanel};
