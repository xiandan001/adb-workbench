'use strict';
const { join, isAbsolute }=require('node:path');
const fs=require('node:fs/promises');
const { spawn }=require('node:child_process');
const { inspectPng }=require('./harmony-media.cjs');

const MiB=1024*1024;
const system=join(process.env.SystemRoot||'C:\\Windows','System32');
const blocked=()=>{throw Object.assign(new Error(),{code:'UNAVAILABLE'});};
const active=new Set();

// Both helpers are system components. No user data is inserted into commands,
// no shell is used, and the OCR bitmap is sent on a binary pipe.
function boundedSpawn(command,args,input,max,deadline=18000,signal) {
  if(signal?.aborted)blocked();
  return new Promise((resolve,reject)=>{
    const process=spawn(command,args,{windowsHide:true,stdio:['pipe','pipe','ignore']});
    const timer=setTimeout(abort,deadline);
    const parts=[];
    let bytes=0,ended=false;
    function abort(){
      if(ended)return;
      ended=true;clearTimeout(timer);
      process.kill();reject(new Error());
    }
    signal?.addEventListener('abort',abort,{once:true});
    process.once('close',()=>signal?.removeEventListener('abort',abort));
    process.once('error',abort);
    process.stdin.once('error',abort);
    process.stdout.once('error',abort);
    process.stdout.on('data',part=>{
      if(ended)return;
      bytes+=part.length;
      if(bytes>max)return abort();
      parts.push(part);
    });
    process.once('close',code=>{
      if(ended)return;
      if(code!==0)return abort();
      ended=true;clearTimeout(timer);
      resolve(Buffer.concat(parts,bytes));
    });
    process.stdin.end(input);
  });
}
const ocr=String.raw`$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null=[Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null=[Windows.Storage.Streams.DataWriter,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
$asTask=([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq "AsTask" -and $_.IsGenericMethod -and $_.GetGenericArguments().Length -eq 1 -and
  $_.GetParameters().Length -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq "IAsyncOperation" + [char]96 + "1"
})[0]
function Wait-Result($operation,[Type]$outputType){
  $task=$asTask.MakeGenericMethod($outputType).Invoke($null,@($operation))
  $task.GetAwaiter().GetResult()
}
$engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if(!$engine){
  $language=[Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Select-Object -First 1
  if(!$language){exit 2}
  $engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
}
$inputBytes=New-Object System.IO.MemoryStream
[Console]::OpenStandardInput().CopyTo($inputBytes)
$stream=New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
$writer=New-Object Windows.Storage.Streams.DataWriter $stream
$writer.WriteBytes($inputBytes.ToArray())
$null=Wait-Result ($writer.StoreAsync()) ([uint32])
$null=$writer.DetachStream()
$stream.Seek(0)
$decoder=Wait-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap=Wait-Result ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,[Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied)) ([Windows.Graphics.Imaging.SoftwareBitmap])
$results=Wait-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
foreach($line in $results.Lines){[Console]::WriteLine($line.Text)}`;
async function recognize(request,run=boundedSpawn){
  if(!(request?.png instanceof Uint8Array) || request.png.length>24*MiB)blocked();
  const png=Buffer.from(request.png.buffer,request.png.byteOffset,request.png.byteLength);
  const {width,height}=inspectPng(png);
  if(Math.max(width,height)>3200)blocked();
  const result=await run(join(system,'WindowsPowerShell','v1.0','powershell.exe'),[
    '-NoLogo','-NoProfile','-NonInteractive','-Command',ocr,
  ],png,512*1024,25000);
  return {ok:true,text:result.toString('utf8').trim()};
}

function validPath(name){
  return name.length>0&&name.length<=768&&!/^(?:[\\/@-])|(?:^|\/)\.\.?(?:\/|$)|[:*?\[\]\\\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name);
}
function readList(bytes){
  const output=[],seen=new Set();
  for(const name of bytes.toString('utf8').split(/\r?\n/)){
    if(!name||name.endsWith('/'))continue;
    if(output.length>=24000||seen.has(name))blocked();
    seen.add(name);
    const safe=validPath(name)&&!name.includes('\ufffd');
    const category=!safe?'blocked':/\.apk$/i.test(name)?'apk':/\.(?:png|jpe?g|webp)$/i.test(name)?'vision':'other';
    output.push({id:output.length,name,category});
  }
  return output;
}
async function openNativeArchive({path,size,modified,id},run=boundedSpawn){
  if(typeof path!=='string'||!isAbsolute(path)||/^(?:\\\\|\/\/)/.test(path)||
      !/\.(?:tar|tgz|tar\.gz|tar\.xz|tar\.bz2|7z|rar)$/i.test(path))blocked();
  const before=await fs.lstat(path);
  if(!before.isFile()||before.isSymbolicLink()||before.size!==size||!Number.isFinite(modified)||Math.abs(before.mtimeMs-modified)>2)blocked();
  const verify=async()=>{
    const after=await fs.lstat(path);
    if(!after.isFile()||after.isSymbolicLink()||before.dev!==after.dev||before.ino!==after.ino||before.mtimeMs!==after.mtimeMs||before.size!==after.size)blocked();
  };
  const tar=join(system,'tar.exe');
  const items=readList(await run(tar,['-tf',path],null,4*MiB));
  await verify();
  if(id===undefined)return {ok:true,items};
  const item=items[id];
  if(!Number.isSafeInteger(id)||!item||!['vision','apk'].includes(item.category))blocked();
  const max=Math.min((item.category==='apk'?96:12)*MiB,before.size*100);
  const bytes=await run(tar,['-xOf',path,'--',item.name],null,max);
  await verify();
  if(!bytes.length)blocked();
  return {ok:true,item,bytes};
}

async function preview(method,request,signal){
  if(process.platform!=='win32'||active.has(method))blocked();
  active.add(method);
  const spawn=(command,args,input,max,deadline)=>boundedSpawn(command,args,input,max,deadline,signal);
  try {return await (method==='ocr'?recognize(request,spawn):openNativeArchive(request,spawn));}
  finally{active.delete(method);}
}
module.exports={preview,recognize,openNativeArchive,readList,validPath};
