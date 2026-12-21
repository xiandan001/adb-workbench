import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { readFile,writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { inspectExtension } from '../src/shared/deskExtension.js';

export async function packageExtension(manifest,key){
  if(key.type!=='private'||key.asymmetricKeyType!=='ed25519')throw Error('key');
  const publicKey=Buffer.from(createPublicKey(key).export({format:'jwk'}).x,'base64url').toString('base64');
  const payload=JSON.stringify(manifest);
  const signature=sign(null,Buffer.from(payload,'utf8'),key).toString('base64');
  const source=JSON.stringify({payload,publicKey,signature},null,2)+'\n';
  const info=await inspectExtension(source);
  return {source,info};
}

async function main([mode,input,keyFile,out]){
  if(mode==='keygen'&&input&&!keyFile){
    const {privateKey}=generateKeyPairSync('ed25519');
    await writeFile(input,privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600,flag:'wx'});
    return;
  }
  let row;
  if(mode==='sign'&&input&&keyFile&&out){
    const manifest=JSON.parse(await readFile(input,'utf8'));
    const key=createPrivateKey(await readFile(keyFile));
    const {source,info}=await packageExtension(manifest,key);
    await writeFile(out,source,{flag:'wx'});
    row=info;
  }else if(mode==='verify'&&input&&!keyFile){
    row=await inspectExtension(await readFile(input,'utf8'));
  }else throw Error('usage');
  console.log(JSON.stringify({name:row.name,id:row.pluginId,version:row.version,permissions:row.permissions,sha256:row.id},null,2));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error=>{
    console.error('Extension packaging failed:',error.code||'INVALID');
    console.error('Usage: node scripts/extension-pack.mjs keygen KEY.pem | sign MANIFEST.json KEY.pem PACKAGE.json | verify PACKAGE.json');
    process.exitCode=1;
  });
}
