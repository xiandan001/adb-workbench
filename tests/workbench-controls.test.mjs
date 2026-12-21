import test from 'node:test';
import assert from 'node:assert/strict';
import themes from '../src/data/themes.js';
import {applyThemeScope} from '../src/shared/neutralDarkScope.js';

test('every built-in theme opts buttons and fields into the same control geometry',()=>{
  for(const theme of Object.values(themes)){
    assert.match(theme.button.primary,/\bwb-btn wb-primary\b/);
    assert.match(theme.button.secondary,/\bwb-btn\b/);
    assert.match(theme.button.outline,/\bwb-btn wb-outline\b/);
    assert.match(theme.input,/\bwb-field\b/);
  }
});

test('portals follow theme changes without leaking a palette to a custom theme or losing the prior owner',()=>{
  const values=new Map([['data-palette','outside']]);
  const doc={documentElement:{
    getAttribute:key=>values.get(key)??null,
    setAttribute:(key,value)=>values.set(key,value),
    removeAttribute:key=>values.delete(key),
  }};
  const first=applyThemeScope(themes.ocean,doc);
  assert.equal(values.get('data-palette'),'ocean');
  const next=applyThemeScope(themes.sunset,doc);
  first();
  assert.equal(values.get('data-palette'),'sunset');
  next();
  assert.equal(values.get('data-palette'),'outside');
  const custom=applyThemeScope({...themes.cute},doc);
  assert.equal(values.has('data-palette'),false);
  custom();
  assert.equal(values.get('data-palette'),'outside');
});
