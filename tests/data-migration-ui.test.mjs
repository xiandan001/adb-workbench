import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { migrationPasswordProblem, migrationAiRows, readMigrationPreview } from '../src/components/dataMigrationUi.js';

test('migration passwords use UTF-8 byte limits and export requires exact confirmation', () => {
  assert.ok(migrationPasswordProblem('1234567', '1234567', true));
  assert.equal(migrationPasswordProblem('密码测试', '密码测试', true), '');
  assert.ok(migrationPasswordProblem('12345678', 'different', true));
  assert.equal(migrationPasswordProblem('12345678', '', false), '');
  assert.ok(migrationPasswordProblem('a'.repeat(1025), '', false));
  assert.ok(migrationPasswordProblem('12345678\0', '', false));
  assert.ok(migrationPasswordProblem('12345678\ud800', '', false));
});
test('AI summaries distinguish source totals, merged conflicts, omitted sessions and legacy absence', () => {
  assert.deepEqual(migrationAiRows({ encrypted: false }), []);
  assert.deepEqual(migrationAiRows({ encrypted: true }), []);
  const rows = migrationAiRows({ encrypted: true, includesAiSessions: false, ai: { providers: { count: 2 }, mcpServers: { added: 1, skipped: 3 }, sessions: { count: 0 } } });
  assert.equal(rows.find(row => row.key === 'providers').count, 2);
  assert.equal(rows.find(row => row.key === 'mcpServers').count, 4);
  assert.equal(rows.find(row => row.key === 'skills').count, null);
  assert.equal(rows.find(row => row.key === 'sessions').omitted, true);
  assert.equal(rows.find(row => row.key === 'providers').added, null);
});
test('encrypted selection never becomes an import token until a valid decrypted preview exists', () => {
  assert.deepEqual(readMigrationPreview({ ok: true, passwordRequired: true, selectionToken: 'source-lease', fileName: 'test.adbbackup' }), { kind: 'password', selectionToken: 'source-lease', fileName: 'test.adbbackup' });
  assert.throws(() => readMigrationPreview({ ok: false, error: '密码不正确' }), /密码/);
  assert.throws(() => readMigrationPreview({ ok: true, passwordRequired: true }), /选择/);
  assert.throws(() => readMigrationPreview({ ok: true, token: 'stale' }), /预览/);
  const value = { ok: true, token: 'verified', summary: { encrypted: false } };
  assert.deepEqual(readMigrationPreview(value), { kind: 'preview', value });
});
test('sidebar preferences immediately follow membership without removing background task stack', () => {
  const source = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  const sidebar = readFileSync(new URL('../src/components/WorkbenchSidebar.jsx', import.meta.url), 'utf8');
  const destinations = group => {
    const rows = sidebar.match(new RegExp('const ' + group + ' = \\[([\\s\\S]*?)\\];'))[1];
    return [...rows.matchAll(/\[['"]([^'"]+)['"]/g)].map(match => match[1]);
  };
  assert.equal(destinations('centerItems').at(-1), 'logs');
  assert.deepEqual(destinations('utilityItems').slice(0, 2), ['member', 'settings']);
  assert.match(sidebar, /<nav\b[\s\S]*centerItems\.map\(renderItem\)[\s\S]*<footer\b[\s\S]*utilityItems\.map\(renderItem\)[\s\S]*renderStatus\?\.\(rail\)/);
  assert.match(source, /<WorkbenchSidebar\b[\s\S]*renderStatus=\{[\s\S]*<BackgroundTaskStack\b/);
});
