import { createElement as element } from 'react';

export function isMarkdownPath(path) {
  return /\.(?:md|markdown|mdown|mkd)$/i.test(path || '');
}

// Render a fixed vocabulary, never HTML supplied by the remote host. URLs are
// display-only: even a Markdown image cannot make the desktop contact a server.
export function markdownNodes(tokens) {
  let budget = 12000;
  const visit = (rows, depth = 0) => {
    if (depth > 40 || !Array.isArray(rows) || rows.length > budget) throw Error('Markdown complexity limit');
    budget -= rows.length;
    return rows.map((token, key) => {
      const inner = () => token.tokens ? visit(token.tokens, depth + 1) : token.text;
      const tag = (type, props) => element(type, { key, ...props }, inner());
      switch (token.type) {
        case 'space': case 'def': return null;
        case 'heading': return tag('h' + Math.min(6, Math.max(1,token.depth)));
        case 'paragraph': return tag('p');
        case 'strong': case 'em': case 'del': case 'blockquote': return tag(token.type);
        case 'br': case 'hr': return element(token.type, {key});
        case 'codespan': return element('code',{key},token.text);
        case 'code': return element('pre',{key},element('code',null,token.text));
        case 'html': return element('code',{key},token.raw);
        case 'text': case 'escape': return inner();
        case 'link': return tag('span',{className:'ssh-md-link',title:token.href});
        case 'image': return element('span',{key,className:'ssh-md-image',title:token.href},token.text || token.raw);
        case 'checkbox': return element('input',{key,type:'checkbox',checked:!!token.checked,disabled:true,readOnly:true});
        case 'list': return element(token.ordered ? 'ol' : 'ul',{key,start:token.ordered ? token.start : undefined},visit(token.items,depth+1));
        case 'list_item': return tag('li', {className:token.task ? 'ssh-md-task' : undefined});
        case 'table': {
          if ((token.rows.length+1)*token.header.length > budget) throw Error('Markdown table limit');
          const cells = (type,row) => row.map((cell,i) => element(type,{key:i,style:{textAlign:cell.align || 'left'}},visit(cell.tokens,depth+1)));
          return element('div',{key,className:'ssh-md-table'},element('table',null,
            element('thead',null,element('tr',null,cells('th',token.header))),
            element('tbody',null,token.rows.map((row,i)=>element('tr',{key:i},cells('td',row))))));
        }
        default: return token.raw || '';
      }
    });
  };
  return visit(tokens);
}

export function hexRows(hex) {
  const values = typeof hex === 'string' ? hex.slice(0, 768).match(/[a-f\d]{2}/ig) || [] : [];
  const rows = [];
  for (let offset = 0; offset < Math.min(values.length, 256); offset += 16) {
    const bytes = values.slice(offset, offset + 16);
    const chars = bytes.map(value => {
      const code = parseInt(value, 16);
      return code >= 32 && code < 127 ? String.fromCharCode(code) : '.';
    });
    rows.push(offset.toString(16).toUpperCase().padStart(8, '0') + '  ' + bytes.join(' ').toUpperCase().padEnd(47) + '  ' + chars.join(''));
  }
  return rows.join('\n');
}
