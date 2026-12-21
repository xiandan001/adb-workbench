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

  async function read(platform) {
    try {
      const file = filename(platform);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32768) return [];
      const data = JSON.parse(await fs.readFile(file, 'utf8'));
      if (data?.version !== 1 || !localFile(platform, data.filePath)) return [];
      // Existing single-file preferences keep working across upgrades.
      const rows = data.items ?? [{ filePath: data.filePath, usedAt: Math.floor(stat.mtimeMs) }];
      if (!Array.isArray(rows) || rows.length > limit || rows[0]?.filePath !== data.filePath) return [];
      return rows.filter(row => localFile(platform, row?.filePath) && Number.isSafeInteger(row.usedAt) && row.usedAt > 0)
        .map(({ filePath, usedAt }) => ({ id: recentFileId(platform, filePath), platform, filePath, usedAt }));
    } catch { return []; }
  }

  async function all() {
    return (await Promise.all(Object.keys(extensions).map(read))).flat();
  }

  return {
    async latest(platform) {
      return (await read(platform))[0];
    },
    async find(id) {
      if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return null;
      return (await all()).find(row => row.id === id);
    },
    async remember(platform, filePath) {
      if (!localFile(platform, filePath)) return;
      const id = recentFileId(platform, filePath);
      const previous = (await read(platform)).filter(row => row.id !== id);
      const items = [{ filePath, usedAt: Date.now() }, ...previous].slice(0, limit)
        .map(row => ({ filePath: row.filePath, usedAt: row.usedAt }));
      await fs.mkdir(directory, { recursive: true });
      await atomicWriteAsync(filename(platform), JSON.stringify({ version: 1, filePath, items }));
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
