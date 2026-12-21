// The evaluator understands only bounded, literal predicates and named
// report sections. No command, URL, expression, regex or JS is evaluated.
export function createRuleScan(action) {
  if(!['diagnose','report'].includes(action.kind))throw Error('capability');
  const rules=action.rules.map(rule=>{
    const convert=items=>rule.caseSensitive?items:items.map(item=>item.toLowerCase());
    return {...rule,any:convert(rule.any),all:convert(rule.all),exclude:convert(rule.exclude),count:0,examples:[]};
  });
  let total=0,matched=0;
  function line(input){
    total++;
    let lower,seen=false;
    for(const rule of rules){
      const value=rule.caseSensitive?input:(lower??=input.toLowerCase());
      if(rule.any.length&&!rule.any.some(word=>value.includes(word)))continue;
      if(rule.all.length&&!rule.all.every(word=>value.includes(word)))continue;
      if(rule.exclude.some(word=>value.includes(word)))continue;
      rule.count++;
      if(rule.examples.length<4)rule.examples.push({line:total,excerpt:input.slice(0,260),shortened:input.length>260});
      seen=true;
    }
    if(seen)matched++;
  }
  const result=()=>({total,matched,findings:rules.map(({label,severity,count,examples,suggestion,minimum})=>
    ({label,severity,count,examples,suggestion,minimum,triggered:count>=minimum}))});
  return {line,result};
}

export async function runRules(action,input,progress=()=>{}){
  const scanner=createRuleScan(action);
  const block=128*1024;
  const file=typeof input!=='string';
  const size=file?input.size:input.length;
  const decode=new TextDecoder('utf-8',{fatal:true});
  let carry='',notified=-1,lastTick=0;
  if(!size)throw Error('empty');
  for(let offset=0;offset<size;offset+=block){
    const end=Math.min(size,offset+block);
    const chunk=file?decode.decode(await input.slice(offset,end).arrayBuffer(),{stream:end<size}):input.slice(offset,end);
    const text=carry+chunk;
    let start=0;
    for(let i=0;i<text.length;i++){
      if(text.charCodeAt(i)!==10)continue;
      if(i-start>1048576)throw Error('lineLimit');
      scanner.line(text.slice(start,i>start&&text[i-1]==='\r'?i-1:i));
      start=i+1;
    }
    carry=text.slice(start);
    if(carry.length>1048576)throw Error('lineLimit');
    const percent=Math.floor(end*100/size);
    if(percent!==notified||Date.now()-lastTick>=1500){progress(percent);notified=percent;lastTick=Date.now();}
  }
  if(carry)scanner.line(carry);
  return scanner.result();
}

export function extensionReport(action,result,labels){
  if(action.kind!=='report')throw Error('capability');
  const output=[action.title,action.description,labels.total(result.total,result.matched)];
  for(const section of action.sections){
    output.push('',labels[section]);
    for(const row of result.findings){
      if(section==='counts')output.push(row.label+': '+row.count+' / '+row.minimum);
      if(section==='observations'&&row.triggered){
        for(const example of row.examples)output.push(row.label+' · '+example.line+': '+example.excerpt+(example.shortened?'…':''));
      }
      if(section==='recommendations'&&row.triggered&&row.suggestion)output.push(row.label+': '+row.suggestion);
    }
  }
  return output.join('\n');
}
