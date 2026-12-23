import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { transformSync } from 'rolldown/utils';

const require = createRequire(import.meta.url), parser = require('@babel/parser'), traverse = require('@babel/traverse').default;
const theme = { card: '', text: '', textMuted: '', input: '', button: { primary: '', secondary: '' } };
const walk = node => !node || typeof node !== 'object' ? [] : [node, ...(node.props.children || []).flat(Infinity).flatMap(walk)];
const text = node => typeof node === 'string' ? node : node && typeof node === 'object' ? node.props.children.flat(Infinity).map(text).join('') : '';
function renderer(name, props, initial = {}) {
  const componentName = name.split('/').at(-1);
  const filename = new URL(`../src/components/${name}.jsx`, import.meta.url);
  const source = fs.readFileSync(filename, 'utf8'), ast = parser.parse(source, { sourceType: 'module', plugins: ['jsx'] });
  const states = [], refs = [], runtime = {}, values = { ...initial }; let stateIndex = 0, refIndex = 0, selection = '';
  let selectionHandler, renderOutput;
  traverse(ast, {
    ImportDeclaration({ node }) { for (const item of node.specifiers) runtime[item.local.name] = item.local.name; },
    VariableDeclarator(path) {
      if (path.getFunctionParent()?.node.id?.name !== componentName) return;
      const { node } = path;
      if (node.init?.callee?.name === 'useState') states.push(node.id.elements[0].name);
      if (node.init?.callee?.name === 'useRef') refs.push(node.id.name);
    },
    CallExpression({ node }) {
      if (node.callee?.object?.name === 'term' && node.callee?.property?.name === 'onSelectionChange') selectionHandler = source.slice(node.arguments[0].start, node.arguments[0].end);
      if (node.callee?.name === 'createSshTerminalReader') {
        const write = node.arguments[0].properties.find(property => property.key.name === 'write');
        renderOutput = source.slice(write.value.start, write.value.end);
      }
    },
  });
  const term = { getSelection: () => selection };
  Object.assign(runtime, {
    useLocale: () => 'zh-CN', getLocale: () => 'zh-CN', tr: (value = '', args = []) => value.replace(/\{(\d+)\}/g, (match, key) => args[key] ?? match),
    useEffect() {}, useLayoutEffect() {}, useId: () => 'fixture', useCallback: fn => fn,
    useRef: initialValue => ({ current: refs[refIndex++] === 'termRef' ? term : initialValue }),
    useState: initialValue => { const key = states[stateIndex++]; if (!(key in values)) values[key] = typeof initialValue === 'function' ? initialValue() : initialValue;
      return [values[key], value => { values[key] = typeof value === 'function' ? value(values[key]) : value; }]; },
    jsx: (type, attributes, ...children) => ({ type, props: { ...attributes, children } }),
    formatBytes: value => String(value), SERIAL_VIEW_LIMIT: 2000,
  });
  const plain = source.replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function');
  const render = vm.runInNewContext(`(function(){${transformSync(filename.pathname, plain, { jsx: { runtime: 'classic', pragma: 'jsx' } }).code};return ${componentName};})()`, runtime);
  const tree = () => { stateIndex = 0; refIndex = 0; return render({ theme, isDark: false, ...props }); };
  return { tree, action: () => walk(tree()).find(node => node.type === 'AiContextButton')?.props,
    write(data, disposed = false) {
      return vm.runInNewContext(`(${renderOutput})`, { session: props.session, terminal: props.terminal, disposed, paused: { current: false },
        term: { buffer: { active: { viewportY: 0 } }, write: (_data, done) => done() }, setAiOutput: value => { values.aiOutput = value; } })(data);
    },
    select(value) {
      selection = value;
      assert.ok(selectionHandler, 'Selection changes must update the AI action without needing terminal I/O');
      vm.runInNewContext(`(${selectionHandler})()`, { term, keywordSearch: { selectionChanged: () => true }, live: { current: { sessionId: props.snapshot?.sessionId } }, session: props.session, terminal: props.terminal,
        setAiSelection: value => { values.aiSelection = value; } });
    } };
}
const plain = value => JSON.parse(JSON.stringify(value));

test('text artifact disables only a proven empty complete preview and preserves its typed reference', () => {
  const item = { id: 'artifact-fixture', title: 'Report' };
  for (const content of ['', ' \r\n\t', '\x1b[32m\x1b[0m\x1b]0;title-only\x07\x00']) {
    const ui = renderer('ArtifactPreview', { item }, { preview: { kind: 'text', content }, loading: false, files: [{ name: 'report.txt', bytes: content.length }], name: 'report.txt' });
    assert.equal(ui.action().disabled, true); assert.match(text(ui.tree()), /没有可带入 AI 工作区的上下文/);
  }
  for (const preview of [{ kind: 'text', content: 'ordinary report' }, { kind: 'text', content: '\x1b[32mcolored report\x1b[0m' }, { kind: 'text', content: '', truncated: true }]) {
    const ui = renderer('ArtifactPreview', { item }, { preview, loading: false, files: [{ name: 'report.txt', bytes: 600000 }], name: 'report.txt' });
    assert.equal(ui.action().disabled, false);
    assert.deepEqual(plain(ui.action().context), { reference: { kind: 'artifact', artifactId: item.id, name: 'report.txt' } });
  }
});

test('serial empty state is disabled, while current raw HEX and selected text retain their exact scopes', () => {
  const props = { api: {}, snapshot: { sessionId: 'serial-current', status: 'disconnected', entries: [] }, settings: { style: 'current' } };
  const ui = renderer('SerialTerminal', props);
  assert.equal(ui.action().disabled, true); assert.match(text(ui.tree()), /没有可带入 AI 工作区的上下文/);
  props.snapshot.sessionId = undefined; assert.equal(ui.action().disabled, true);
  props.snapshot.sessionId = 'serial-current';
  props.snapshot.entries = [{ sessionId: 'serial-old', hex: 'FF', bytes: 1 }];
  assert.equal(ui.action().disabled, true, 'Old-session records cannot authorize the current session snapshot');
  props.snapshot.entries.push({ sessionId: 'serial-current', hex: '00FF1B', bytes: 3 });
  assert.equal(ui.action().disabled, false);
  assert.deepEqual(plain(ui.action().context()), { reference: { kind: 'serial', workspace: 'terminal', sessionId: 'serial-current' } });
  props.snapshot.entries = []; ui.select('selected 中文');
  assert.equal(ui.action().disabled, false);
  assert.equal(ui.action().context().view.origin, 'serial-selection'); assert.equal(ui.action().context().view.text, 'selected 中文');
  props.snapshot.sessionId = 'serial-next'; assert.equal(ui.action().disabled, true, 'A previous session selection is not current evidence');
  props.snapshot.sessionId = 'serial-current';
  ui.select(' \t'); assert.equal(ui.action().disabled, true);
});

test('additional serial terminals offer only an explicit selection, never a primary session reference', () => {
  const props = { api: {}, secondary: true, snapshot: { sessionId: 'extra', status: 'connected',
    entries: [{ sessionId: 'extra', hex: 'ABCD', bytes: 2 }] }, settings: { style: 'current' } };
  const ui = renderer('SerialTerminal', props);
  assert.equal(ui.action(), undefined);
  ui.select('selected only');
  const payload = ui.action().context();
  assert.equal(payload.view.text, 'selected only');
  assert.equal(payload.reference, undefined);
  props.snapshot.sessionId = 'next';
  assert.equal(ui.action(), undefined);
});

test('SSH uses known output state, not connection status, and selected text remains available', async () => {
  const props = { session: { id: 'ssh-current', status: 'disconnected' }, terminal: { id: 'term-current', title: 'Terminal', status: 'closed', endOffset: 0 }, active: true };
  const ui = renderer('ssh/SshTerminal', props);
  assert.equal(ui.action().disabled, true); assert.match(text(ui.tree()), /没有可带入 AI 工作区的上下文/);
  props.terminal.endOffset = 20;
  assert.equal(ui.action().disabled, false);
  assert.deepEqual(plain(ui.action().context()), { reference: { kind: 'ssh', sessionId: 'ssh-current', terminalId: 'term-current' } });
  props.terminal.endOffset = undefined; assert.equal(ui.action().disabled, false, 'Unknown byte count is not proof of empty data');
  props.terminal.endOffset = 0; ui.select('selected output'); assert.equal(ui.action().disabled, false);
  assert.equal(ui.action().context().view.origin, 'ssh-selection'); assert.equal(ui.action().context().view.text, 'selected output');
  props.terminal.id = 'term-next'; assert.equal(ui.action().disabled, true, 'A previous PTY selection cannot enable an empty PTY');
  props.terminal.id = 'term-current';
  ui.select(''); assert.equal(ui.action().disabled, true);
  await ui.write('late discarded output', true); assert.equal(ui.action().disabled, true);
  await ui.write('new output before metadata update'); assert.equal(ui.action().disabled, false);
  props.terminal.id = 'term-next'; assert.equal(ui.action().disabled, true, 'Rendered output is pinned to the original PTY');
});
