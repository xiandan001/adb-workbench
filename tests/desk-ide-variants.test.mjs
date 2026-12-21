import test from 'node:test';
import assert from 'node:assert/strict';
import {filterVariants,toggleVariants,batchItems} from '../src/shared/ideVariants.js';

const variants = ['alphaDebug','alphaRelease','betaDebug','betaRelease','test_tvQa'].map(name=>({name,packageName:'com.test'}));

test('search combines words, case, custom types and Release filters without losing unrelated selections',()=>{
  const beta=filterVariants(variants,' beTA  ');
  assert.deepEqual(filterVariants(variants,'release ALPHA'),[variants[1]]);
  assert.deepEqual(filterVariants(variants,'','release'),[variants[1],variants[3]]);
  assert.deepEqual(filterVariants(variants,'_tv'),[variants[4]]);
  const before=new Set(['alphaRelease']);
  const after=toggleVariants(before,beta,true);
  assert.deepEqual([...after],['alphaRelease','betaDebug','betaRelease']);
  assert.deepEqual(toggleVariants(after,beta,false),before);
  assert.equal(before.size,1);
});

test('batch entries contain only selected variant identities and their individual signing hints',()=>{
  const selected=new Set(['betaRelease','alphaDebug','betaDebug']);
  const overrides=new Map([['alphaDebug',{signingConfig:'qa'}],['betaRelease',{token:'local-only'}]]);
  assert.deepEqual(batchItems(variants,selected,overrides),[
    {variant:'alphaDebug',packageName:'com.test',signingConfig:'qa'},
    {variant:'betaDebug',packageName:'com.test',signingConfig:''},
    {variant:'betaRelease',packageName:'com.test',signingConfig:''},
  ]);
});
