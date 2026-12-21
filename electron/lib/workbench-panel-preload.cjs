'use strict';
require('electron').ipcRenderer.on('panel:update',(_,data)=>{
  const el=(tag,value)=>{const node=document.createElement(tag);node.textContent=value;return node;};
  document.body.style.background=data.dark?'#222426':'#fff';
  document.body.style.color=data.dark?'#e6ebef':'#19263b';
  document.body.replaceChildren(el('h3',data.title),...data.rows.map(([name,detail])=>{
    const item=el('p',name);item.append(el('small',detail));return item;
  }));
});
