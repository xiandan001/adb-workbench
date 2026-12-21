export function openPanelWindow({project,title,dark}){
  const key='desk.screen:'+project;
  let bounds=null;
  try{bounds=JSON.parse(localStorage.getItem(key));}catch{/* Start on the active screen. */}
  const values=['x','y','width','height'];
  const position=values.every(k=>Number.isSafeInteger(bounds?.[k]))?
    'width='+bounds.width+',height='+bounds.height+',left='+bounds.x+',top='+bounds.y:'width=990,height=740';
  const win=window.open('about:blank','workbench-panel',position);
  if(!win)return null;
  const doc=win.document;
  doc.title=title;
  const main=doc.createElement('main');
  main.className='desk-detached';
  doc.body.replaceChildren(main);
  const sync=()=>{
    for(const {name,value} of document.documentElement.attributes)doc.documentElement.setAttribute(name,value);
    doc.body.className=document.body.className;
    const styles=[...document.head.querySelectorAll('link[rel="stylesheet"],style')].map(source=>{
      const node=source.cloneNode(true);
      if(source.href)node.href=source.href;
      return node;
    });
    doc.head.replaceChildren(...styles);
    doc.body.style.cssText='margin:0;overflow:auto;color:'+(dark?'#e8eaed;background:#202124':'#19263b;background:#f8fafc');
  };
  sync();
  const observer=new MutationObserver(sync);
  observer.observe(document.head,{childList:true});
  observer.observe(document.documentElement,{attributes:true});
  let last='';
  function save(){
    if(win.closed||win.outerWidth<240||win.screenX<-30000)return;
    const data=JSON.stringify({x:win.screenX,y:win.screenY,width:win.outerWidth,height:win.outerHeight});
    if(last!==data)try{localStorage.setItem(key,data);last=data;}catch{/* Session only. */}
  }
  const timer=setInterval(save,1200);
  win.addEventListener('pagehide',()=>{save();clearInterval(timer);observer.disconnect();},{once:true});
  return win;
}
