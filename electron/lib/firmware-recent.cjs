const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { atomicWriteAsync } = require('./ai-workspace-store-async.cjs');
const { acceptedFlashProfiles } = require('./firmware-direct-profiles.cjs');

const extensions = { rk: '.img', mtk: '.xml' };
const limit = 6;
const lower = value => typeof value === 'string' ? value.trim().toLowerCase() : '';

// Stable lookup key only. Neither the key nor a history row is a flash receipt.
function recentFileId(platform, filePath) {
  return createHash('sha256').update(JSON.stringify([platform, path.normalize(filePath).toLowerCase()])).digest('hex');
}

function localFile(platform, filePath) {
  if (typeof filePath !== 'string' || filePath.length > 1024 || !path.isAbsolute(filePath) ||
      /^[\\/]{2}/.test(filePath) || path.extname(filePath).toLowerCase() !== extensions[platform]) return false;
  const parts = filePath.slice(path.parse(filePath).root.length).split(/[\\/]/);
  return parts.every(part => part && !/[:*?"<>|\x00-\x1f]|[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part));
}

function recommendation(profiles, platform, checked, hints) {
  const compatible = profiles.filter(row => row.platform === platform && row.chip && row.chip === checked.chip &&
    (!row.project || row.project === checked.project));
  const boards = new Set(compatible.map(row => row.board));
  if (boards.size !== 1 || !compatible[0].board) return { board: '', match: '' };
  const board = compatible[0].board;
  const target = lower(hints?.board), chip = lower(hints?.chip);
  const boardMatches = row => target === lower(row.board) || target === lower(row.product);
  const chipMatches = (row, value) => value === lower(row.chip) || value === lower(row.boardPlatform);
  if (target && compatible.some(row => boardMatches(row) && (!chip || chipMatches(row, chip)))) {
    return { board, match: 'board' };
  }
  // Some devices expose the exact SoC name as their model. Never infer from substrings.
  const modelChip = target && !chip && !profiles.some(boardMatches) ? target : '';
  const exactChip = target ? modelChip : chip;
  return { board, match: exactChip && compatible.some(row => chipMatches(row, exactChip)) ? 'chip' : '' };
}

function recentFirmwareFiles(directory, preflight, profiles = acceptedFlashProfiles) {
  const filename = platform => path.join(directory, 'firmware-recent-file.' + platform + '.v1.json');

  const empty = { items: [], restore: false };
  async function read(platform, strict = false) {
    try {
      const file = filename(platform);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32768) return empty;
      const data = JSON.parse(await fs.readFile(file, 'utf8'));
      if (data?.version !== 1 || !localFile(platform, data.filePath)) return empty;
      // Existing single-file preferences keep working across upgrades.
      const rows = data.items ?? [{ filePath: data.filePath, usedAt: Math.floor(stat.mtimeMs) }];
      if (!Array.isArray(rows) || rows.length > limit || rows[0]?.filePath !== data.filePath) return empty;
      const items = rows.filter(row => localFile(platform, row?.filePath) && Number.isSafeInteger(row.usedAt) && row.usedAt > 0)
        .map(({ filePath, usedAt }) => ({ id: recentFileId(platform, filePath), platform, filePath, usedAt }));
      return { items, restore: data.restore !== false };
    } catch (error) {
      if (strict && error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      return empty;
    }
  }

  async function all() {
    return (await Promise.all(Object.keys(extensions).map(platform => read(platform)))).flatMap(data => data.items);
  }

  async function save(platform, rows, restore) {
    const items = rows.map(({ filePath, usedAt }) => ({ filePath, usedAt }));
    const data = { version: 1, filePath: items[0]?.filePath, items, ...(!restore && { restore: false }) };
    await fs.mkdir(directory, { recursive: true });
    await atomicWriteAsync(filename(platform), JSON.stringify(data));
  }

  return {
    async latest(platform) {
      const { items, restore } = await read(platform);
      return restore ? items[0] : undefined;
    },
    async find(id) {
      if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return null;
      return (await all()).find(row => row.id === id);
    },
    async remember(platform, filePath) {
      if (!localFile(platform, filePath)) return;
      const id = recentFileId(platform, filePath);
      const previous = (await read(platform)).items.filter(row => row.id !== id);
      await save(platform, [{ filePath, usedAt: Date.now() }, ...previous].slice(0, limit), true);
    },
    async clearAll(current) {
      // Forget both MRU lists, not the in-memory selection or its flash receipt.
      const platforms = Object.keys(extensions);
      const lists = await Promise.all(platforms.map(platform => read(platform, true)));
      for (const [index, platform] of platforms.entries()) {
        if (!current()) return { ok: false, cancelled: true };
        if (lists[index].items.length) await save(platform, [], false);
      }
      return { ok: true };
    },
    async clear(ids, current, onRemoved, { invalidOnly }) {
      if (!Array.isArray(ids) || !ids.length || ids.length > 2 * limit ||
        ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))) {
        return { ok: false, code: 'invalid-request' };
      }
      const removed = [];
      for (const platform of Object.keys(extensions)) {
        const { items: rows, restore } = await read(platform, true);
        const targets = [];
        for (const row of rows) {
          if (!ids.includes(row.id)) continue;
          if (invalidOnly) {
            const checked = await preflight(platform, row.filePath, { requireCanonical: true });
            if (checked.ok) continue;
          }
          targets.push(row);
        }
        if (!targets.length) continue;
        if (!current()) return { ok: false, cancelled: true };
        const remaining = rows.filter(row => !targets.includes(row));
        // Do not restore an older package automatically when the last choice is cleared.
        await save(platform, remaining, restore && remaining[0] === rows[0]);
        targets.forEach(onRemoved);
        removed.push(...targets.map(row => row.id));
        if (removed.length === ids.length) break;
      }
      return { ok: true, removed };
    },
    async list(hints) {
      const items = await Promise.all((await all()).map(async row => {
        const { platform, filePath } = row;
        const checked = await preflight(platform, filePath, { requireCanonical: true });
        return { ...row, fileName: path.basename(filePath), available: checked.ok === true,
          chip: checked.chip || '', project: checked.project || '', sizeBytes: checked.sizeBytes || 0,
          ...(checked.ok ? recommendation(profiles, platform, checked, hints) : { board: '', match: '' }) };
      }));
      const rank = item => item.match === 'board' ? 2 : item.match === 'chip' ? 1 : 0;
      return items.sort((a, b) => rank(b) - rank(a) || b.usedAt - a.usedAt);
    },
  };
}

module.exports = { recentFirmwareFiles, recentFileId };
