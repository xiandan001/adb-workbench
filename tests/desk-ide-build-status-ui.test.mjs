import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'rolldown/utils';

const source=file=>readFileSync(new URL('../src/'+file,import.meta.url),'utf8')
  .replace(/^import .*;\r?\n/gm,'').replaceAll('export function','function');
const script=source('shared/ideBuildDiagnostics.js')+'\n'+source('components/IdeBuildStatus.jsx');
const {code}=transformSync('IdeBuildStatus.jsx',script,{jsx:{runtime:'classic'}});
function view(){
  const buttons={};
  let copied;
  const runtime={
    tr:value=>value,useLocale(){},useEffect(){},useState:value=>[typeof value==='function'?value():value,()=>{}],
    Clock3:'icon',Copy:'icon',FileCode2:'icon',RotateCcw:'icon',
    navigator:{clipboard:{writeText:async value=>{copied=value;}}},
    React:{createElement(type,props,...children){
      if(typeof type==='function')return type(props);
      const text=children.filter(Boolean).join('');
      if(type==='button')buttons[text]=props.onClick;
      return text;
    }},
  };
  const panel=runInNewContext(code+'\n;({BuildFailure,BuildProgress,Toolchain})',runtime);
  return {...panel,buttons,copied:()=>copied};
}

test('daemon mode distinguishes permission to reuse from verified reuse and hides unknown states',()=>{
  const {Toolchain}=view();
  const text=daemon=>Toolchain({item:{toolchain:{javaMajor:17,gradleVersion:'8.2',daemon}}});
  assert.match(text('auto'),/允许复用守护进程/);
  assert.doesNotMatch(text('auto'),/已复用/);
  assert.match(text('reused'),/已复用守护进程/);
  assert.match(text('started'),/新启守护进程/);
  assert.match(text('isolated'),/一次性守护进程/);
  assert.doesNotMatch(text('secret'),/secret|守护进程/);
  assert.match(text(),/JDK 17.*Gradle 8\.2/);
});

test('a warning is not a failed build and historical preflight stops do not impersonate javac',()=>{
  const {BuildProgress,BuildFailure}=view();
  const job={stage:'build',started:Date.now(),sourceWarning:true,module:':app',variant:'debug'};
  const active=BuildProgress({job});
  assert.match(active,/预检提示.*已继续构建/);
  assert.doesNotMatch(active,/失败|未启动/);
  const row={...job,code:'SOURCE_ENCODING',problem:{code:'SOURCE_ENCODING'}};
  const before=BuildFailure({job,row});
  assert.match(before,/源码预检.*未启动 Gradle/);
  assert.doesNotMatch(before,/javac|编译器读到/);
});

test('javac guidance and the copied summary exclude raw source, paths, signing secrets and daemon output',async()=>{
  const {BuildFailure,buttons,copied}=view();
  const job={module:':app',root:'C:/private-project'};
  const row={code:'BUILD',variant:'debug',task:':aidl:compileReleaseJavaWithJavac',lines:['keyPassword=secret'],
    problem:{code:'SOURCE_ENCODING',file:'aidl/src/Example.java',line:2,message:'private-source'},
    toolchain:{daemon:'raw-daemon-output'}};
  const shown=BuildFailure({job,row});
  assert.match(shown,/javac · 源码读取异常/);
  await buttons['复制脱敏错误']();
  for(const text of [shown,copied()]){
    assert.match(text,/可能.*加密源码.*aidl\/src\/Example\.java:2.*Android Studio.*Gradle JDK.*Java 进程.*编码/s);
    assert.doesNotMatch(text,/未启动|private-|raw-daemon|secret|keyPassword/);
  }
});
