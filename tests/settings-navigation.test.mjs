import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'rolldown/utils';
import * as React from 'react';
import { settingsCategories, settingsCategoryForSection, nextSettingsCategory } from '../src/shared/settingsNavigation.js';
import { filterSearchItems, searchDestinations } from '../src/shared/workbenchSearch.js';

function settingsControl(name) {
  const source = readFileSync(new URL('../src/components/' + name + '.jsx', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace('export default function', 'function');
  const { code } = transformSync(name + '.jsx', source, { jsx: { runtime: 'classic' } });
  return runInNewContext(code + '\n' + name, {
    React, settingsCategories, nextSettingsCategory, tr: text => text, useLocale() {}, useId: () => 'section',
    isDarkTheme: theme => theme.isDark, Package: 'package', Settings: 'settings', ShieldCheck: 'shield', SelectMenu: 'select',
  });
}

test('category tabs keep their descriptions, target panels and keyboard focus when grouped', () => {
  const calls = [];
  const tabs = settingsControl('SettingsCategoryTabs')({ active: 'legal', isDark: true, onChange: id => calls.push(id) });
  const [buttons, detail] = tabs.props.children;
  assert.equal(tabs.props.role, 'tablist');
  assert.equal(tabs.props['data-dark'], true);
  assert.equal(detail.props.children, '数据使用与开源许可');
  for (const { props } of buttons) {
    assert.equal(props['aria-controls'], props.id.replace('tab', 'panel'));
    assert.equal(props.tabIndex, props.id === 'settings-tab-legal' ? 0 : -1);
    assert.equal(props['aria-description'], props.title);
    assert.ok(props.title);
  }
  buttons[1].props.onKeyDown({
    key: 'ArrowRight', preventDefault: () => calls.push('prevented'),
    currentTarget: { ownerDocument: { getElementById: id => ({ focus: () => calls.push(id) }) } },
  });
  assert.deepEqual(calls, ['prevented', 'version', 'settings-tab-version']);
});

test('software directory and compact selector share the current section and destination', () => {
  const sections = ['settings-paths', 'settings-cast'].map(id => ({ id, label: id, icon: 'svg' }));
  const calls = [];
  const result = settingsControl('SettingsSoftwareDirectory')({
    sections, active: sections[0].id, select: id => calls.push(id), theme: { isDark: false },
  });
  const [directory, compact] = result.props.children;
  const [, buttons] = directory.props.children;
  const [, selector] = compact.props.children;
  assert.equal(buttons[0].props['aria-current'], 'true');
  assert.equal(buttons[1].props['aria-current'], undefined);
  assert.equal(buttons[0].props['aria-controls'], selector.props.value);
  buttons[1].props.onClick();
  selector.props.onChange(selector.props.options[1].value);
  assert.deepEqual(calls, ['settings-cast', 'settings-cast']);
});

test('settings routes put former controls under Software and keep separate Legal and Version tabs', () => {
  assert.deepEqual(settingsCategories().map(item => item.id), ['software', 'legal', 'version']);
  assert.equal(settingsCategoryForSection('settings-paths'), 'software');
  assert.equal(settingsCategoryForSection('settings-support'), 'software');
  assert.equal(settingsCategoryForSection('settings-legal'), 'legal');
  assert.equal(settingsCategoryForSection('settings-update'), 'version');
  assert.equal(settingsCategoryForSection('__proto__'), null);
});

test('keyboard navigation wraps and supports Home/End without taking over unrelated keys', () => {
  assert.equal(nextSettingsCategory('software', 'ArrowLeft'), 'version');
  assert.equal(nextSettingsCategory('version', 'ArrowRight'), 'software');
  assert.equal(nextSettingsCategory('version', 'Home'), 'software');
  assert.equal(nextSettingsCategory('software', 'End'), 'version');
  assert.equal(nextSettingsCategory('software', 'Tab'), null);
});

test('search leads to category anchors, preserving existing path-field destinations', () => {
  const results = searchDestinations();
  const first = query => filterSearchItems(results, query)[0].destination;
  assert.deepEqual(first('截图路径'), { kind: 'settings', id: 'settings-paths', field: 'screenshotPath' });
  assert.deepEqual(first('更新日志'), { kind: 'settings', id: 'settings-update' });
  assert.deepEqual(first('法律'), { kind: 'settings', id: 'settings-legal' });
  assert.deepEqual(first('问题反馈'), { kind: 'settings', id: 'settings-support' });
  assert.ok(results.filter(entry => entry.destination.kind === 'settings').every(entry => settingsCategoryForSection(entry.destination.id)));
});
