// Measures only the panel's initial React render (not disk, module loading, browser layout or paint).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformSync } from 'rolldown/utils';

const root = fileURLToPath(new URL('../', import.meta.url));
const asModule = source => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
const sources = ['src/shared/rs232Protocol.js', 'src/components/Rs232ProtocolPanel.jsx'];
const fixtureTheme = { card: '', text: '', textMuted: '', input: '', button: { primary: '', secondary: '' } };
globalThis.localStorage = { getItem: () => null, setItem: () => assert.fail('read-only fixture') };

async function panel(before) {
  let protocolUrl;
  for (const file of sources) {
    const source = before ? execFileSync('git', ['show', `v5.0.13:${file}`], { cwd: root, encoding: 'utf8' }) : readFileSync(path.join(root, file), 'utf8');
    const base = pathToFileURL(path.join(root, file));
    const resolved = source.replace(/^import (\w+) from '[^']+\.jsx';$/gm, 'const $1 = () => null;') // Child controls are identical on both sides.
      .replace(/from '([^']+)'/g, (_, key) => 'from ' + JSON.stringify(key.endsWith('/rs232Protocol.js') && protocolUrl ? protocolUrl :
        key.startsWith('.') ? new URL(key, base).href : import.meta.resolve(key)));
    if (file.endsWith('.jsx')) {
      const compiled = transformSync(file, resolved, { jsx: { runtime: 'classic', pragma: 'React.createElement', pragmaFrag: 'React.Fragment' } }).code;
      return (await import(asModule(`import React from ${JSON.stringify(import.meta.resolve('react'))};\n${compiled}`))).default;
    }
    protocolUrl = asModule(resolved);
  }
}
const pair = [await panel(true), await panel(false)];
const originalClone = globalThis.structuredClone;
let count = 0;
globalThis.structuredClone = (value, ...rest) => {
  if (typeof value?.id === 'string' && typeof value?.template === 'string') count++;
  if (Array.isArray(value) && value[0]?.id && value[0]?.template) count += value.length;
  return originalClone(value, ...rest);
};
let reference;
const samples = [[], []];
try {
  for (let round = -4; round < 31; round++) for (const index of round % 2 ? [0, 1] : [1, 0]) {
    count = 0;
    const start = performance.now();
    const html = renderToStaticMarkup(React.createElement(pair[index], { theme: fixtureTheme, isDark: true }));
    const ms = performance.now() - start;
    reference ??= html;
    assert.equal(html, reference);
    if (round >= 0) samples[index].push({ ms, count });
  }
} finally { globalThis.structuredClone = originalClone; }
for (const [index, rows] of samples.entries()) {
  const times = rows.map(row => row.ms).sort((a, b) => a - b);
  console.log(JSON.stringify({ version: index ? 'working-tree' : 'v5.0.13', renders: rows.length,
    builtinEntriesClonedPerOpen: [...new Set(rows.map(row => row.count))], medianMs: +times[15].toFixed(2), p95Ms: +times[29].toFixed(2), identicalMarkup: true }));
}
