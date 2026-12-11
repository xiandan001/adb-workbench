const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('rolldown/utils');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const root = path.resolve(process.argv[2] || '.');
const file = name => path.join(root,'src/components',name+'.jsx');
const card = readFileSync(file('TaskCenter'),'utf8').match(/function TaskCard\([\s\S]+?(?=\nfunction StatusPill\()/)[0];
const timing = existsSync(file('TaskStressProgress')) ? readFileSync(file('TaskStressProgress'),'utf8')
  .replace(/^import .+;\r?\n/gm,'').replace(/export (?:default )?/g,'') : '';
const worker = readFileSync(path.join(root,'electron/lib/task-center-worker.cjs'),'utf8');
const view = vm.runInNewContext('('+worker.match(/function publicTask\(task\) \{[\s\S]*?\n\}/)[0]+')',{deviceComparisonIdentity:()=>null});
const start=Date.parse('2026-01-01T00:00:00Z');
const row = view({id:'task-12-a',status:'running',scriptName:'fixture',startedAt:new Date(start).toISOString(),
  script:{mode:'stress',loop:{count:0,durationMs:60000}},totalSteps:0,completedSteps:8,failedSteps:2,
  deviceRuns:[{deviceId:'QA', status:'running',startedAt:new Date(start).toISOString(),completedRounds:8,failedRounds:2}]});
const Demo = vm.runInNewContext(transformSync('card.jsx',timing+'\n'+card,{jsx:{runtime:'classic',pragma:'React.createElement'}}).code+'\nTaskCard',{
  React, isDarkTheme:()=>false, useLocale(){}, formatTime:()=>'', StatusPill:()=>null, useEffect(){}, useState:React.useState,
  Date:class extends Date { static now(){return start+15000;} },
  tr:(s,args)=>s.replace(/\{(\d+)\}/g,(_,i)=>args[i])
});
const html=renderToStaticMarkup(React.createElement(Demo,{task:row,theme:{}}));
const text=html.replace(/<[^>]*>/g,'');
const metrics=['00:15','00:45','10 轮','80%'].filter(token=>text.includes(token));
console.log(JSON.stringify({seconds:15,planned:60,success:8,failed:2,shown:metrics.length,outOf:4,text}));
