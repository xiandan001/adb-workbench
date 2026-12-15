import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { Lexer } from 'marked';
import { hexRows, isMarkdownPath, markdownNodes } from '../src/shared/sshMarkdown.js';

const render = text => renderToStaticMarkup(markdownNodes(Lexer.lex(text, { gfm: true })));

test('SSH Markdown preview follows the active file extension', () => {
  for (const file of ['claude.md','/C:/docs/README.MD','/目录/中文.markdown','file.mdown','file.mkd']) assert.ok(isMarkdownPath(file));
  for (const file of ['foo.md.java','/a.md/README','source.kt','plain',null]) assert.ok(!isMarkdownPath(file));
});

test('SSH Markdown renders headings, emphasis, lists, code and tables from the draft', () => {
  const result = render([
    '# 模块分析', '', '## 概述', '', '**职责**与*说明*', '', '- [x] 已完成', '- [ ] 下一步', '',
    '> 引文', '', '~~~java', 'if (a < 1) {}', '~~~', '', '| 名称 | 说明 |', '| --- | --- |', '| A | 中文 |'
  ].join('\r\n'));
  for (const part of ['<h1>模块分析</h1>', '<h2>概述</h2>', '<strong>职责</strong>', '<em>说明</em>',
    '<ul>', 'type="checkbox"', 'checked=""', '<blockquote>', '<pre><code>if (a &lt; 1) {}</code></pre>', '<table>', '>中文</td>']) {
    assert.ok(result.includes(part), part + ' in ' + result);
  }
});

test('remote Markdown cannot inject HTML, navigate or cause network loads', () => {
  const result = render([
    '<script>alert(1)</script>', '', '<img src="https://invalid.example/test" onerror="alert(1)">', '',
    '[路径](file:///tmp/file) [link](javascript:alert%281%29)', '', '![图片](https://invalid.example/test)',
    '', '<iframe srcdoc="hi"></iframe>'
  ].join('\n'));
  assert.doesNotMatch(result, /<(?:script|img|a|iframe|object|style|svg)\b|<[^>]+(?: href=| src=| onerror=)/i);
  assert.match(result, /&lt;script&gt;/);
  assert.match(result, />路径<\/span>/);
  assert.match(result, />图片<\/span>/);
});

test('SSH Markdown bounds complexity, including deeply nested formatting', () => {
  assert.throws(() => markdownNodes(new Array(12001).fill({ type:'br' })), /limit/);
  let tokens = [{type:'text',text:'x'}];
  for (let i=0; i<50; i++) tokens = [{type:'strong',tokens}];
  assert.throws(() => markdownNodes(tokens), /limit/);
});

test('SSH binary preview uses 16 byte rows with a limited printable column', () => {
  assert.match(hexRows('ca fe ba be 41 42 00'), /^00000000  CA FE BA BE 41 42 00 +\.{4}AB\.$/);
  const lines = hexRows('41 '.repeat(400)).split('\n');
  assert.equal(lines.length,16);
  assert.match(lines.at(-1), /^000000F0  /);
  assert.equal(hexRows(null),'');
});
