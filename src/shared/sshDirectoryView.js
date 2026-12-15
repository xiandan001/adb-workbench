import { tr } from './i18n.js';
import { remoteChild, remoteParent, sshResult } from './sshWorkspace.js';

const comparator = new Intl.Collator(undefined, { numeric: true });
const orders = new WeakMap();
const prepared = new WeakMap();
export const DIRECTORY_ROW_HEIGHT = 32;
const MAX_ENTRIES = 10000;
const LEVEL_WIDTH = 16;
export const directoryIndent = depth => 8 + depth * LEVEL_WIDTH;

// Keep the parent chevron and the start of the child's name visible. Long
// names can be scrolled manually without jumping to the end of the row.
export function revealDirectoryLevel(scrollLeft, width, depth) {
  const indent = directoryIndent(depth);
  const start = Math.max(0, indent - LEVEL_WIDTH - 8);
  return Math.min(start, Math.max(scrollLeft, indent + 172 - width));
}

export function directoryOrder(entries, sort) {
  let cache = orders.get(entries);
  if (!cache) { cache = new Map(); orders.set(entries, cache); }
  if (!cache.has(sort)) {
    cache.set(sort, [...entries].sort((a, b) => {
      const folders = Number(b.type === 'directory') - Number(a.type === 'directory');
      const difference = sort === 'name' ? 0 : (b[sort] || 0) - (a[sort] || 0);
      return folders || difference || comparator.compare(a.name, b.name);
    }));
  }
  return cache.get(sort);
}

// The main process has already enumerated a bounded directory. Only the first
// cursor request hits the server; all remaining pages use that same snapshot.
export async function collectDirectory(sessionId, directory, read, current, onFirst) {
  const seen = new Set(), entries = [];
  let cursor, path;
  while (current()) {
    const args = { sessionId, path: directory, limit: 500, ...(cursor && {cursor}) };
    const page = sshResult(await read(args), tr('无法读取远端目录'));
    if (!current()) return null;
    if (page.sessionId !== sessionId) throw new Error(tr('目录所属 SSH 会话不匹配'));
    if (typeof page.path !== 'string' || !page.path.startsWith('/') || path && page.path !== path ||
        !Array.isArray(page.entries) || entries.length + page.entries.length > MAX_ENTRIES ||
        page.cursor && (seen.has(page.cursor) || !page.entries.length) || page.truncated && !page.cursor) {
      throw new Error(tr('目录项目过多或服务器目录数据无效'));
    }
    if (!cursor && page.cursor) onFirst(page);
    path = page.path;
    entries.push(...page.entries);
    cursor = page.cursor;
    if (!cursor) return { path, entries };
    seen.add(cursor);
  }
  return null;
}

export function freshDirectory(node, refreshKey, now = Date.now()) {
  return Boolean(node?.loaded && !node.error && node.refreshKey === refreshKey && now - node.at < 30000);
}

// Keep the visible tree in place while a new root listing arrives. A removed
// folder (or one replaced by a symlink) invalidates every cached descendant.
export function reconcileDirectoryTree(root, entry, previous) {
  const next = { [root]:entry };
  const pending = [root];
  for (const path of pending) {
    for (const item of next[path].entries || []) {
      if (item.type !== 'directory') continue;
      const child = remoteChild(path, item.name);
      if (!previous[child]) continue;
      next[child] = previous[child];
      pending.push(child);
    }
  }
  return next;
}

// Listing arrays are immutable snapshots. Reuse one set of row objects per
// directory instead of rebuilding thousands of paths for every toggle/key.
function preparedRows(entries, directory, depth, sort) {
  const cached = prepared.get(entries);
  if (cached?.directory === directory && cached.depth === depth && cached.sort === sort) return cached.rows;
  const rows = directoryOrder(entries,sort).map(item=>({
    ...item, path:remoteChild(directory,item.name), parent:directory, depth
  }));
  prepared.set(entries,{directory,depth,sort,rows});
  return rows;
}

export function directoryRows(root, nodes, expanded, sort, showHidden, query) {
  const needle = query.trim().toLowerCase();
  const rows = [];
  function add(directory, depth) {
    const node = nodes[directory];
    if (!node) return;
    const before = rows.length;
    for (const item of preparedRows(node.entries || [], directory, depth, sort)) {
      if ((!showHidden && item.name.startsWith('.')) || (needle && !item.name.toLowerCase().includes(needle))) continue;
      const path = item.path;
      rows.push(item);
      if (!needle && item.type === 'directory' && expanded[path]) {
        if (depth < 24) add(path, depth + 1);
        else rows.push({ path, depth: depth+1, hint: 'limit' });
      }
    }
    if (node.loading) rows.push({ path:directory, depth, hint:'loading' });
    else if (!node.error && before===rows.length && node.loaded) {
      rows.push({ path:directory, depth, hint:needle?'no-match':node.entries.length?'hidden':'empty' });
    }
  }
  if (root) add(root,0);
  return rows;
}

export function windowRange(length, offset, height) {
  const count = Math.ceil(height/DIRECTORY_ROW_HEIGHT)+12;
  const start = Math.min(Math.max(0, Math.floor(offset/DIRECTORY_ROW_HEIGHT)-6), Math.max(0,length-count));
  return { start, end:Math.min(length,start+count) };
}

export function pathSegments(path) {
  const parts=[{name:'/',path:'/'}];
  for (const name of path.split('/').filter(Boolean)) parts.push({name,path:remoteChild(parts.at(-1).path,name)});
  return parts;
}

// Range selection stays in one folder: transferring both a folder and one
// of its descendants would select the descendant twice.
export function scopedSelection(rows, previous, anchor, item, event) {
  const toggle = event.ctrlKey || event.metaKey;
  if ((!toggle && !event.shiftKey) || item.type === 'symlink') return [item.path];
  const parent = item.parent ?? remoteParent(item.path);
  const siblings = rows.filter(row => !row.hint && row.type !== 'symlink' && (row.parent ?? remoteParent(row.path))===parent);
  const existing = new Set(previous);
  const result = new Set(siblings.filter(row => existing.has(row.path)).map(row => row.path));
  const from = siblings.findIndex(row=>row.path===anchor);
  if (event.shiftKey && from >= 0) {
    const to=siblings.findIndex(row=>row.path===item.path);
    if (!toggle) result.clear();
    for (const row of siblings.slice(Math.min(from,to), Math.max(from,to)+1)) result.add(row.path);
  } else if (result.has(item.path)) result.delete(item.path);
  else result.add(item.path);
  return [...result];
}
