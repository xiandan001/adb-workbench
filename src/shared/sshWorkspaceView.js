import { sshResult } from './sshWorkspace.js';

function sameRecord(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && sameRecord(a[k], b[k]));
}

// IPC clones all rows. Preserve identities for unchanged siblings so a transfer,
// prompt change or new tab does not repaint every mounted terminal.
function reconcile(previous, incoming, map = item => item) {
  const byId = new Map(previous.map(item => [item.id, item]));
  const rows = incoming.map(item => {
    const old = byId.get(item.id);
    if (!old) return item;
    const next = map(item, old);
    return sameRecord(old, next) ? old : next;
  });
  return rows.length === previous.length && rows.every((item, i) => item === previous[i]) ? previous : rows;
}

// The PTY reader owns byte cursors and the resize channel owns geometry.
// The UI only distinguishes a known empty terminal for AI handoff.
function terminalForDisplay(item, old) {
  return item.title === old.title && item.status === old.status && item.error === old.error &&
    item.exitCode === old.exitCode && item.exitSignal === old.exitSignal &&
    (item.endOffset === 0) === (old.endOffset === 0) && sameRecord(item.shellIntegration, old.shellIntegration)
    ? old : item;
}

export function mergeSshSnapshot(previous, data, displayOnly = false) {
  if (!data || !Array.isArray(data.sessions) || !Array.isArray(data.profiles) || !Array.isArray(data.transfers)
    || data.revision < previous.revision) return previous;
  const sessions = reconcile(previous.sessions, data.sessions, (session, old) => ({
    ...session, terminals: reconcile(old.terminals || [], session.terminals || [], displayOnly ? terminalForDisplay : undefined),
  }));
  const profiles = reconcile(previous.profiles, data.profiles);
  const transfers = reconcile(previous.transfers, data.transfers);
  if ((previous.revision === data.revision || (displayOnly && previous.revision >= 0)) && sessions === previous.sessions && profiles === previous.profiles
    && transfers === previous.transfers && sameRecord(data.fileRevisions, previous.fileRevisions)
    && sameRecord(data.historyRevisions, previous.historyRevisions)) return previous;
  return { ...previous, ...data, sessions, profiles, transfers };
}

// Skipping a repaint must still invalidate older in-flight snapshots.
export function createSshDisplayReceiver(setSnapshot) {
  let revision = -1;
  return data => {
    if (!Number.isSafeInteger(data?.revision) || data.revision < revision ||
        !Array.isArray(data.sessions) || !Array.isArray(data.profiles) || !Array.isArray(data.transfers)) return;
    revision = data.revision;
    setSnapshot(previous => mergeSshSnapshot(previous, data, true));
  };
}

export function createSshSnapshotFeed(api, accept, fail) {
  let active = false, disposed = false, subscribing = false, generation = 0;
  let pending = null, requestedAgain = false;
  const refresh = (explicit = false) => {
    if (disposed || !active || (subscribing && !explicit)) return;
    if (pending) { requestedAgain ||= explicit; return pending; }
    const token = generation;
    pending = (async () => {
      try {
        const result = sshResult(await api.sshSnapshot());
        if (!disposed && token === generation) accept(result);
      } catch (error) { if (!disposed && token === generation) fail(error.message); }
    })().finally(() => {
      pending = null;
      if (requestedAgain) { requestedAgain = false; void refresh(true); }
    });
    return pending;
  };
  return {
    refresh: () => refresh(true), focus: () => refresh(),
    async subscribe(visible) {
      if (disposed) return;
      const token = ++generation;
      active = visible; subscribing = true;
      try {
        const result = sshResult(await api.sshSubscribe({active}));
        if (disposed || token !== generation || !active) return;
        if (Array.isArray(result.sessions)) accept(result);
        else await refresh(true);
      } catch (error) { if (!disposed && token === generation && active) fail(error.message); }
      finally { if (token === generation) subscribing = false; }
    },
    dispose() {
      disposed = true;
      if (active) void api.sshSubscribe({active:false}).catch(() => {});
    },
  };
}

export function workspacePanes(view, focused, filesOpen) {
  const editor = !focused && Boolean(view?.documents?.length && !view.editorHidden);
  const terminal = focused || !view?.terminalHidden;
  return { files: !focused && (filesOpen || (!editor && !terminal)), editor, terminal };
}

// The divider consumes its own track. Match both the stored ratio limits
// and the pixel minimums of the two grid tracks, including on small windows.
export const splitLimits = {
  files: { min:0.18, max:0.45, before:214, after:320 },
  editor: { min:0.25, max:0.75, before:142, after:170 },
};

export function splitPosition(axis, span, requested) {
  const { min, max, before, after } = splitLimits[axis];
  const lower = Math.max(min * span, before);
  const upper = Math.min(max * span, span - after);
  return Math.max(lower, Math.min(requested, upper));
}

export function orderedTerminals(items, order) {
  const byId = new Map(items.map(item => [item.id, item]));
  const result = [];
  for (const id of order) if (byId.has(id)) { result.push(byId.get(id)); byId.delete(id); }
  return [...result, ...byId.values()];
}

export function moveTerminal(ids, source, target) {
  const from = ids.indexOf(source), to = ids.indexOf(target);
  if (from < 0 || to < 0 || from === to) return ids;
  const next = [...ids];
  next.splice(from, 1); next.splice(to, 0, source);
  return next;
}

export function terminalShortcut(event, ids, selected) {
  if (event.isComposing || event.defaultPrevented || event.metaKey || !ids.length) return null;
  if (event.altKey && !event.ctrlKey && !event.shiftKey && /^[1-9]$/.test(event.key)) return ids[Number(event.key)-1] || null;
  if (!event.ctrlKey || event.altKey || event.key !== 'Tab') return null;
  return ids[(ids.indexOf(selected) + (event.shiftKey ? -1 : 1) + ids.length) % ids.length];
}
