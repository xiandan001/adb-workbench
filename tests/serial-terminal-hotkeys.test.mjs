import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { SERIAL_VIEW_LIMIT } from '../src/shared/serialWorkspace.js';

const require = createRequire(import.meta.url);
const { parse } = require('@babel/parser');
const traverse = require('@babel/traverse').default;
const source = readFileSync(new URL('../src/components/SerialTerminal.jsx', import.meta.url), 'utf8');
const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });

test('Ctrl+A selects terminal output before input authorization, and not on keyup or modified shortcuts', () => {
  let sourceRange;
  traverse(ast, { CallExpression({ node }) {
    if (node.callee.property?.name === 'attachCustomKeyEventHandler') sourceRange = node.arguments[0];
  } });
  assert.ok(sourceRange);
  let selections = 0, inputChecks = 0;
  for (const connected of [false, true]) {
    const invoke = runInNewContext(`(${source.slice(sourceRange.start, sourceRange.end)})`, {
      live: { current: { active: true } }, lastKey: null,
      term: { selectAll: () => { selections++; } }, canInput: () => { inputChecks++; return connected; },
    });
    const before = selections;
    for (const type of ['keydown', 'keyup']) {
      let stopped = 0;
      assert.equal(invoke({ type, key: 'a', ctrlKey: true, preventDefault: () => { stopped++; } }), false);
      assert.equal(stopped, 1);
      assert.equal(selections, before + 1);
    }
    assert.equal(inputChecks, Number(connected));
    assert.equal(invoke({ type: 'keydown', key: 'A', ctrlKey: true, shiftKey: true, preventDefault: assert.fail }), connected);
  }
});

test('terminal scrollback uses its own 50,000-line setting and the same value in the help text', () => {
  let scrollback;
  traverse(ast, { NewExpression({ node }) {
    if (node.callee.name === 'Terminal') scrollback = node.arguments[0].properties.find(prop => prop.key?.name === 'scrollback')?.value;
  } });
  assert.equal(scrollback?.name, 'SERIAL_TERMINAL_SCROLLBACK');
  assert.match(source, /const SERIAL_TERMINAL_SCROLLBACK = 50_000;/);
  assert.match(source, /SERIAL_TERMINAL_SCROLLBACK\.toLocaleString\(getLocale\(\)\), 1: 16/);
  assert.equal(SERIAL_VIEW_LIMIT, 10_000, 'RS232 record display remains bounded separately');
});

test('plain Ctrl+C interrupts once in the writable terminal, but not on repeat, keyup or in search', () => {
  let callback;
  traverse(ast, { CallExpression({ node }) {
    if (node.callee.property?.name === 'attachCustomKeyEventHandler') callback = node.arguments[0];
  } });
  const textarea = {};
  const document = { activeElement: textarea };
  let ready = true, writes = 0, defaultsSuppressed = 0, copies = 0;
  const invoke = runInNewContext(`(${source.slice(callback.start, callback.end)})`, {
    document, term: { textarea }, live: { current: { active: true } }, lastKey: null,
    writerRef: { current: { interrupt: () => { writes++; } } }, canInput: () => ready, copy: () => { copies++; },
  });
  const press = (extra = {}) => invoke({
    type: 'keydown', key: 'c', ctrlKey: true, preventDefault: () => { defaultsSuppressed++; }, ...extra,
  });
  assert.equal(press(), false);
  assert.equal(press({ repeat: true }), false);
  assert.equal(press({ type: 'keyup' }), false);
  assert.equal(writes, 1);
  assert.equal(defaultsSuppressed, 3);
  document.activeElement = {};
  assert.equal(press(), true);
  document.activeElement = textarea;
  ready = false;
  assert.equal(press(), false);
  assert.equal(defaultsSuppressed, 3);
  assert.equal(press({ shiftKey: true, key: 'C' }), false);
  assert.equal(copies, 1);
  assert.equal(writes, 1);
});
