import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import React from 'react';
import { transformSync } from 'rolldown/utils';
import * as workspace from '../src/shared/logWorkspace.js';

const source = readFileSync(new URL('../src/components/LogFilterPresets.jsx', import.meta.url), 'utf8')
  .replace(/^import .*;\r?\n/gm, '').replace('export default function', 'function');
const { code } = transformSync('LogFilterPresets.jsx', source, { jsx: { runtime: 'classic' } });

function panel() {
  const slots = [], applied = [];
  let cursor, value, filter = { pkg: 'com.app', pid: 42 };
  const storage = { getItem: () => value, setItem: (_, data) => { value = data; } };
  const render = runInNewContext(code + '\nLogFilterPresets', {
    ...workspace, React, localStorage: storage, crypto, useLocale() {}, tr: key => key,
    SelectMenu: 'select-menu', BookmarkPlus: 'svg', Trash2: 'svg', X: 'svg',
    useRef: () => ({ current: null }), requestAnimationFrame: cb => cb(),
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], next => { slots[index] = next; }];
    },
  });
  const nodes = node => !React.isValidElement(node) ? [] : [node, ...React.Children.toArray(node.props.children).flatMap(nodes)];
  function find(type, label) {
    cursor = 0;
    const onApply = preset => { applied.push(preset); filter = preset.filter; };
    return nodes(render({ filter, buffers: ['main', 'crash'], onApply }))
      .find(node => node.type === type && (!label || node.props['aria-label'] === label))?.props;
  }
  return { find, storage, applied, edit: next => { filter = next; } };
}

test('presets save inline, apply on selection, and clear stale selection without deleting or modifying the active filter', () => {
  const { find, storage, applied, edit } = panel();
  assert.equal(find('select-menu'), undefined);
  assert.equal(find('input'), undefined);
  find('button', '保存当前配置').onClick();
  assert.ok(find('input').autoFocus);
  find('input').onChange({ target: { value: '  排查  ' } });
  find('form').onSubmit({ preventDefault() {} });
  const [preset] = workspace.readLogPresets(storage);
  assert.equal(preset.name, '排查');
  assert.deepEqual(preset.buffers, ['main', 'crash']);
  assert.equal(find('select-menu').value, preset.id);
  assert.equal(find('input'), undefined);
  edit({ tag: 'other' });
  assert.equal(find('select-menu').value, '');
  assert.equal(find('button', '删除选中的过滤预设'), undefined);
  find('select-menu').onChange(preset.id);
  assert.deepEqual(applied, [preset]);
  find('button', '删除选中的过滤预设').onClick();
  assert.deepEqual(workspace.readLogPresets(storage), []);
  assert.deepEqual(applied, [preset]);
});

test('a failed save retains the draft and Escape dismisses only its editor', () => {
  const { find, storage } = panel();
  storage.setItem = () => { throw Error('disk full'); };
  find('button', '保存当前配置').onClick();
  find('input').onChange({ target: { value: 'debug' } });
  find('form').onSubmit({ preventDefault() {} });
  assert.equal(find('p').children, 'disk full');
  assert.equal(find('input').value, 'debug');
  let stopped = false;
  find('form').onKeyDown({ key: 'Escape', nativeEvent: {}, preventDefault() {}, stopPropagation() { stopped = true; } });
  assert.ok(stopped);
  assert.equal(find('input'), undefined);
  assert.equal(find('select-menu'), undefined);
});
