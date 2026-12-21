'use strict';
const { tr } = require('./localization.cjs');

function mobilePage(nonce) {
  const text = {
    title:tr('实验室看板'), request:tr('申请查看'), code:tr('手机配对码'), match:tr('请在管理端核对并批准'),
    retry:tr('配对失败，请核对配对码或重新开启。'), ended:tr('连接已关闭，请重新配对。'),
    station:tr('工位'), pending:tr('排队中'), cancel:tr('取消排队'), confirm:tr('确定取消此工位唯一的待执行任务？'),
    pause:tr('暂停下发'),paused:tr('下发已暂停'),confirmPause:tr('暂停待发任务？仅管理端可以继续下发。'),
    attention:tr('需关注'),wake:tr('收到异常时振动提醒'),
    stale:tr('任务状态已变化，请在管理端核对。'), empty:tr('暂无已配对工位'), offline:tr('离线'),
    failed:tr('失败'), running:tr('运行中'), idle:tr('空闲'), reserved:tr('已预约'),
    waiting:tr('等待上电'), 'pending-approval':tr('待批准'), unknown:tr('未知')
  };
  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<style nonce="'+nonce+'">'+
    '*{box-sizing:border-box}body{background:#111615;color:#e7f4f0;font:16px system-ui;margin:5vh auto;padding:0 20px;max-width:620px}'+
    'h1{font-size:24px}button,input,section{font:inherit;border:1px solid #ffffff21;color:inherit;padding:14px;border-radius:16px;background:#1c2423}'+
    'input{width:100%;letter-spacing:.1em}button{color:#041814;font-weight:600;background:#35ddad;margin-top:10px;width:100%}'+
    'section{margin:12px 0}section b{float:right;color:#4adece}section.problem b{color:#ff9c88}'+
    'small{display:block;color:#b5c5c0;margin-top:8px}p{line-height:1.6}'+
    'progress{--accent:#43dbb0;--fill:linear-gradient(90deg,#00a77d,var(--accent));display:block;width:100%;height:5px;margin-top:8px;'+
    'appearance:none;border:0;border-radius:999px;overflow:hidden;color:inherit;background:#e7f4f021;background:color-mix(in srgb,currentColor 13%,transparent)}'+
    '@media(prefers-color-scheme:light){progress{--accent:#00775d}}'+
    'progress::-webkit-progress-bar{background:transparent}progress::-webkit-progress-value{border-radius:999px;background:var(--fill)}'+
    'progress::-moz-progress-bar{border-radius:999px;background:var(--fill)}'+
    '</style></head><body><h1></h1><form><input type="text" pattern="[0-9]{12}" required inputmode="numeric" autocomplete="off" maxlength="12"><button></button></form>'+
    '<p role="status"></p><aside aria-live="polite"></aside><main></main><script nonce="'+nonce+'">const t='+JSON.stringify(text).replaceAll('<','\\u003c')+';'+
    '('+phone.toString()+')(t,window,document);</script></body></html>';
}

// Sent only to the optional phone page. No cookies, storage or identifiers.
function phone(t,win,doc) {
  const node = (tag,text)=>{const item=doc.createElement(tag);item.textContent=text;return item;};
  const form=doc.querySelector('form'), input=doc.querySelector('input'), send=doc.querySelector('button');
  const note=doc.querySelector('p'), list=doc.querySelector('main');
  const warning=doc.querySelector('aside');
  const wake=node('button',t.wake);
  wake.hidden=true;wake.setAttribute('aria-pressed','false');
  let vibrating=false,alerts='';
  wake.onclick=()=>{vibrating=!vibrating;wake.setAttribute('aria-pressed',String(vibrating));
    wake.textContent=(vibrating?'✓ ':'')+t.wake;if(vibrating)win.navigator.vibrate(80);};
  warning.after(wake);
  doc.title=doc.querySelector('h1').textContent=t.title;
  input.placeholder=t.code;send.textContent=t.request;
  let token='',previous='',failed=0,stale=false;
  async function request(path,headers={}) {
    const response=await win.fetch(path,{method:'POST',headers:{'X-Lab-Session':token,...headers},credentials:'omit',redirect:'error',cache:'no-store'});
    if(!response.ok)throw Error();
    return response.json();
  }
  async function poll() {
    try {
      const data=await request('/status');
      failed=0;
      if(data.rows) {
        wake.hidden=typeof win.navigator.vibrate!=='function';
        const problems=data.rows.filter(row=>['offline','waiting','unknown','failed','pending-approval'].includes(row.state));
        const changed=problems.map(row=>row.index+':'+row.state).join(',');
        if(changed!==alerts){
          alerts=changed;
          warning.textContent=alerts?t.attention+' · '+problems.map(row=>t.station+' '+row.index+' '+t[row.state]).join(' / '):'';
          doc.title=(alerts?'! ':'')+t.title;
          if(alerts&&vibrating)win.navigator.vibrate([100,90,100]);
        }
        const next=JSON.stringify(data.rows);
        note.textContent=stale?t.stale:data.rows.length?new Date().toLocaleTimeString():t.empty;
        stale=false;
        if(previous!==next){
          previous=next;
          list.replaceChildren(...data.rows.map(row=>{
            const section=node('section',''), label=t.station+' '+row.index;
            section.append(node('b',t[row.state]),node('strong',label));
            if(problems.includes(row))section.className='problem';
            if(row.total){
              const progress=node('progress','');
              progress.max=row.total;progress.value=row.completed;
              section.append(node('small',row.completed+' / '+row.total),progress);
            }
            if(row.waiting)section.append(node('small',t.pending+' · '+row.waiting));
            if(row.paused)section.append(node('small',t.paused));
            function action(labelText,question,path){
              const button=node('button',labelText);
              button.onclick=async()=>{
                if(!win.confirm(label+' · '+question))return;
                button.disabled=true;
                try{await request(path,{'X-Lab-Order':row.handle});}
                catch{stale=true;previous='';}
              };
              section.append(button);
            }
            if(row.handle&&row.allowPause)action(t.pause,t.confirmPause,'/pause');
            if(row.handle&&row.allowCancel)action(t.cancel,t.confirm,'/cancel');
            return section;
          }));
        }
      }
    } catch {
      list.replaceChildren();previous='';alerts='';warning.textContent='';wake.hidden=true;note.textContent=t.offline;
      if(++failed>=3){token='';note.textContent=t.ended;return;}
    }
    win.setTimeout(poll,2000);
  }
  form.onsubmit=async event=>{
    event.preventDefault();send.disabled=true;
    try{
      const pair=await request('/join',{'X-Lab-Code':input.value});
      input.value='';form.hidden=true;token=pair.token;
      note.textContent=t.match+' · '+pair.match;
      await poll();
    }catch{note.textContent=t.retry;send.disabled=false;}
  };
  win.addEventListener('pagehide',()=>{token='';list.replaceChildren();warning.textContent='';wake.hidden=true;note.textContent=t.ended;});
}

module.exports={mobilePage};
