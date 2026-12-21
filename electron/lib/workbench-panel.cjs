'use strict';
const path=require('node:path');
function register(ipc,ctx,BrowserWindow){
  let panel=null;
  ipc.handle('desktop:panel',async(event,data)=>{
    const main=ctx.getMainWindow();
    if(!main||main.isDestroyed()||event.sender!==main.webContents||event.senderFrame!==event.sender.mainFrame)return false;
    if(!data){panel?.close();return true;}
    if(!Array.isArray(data.rows)||data.rows.length>50||typeof data.title!=='string')return false;
    if(!panel){
      const win=new BrowserWindow({width:400,height:600,minWidth:300,minHeight:250,show:false,autoHideMenuBar:true,
        title:data.title.slice(0,60),backgroundColor:data.dark?'#222426':'#ffffff',
        webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,preload:path.join(__dirname,'workbench-panel-preload.cjs')}});
      panel=win;
      win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      win.webContents.on('will-navigate',e=>e.preventDefault());
      const release=()=>{if(!win.isDestroyed())win.destroy();};
      main.once('closed',release);
      main.webContents.once('did-start-loading',release);
      win.once('closed',()=>{
        panel=null;main.removeListener('closed',release);
        if(!main.isDestroyed()){
          main.webContents.removeListener('did-start-loading',release);
          main.webContents.send('desktop:returned');
        }
      });
      const doc=`<!doctype html><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src none;style-src \'unsafe-inline\'"><style>body{font:14px/1.65 system-ui;margin:18px;overflow-wrap:anywhere}p{padding-bottom:10px;border-bottom:1px solid #90909044}small{display:block;opacity:.7}</style><body></body>`;
      try{await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(doc));}catch{release();return false;}
      if(win.isDestroyed())return false;
      win.show();
    }
    panel.setTitle(data.title.slice(0,60));
    panel.webContents.send('panel:update',{title:data.title,dark:!!data.dark,rows:data.rows});
    return true;
  });
}
module.exports={register};
