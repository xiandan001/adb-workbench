import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'rolldown/utils';

const source=readFileSync(new URL('../src/components/LabQuickPanel.jsx',import.meta.url),'utf8')
  .replace(/^import .+;\r?\n/gm,'').replace('export default function','function');
const {code}=transformSync('LabQuickPanel.jsx',source,{jsx:{runtime:'classic',pragma:'jsx',pragmaFrag:'Fragment'}});
const title='允许此管理端自动运行本工位通过预检的普通测试';
const stations=[{id:'s1',name:'A'},{id:'s2',name:'B'}];
const hubs=['one','two'].map((fingerprint,i)=>({name:fingerprint,address:'192.0.2.'+(i+1),port:48371,fingerprint}));

async function ui(which,status={}){
  let i=0,effect;
  const hooks=[],calls=[],dialogs=[];
  const context={
    tr:(s,p)=>s.replace(/\{(\d+)\}/g,(_,n)=>p[n]),useLocale:()=> 'zh-CN',isDarkTheme:()=>true,
    window:{electronAPI:{testStationsList:async()=>({ok:true,items:stations}),labControl:async()=>({found:hubs})}},
    useEffect:fn=>{effect=fn;},useRef:value=>hooks[i++]??={current:value},
    useState:value=>{
      const j=i++;
      if(!(j in hooks))hooks[j]=value;
      return [hooks[j],v=>{hooks[j]=typeof v==='function'?v(hooks[j]):v;}];
    },
    confirmAppMessage:async options=>{dialogs.push(options);return context.yes;},
    jsx:(type,props,...children)=>({type,props:props||{},children}),
    SelectMenu:'menu',Fragment:'fragment',Search:'search',Loader2:'load',Wifi:'wifi',RefreshCw:'reload',
  };
  const render=runInNewContext(code+'\n'+which,context);
  const props={theme:{textMuted:'',button:{primary:''}},options:{name:'B',port:48371},status,
    call:async(op,payload)=>{calls.push([op,structuredClone(payload)]);return true;}};
  const nodes=()=>{
    i=0;
    const walk=node=>Array.isArray(node)?node.flatMap(walk):!node||typeof node!=='object'?[]:[node,...walk(node.children)];
    return walk(render(props));
  };
  nodes();
  const cleanup=effect?.();
  await new Promise(resolve=>setImmediate(resolve));
  const find=(type,label)=>nodes().find(n=>n.type===type&&(!label||n.children.includes(label)||n.props['aria-label']===label||n.props.ariaLabel===label))?.props;
  return {props,context,calls,dialogs,nodes,find,cleanup,text:()=>nodes().flatMap(n=>n.children.filter(s=>typeof s==='string')).join('')};
}

test('join requires explicit opt-in on this manager and station; switching either clears consent',async()=>{
  const page=await ui('Join');
  const change=(name,value)=>page.find('menu',name).onChange(value);
  const checkbox=()=>page.find('input',title);
  assert.match(page.text(),/高风险/);
  assert.equal(checkbox().checked,false);
  change('管理端','one');
  change('测试工位','s1');
  const send=()=>{
    page.find('input','配对码').onChange({target:{value:'ABCD-EFGH-JKLM'}});
    page.find('form').onSubmit({preventDefault(){}});
  };
  send();
  assert.equal(page.calls[0][1].autoRun,false);
  const allow=()=>checkbox().onChange({target:{checked:true}});
  allow();
  change('测试工位','s2');
  assert.equal(checkbox().checked,false);
  allow();
  change('管理端','two');
  assert.equal(checkbox().checked,false);
  allow();send();
  assert.equal(page.dialogs.length,0);
  assert.deepEqual(page.calls[1],['join',{stationId:'s2',code:'ABCDEFGHJKLM',address:'192.0.2.2',fingerprint:'two',name:'B',port:48371,autoRun:true}]);
});

test('only the station can enable or update authorization with confirmation, and revoke without re-pairing',async()=>{
  const status={mode:'station',name:'Manager A',stationName:'Bench B',online:true,approved:true,awaiting:0,authorizedCount:0};
  const page=await ui('LabQuickPanel',status);
  const click=label=>page.find('button',label).onClick();
  await click('启用自动运行');
  assert.deepEqual(page.calls,[]);
  assert.match(page.dialogs[0].detail,/Manager A/);
  assert.match(page.dialogs[0].detail,/Bench B/);
  page.context.yes=true;
  await click('启用自动运行');
  Object.assign(status,{autoRun:true,authorizedCount:3,catalogChanged:true});
  assert.match(page.text(),/自动运行已开启/);
  assert.match(page.text(),/3/);
  await click('更新授权');
  await click('关闭自动运行');
  assert.deepEqual(page.calls,[true,true,false].map(enabled=>['setAutoRun',{enabled}]));
  assert.equal(page.dialogs.length,3);
  status.autoRun=false;
  status.online=false;
  assert.ok(page.find('button','启用自动运行')?.disabled);
  status.mode='manager';
  assert.equal(page.find('button','启用自动运行'),undefined);
});

test('an offline station may revoke but cannot extend access; stale or double confirmations do not enable it',async()=>{
  const status={mode:'station',name:'A',stationName:'B',approved:true,autoRun:true,catalogChanged:true,online:false};
  const page=await ui('LabQuickPanel',status);
  const button=label=>page.find('button',label);
  assert.equal(button('更新授权').disabled,true);
  assert.equal(button('关闭自动运行').disabled,false);
  await button('关闭自动运行').onClick();
  assert.deepEqual(page.calls,[['setAutoRun',{enabled:false}]]);
  status.online=true;
  status.autoRun=false;
  let accept,count=0;
  page.context.confirmAppMessage=()=>new Promise(resolve=>{count++;accept=resolve;});
  const clicking=button('启用自动运行').onClick();
  const duplicate=button('启用自动运行').onClick();
  assert.equal(count,1);
  page.cleanup();
  accept(true);
  await Promise.all([clicking,duplicate]);
  assert.equal(page.calls.length,1);
});

test('pairing approval states whether this station opted in',async()=>{
  const pending={name:'C',stationName:'bench',id:'P',autoRun:true};
  const page=await ui('Invite',{pending});
  assert.match(page.text(),/自动运行/);
  pending.autoRun=false;
  assert.match(page.text(),/人工确认/);
});
