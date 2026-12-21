import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,sign,X509Certificate} from 'node:crypto';
import {zipSync} from 'fflate';
import {mobileIdentity} from '../electron/lib/lab-identity.cjs';
import {verifySigner} from '../electron/lib/desk-ide-build-signing.cjs';
import {directory} from '../src/shared/studioApk.js';
import {verifyApk} from '../src/shared/apkIntegrity.js';

const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const u64=n=>Buffer.concat([u32(n),u32(0)]);
const field=(...parts)=>{
  const data=Buffer.concat(parts);
  return Buffer.concat([u32(data.length),data]);
};
async function fixture({scheme=2,wrongKey=false,wrongContent=false,wrongSignature=false,algorithm=0x0201,strip=false}={}){
  const {key,cert}=await mobileIdentity('127.0.0.1');
  const certificate=new X509Certificate(cert);
  const publicKey=certificate.publicKey.export({type:'spki',format:'der'});
  const zip=Buffer.from(zipSync({'classes.dex':Buffer.alloc(1200000,7),'AndroidManifest.xml':Buffer.from([1,2,3])},{level:0}));
  const eocd=zip.length-22,offset=zip.readUInt32LE(eocd+16);
  const sums=[];
  for(const section of [zip.subarray(0,offset),zip.subarray(offset,eocd),zip.subarray(eocd)]){
    for(let n=0;n<section.length;n+=1048576){
      const chunk=section.subarray(n,n+1048576);
      sums.push(createHash('sha256').update(Buffer.from([165])).update(u32(chunk.length)).update(chunk).digest());
    }
  }
  const content=createHash('sha256').update(Buffer.from([90])).update(u32(sums.length)).update(Buffer.concat(sums)).digest();
  const range=scheme>=3?Buffer.concat([u32(28),u32(2147483647)]):Buffer.alloc(0);
  const attrs=strip?field(field(u32(0xbeeff00d),u32(3))):field();
  const signed=Buffer.concat([field(field(u32(algorithm),field(content))),field(field(certificate.raw)),range,attrs]);
  const signature=sign('sha256',signed,key);
  if(wrongSignature)signature[signature.length-1]^=1;
  if(wrongKey)publicKey[publicKey.length-1]^=1;
  const signers=field(field(field(signed),range,field(field(u32(algorithm),field(signature))),field(publicKey)));
  const id=scheme===2?0x7109871a:0xf05368c0;
  const entry=Buffer.concat([u64(4+signers.length),u32(id),signers]);
  const size=u64(entry.length+24);
  const block=Buffer.concat([size,entry,size,Buffer.from('APK Sig Block 42')]);
  zip.writeUInt32LE(offset+block.length,eocd+16);
  if(wrongContent)zip[1000001]^=1;
  return new Blob([zip.subarray(0,offset),block,zip.subarray(offset)]);
}
test('v2 and v3 verify an actual ECDSA signature, signer certificate and multi-chunk content',async()=>{
  for(const scheme of [2,3]){
    const file=await fixture({scheme});
    const result=await verifyApk(file,await directory(file),false);
    assert.equal(result.status,'verified');
    assert.equal(result.signatures[0].scheme,'v'+scheme);
    assert.deepEqual(result.hashes,['SHA-256']);
  }
});
test('same certificate fingerprint does not excuse tampered payload, signatures, public key, downgrade or unknown scheme',async()=>{
  for(const [options,reason] of [[{wrongKey:true},'certificate'],[{wrongSignature:true},'signature'],
    [{wrongContent:true},'digest'],[{algorithm:0x0301},'unsupported'],[{strip:true},'stripped']]){
    const file=await fixture(options);
    const result=await verifyApk(file,await directory(file),false);
    assert.equal(result.status,reason);
  }
});
test('unsigned and v1-only do not inherit a successful v2 result',async()=>{
  const file=new Blob([zipSync({'META-INF/key.RSA':Buffer.from('stub')})]);
  assert.equal((await verifyApk(file,await directory(file),true)).status,'v1');
  assert.equal((await verifyApk(file,await directory(file),false)).status,'unsigned');
});
test('project defaults admit intentionally unsigned builds but reject failed APK integrity checks without an override',async()=>{
  const inspect=async (file,expected)=>verifySigner(file,await directory(file),expected,new AbortController().signal);
  for(const files of [{'classes.dex':Buffer.alloc(32)},{'META-INF/key.RSA':Buffer.from('legacy')}])
    assert.deepEqual(await inspect(new Blob([zipSync(files)])),{});
  const verified=await inspect(await fixture({scheme:3}));
  assert.match(verified.signerSha256,/^[a-f0-9]{64}$/);
  assert.ok(verified.signerValidFrom<verified.signerValidTo);
  const unsupported=await fixture({algorithm:0x0301});
  assert.deepEqual(await inspect(unsupported),{});
  await assert.rejects(inspect(unsupported,verified.signerSha256),{code:'SIGNING'});
  for(const options of [{wrongKey:true},{wrongSignature:true},{wrongContent:true},{strip:true}])
    await assert.rejects(inspect(await fixture(options)),{code:'SIGNING'});
});
