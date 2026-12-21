'use strict';
const { randomUUID } = require('node:crypto');
const { redactWorkspaceText } = require('./ai-workspace-redaction.cjs');
const deny = () => { throw Error('LAB_DENIED'); };

function createRoom(now=Date.now) {
  let live;
  function handoff(owner) {
    live.control=owner?{owner,until:Math.min(now()+60000,live.expiresAt)}:null;
    live.tap=null;
  }
  function sweep() {
    if (live && (now()>=live.expiresAt || now()-live.lastSeen>25000)) live=null;
    if (live?.frame && now()-live.frame.at>10000) live.frame=null;
    if (live?.tap && now()-live.tap.at>12000) live.tap=null;
    if (live?.control && now()>=live.control.until) handoff(null);
    if (live?.mark && now()-live.mark.at>12000) live.mark=null;
  }
  function view(pair) {
    sweep();
    if (!live) return null;
    const host = pair?.id === live.host;
    const guest = pair && !host;
    if (guest && (!live.approved || !live.guests.has(pair.id))) return null;
    if (host) live.lastSeen=now();
    const {id,approved,name,share,control,notes,expiresAt,frame,tap,mark} = live;
    const actor=pair?live.guests.get(pair.id)?.id:'manager';
    const delegate=control && [...live.guests.values()].find(entry=>entry.id===control.owner);
    const controlling=!!control&&actor===control.owner;
    return { id,approved,name,role:host?'host':guest?'guest':'manager',share,controls:!!control,controlling,
      ...(control&&{controller:delegate?delegate.name+' · '+delegate.id.slice(0,6):'manager',seconds:Math.ceil((control.until-now())/1000)}),
      ...(host&&{participants:[...live.guests.values()],delegate:control?.owner}),
      guestCount:live.guests.size,expiresAt,notes,mark,
      ...(frame && !host && {frame}),
      ...(tap && (host||controlling) && {tap}) };
  }
  function act(pair, request, trusted=[]) {
    sweep();
    const {kind,id} = request || {};
    if (kind==='invite' && pair && !live) {
      const guests = new Map(request.guests === true ? trusted.filter(item=>item.id!==pair.id)
        .map(item=>[item.id,{id:randomUUID(),name:item.stationName}]) : []);
      live={ id:randomUUID(),host:pair.id,name:pair.stationName,approved:false,share:false,control:null,
        guests,notes:[],expiresAt:now()+120000,lastSeen:now() };
      return view(pair);
    }
    if (!live || live.id!==id) deny();
    const guest=pair&&pair.id!==live.host;
    if (guest && (!live.guests.has(pair.id)||kind!=='tap'))deny();
    if (kind==='stop') { live=null; return null; }
    if (kind==='accept' && !pair && !live.approved) {
      live.approved=true;
      live.expiresAt=now()+600000;
      return view(pair);
    }
    if (!live.approved) deny();
    if (kind==='check' && pair && live.control && live.tap && request.tapId===live.tap.id) return view(pair);
    if (kind==='note' && typeof request.text==='string' && request.text.trim() && request.text.length<=600) {
      const type = ['evidence','step','note'].includes(request.type)?request.type:'note';
      live.notes=[...live.notes.slice(-31),{ id:randomUUID(),at:now(),from:pair?'host':'manager',
        type,text:redactWorkspaceText(request.text.trim()).slice(0,600) }];
    } else if (kind==='share' && pair) {
      live.share=request.enabled===true;
      handoff(live.share&&request.controls===true?'manager':null);
      live.frame=null;live.mark=null;
    } else if (kind==='delegate' && pair && live.share) {
      if(request.owner!==null && request.owner!=='manager' && ![...live.guests.values()].some(item=>item.id===request.owner))deny();
      handoff(request.owner);
    } else if (kind==='frame' && pair && live.share) {
      if (typeof request.image!=='string'||request.image.length>220000||!/^\/9j\/[a-zA-Z0-9+/]+=*$/.test(request.image)) deny();
      const warnings = Array.isArray(request.warnings)?request.warnings.slice(-8).filter(row=>
        typeof row==='string' && /^\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} [WEF](?: (?:ANR|CRASH|OOM|GC|IPC|GPU|IO|FRAME))?$/.test(row)):[];
      live.frame={id:randomUUID(),image:request.image,at:now(),warnings};
    } else if (kind==='mark' && live.frame && request.frameId===live.frame.id &&
      [request.x,request.y].every(n=>Number.isFinite(n)&&n>=0&&n<1)) {
      live.mark={x:request.x,y:request.y,at:now()};
    } else if (kind==='tap' && live.control && live.control.owner===(pair?live.guests.get(pair.id)?.id:'manager') && live.frame && !live.tap &&
      request.frameId===live.frame.id && [request.x,request.y].every(n=>Number.isFinite(n)&&n>=0&&n<1)) {
      if(request.end && (!Array.isArray(request.end)||request.end.length!==2||!request.end.every(n=>Number.isFinite(n)&&n>=0&&n<1)))deny();
      live.tap={id:randomUUID(),at:now(),x:request.x,y:request.y,...(request.end&&{end:[...request.end]})};
    } else if (kind==='answer' && pair && live.tap && request.tapId===live.tap.id) {
      live.notes=[...live.notes.slice(-31),{ id:randomUUID(),at:now(),from:'host',type:'tap',...(live.tap.end&&{end:live.tap.end}),
        success:request.success===true,x:live.tap.x,y:live.tap.y }];
      live.tap=null;
    } else deny();
    return view(pair);
  }
  function revoke(pair) {
    if (!pair || live?.host===pair.id) live=null;
    else if(live) {
      if(live.control && live.guests.get(pair.id)?.id===live.control.owner)handoff(null);
      live.guests.delete(pair.id);
    }
  }
  return { view,act,revoke };
}
module.exports={createRoom};
