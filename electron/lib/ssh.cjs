const { tr } = require('./localization.cjs');
const { StringDecoder } = require('node:string_decoder');
const { createSshProfileStore } = require('./ssh-profiles.cjs');
const { createSshController } = require('./ssh-controller.cjs');
const { createSshCommandHistory } = require('./ssh-command-history.cjs');
const { ask } = require('./app-message-dialog.cjs');

let controller;
let analysisSessions;
function register(ipcMain, activities) {
  const { app, dialog, safeStorage, shell } = require('electron');
  const { Client } = require('ssh2');
  const ctx = require('./app-context.cjs');
  const { createSshSessionService } = require('./ssh-session.cjs');
  const { createSshFiles } = require('./ssh-files.cjs');
  const getOwner = () => ctx.getMainWindow();
  const encryptedStorage = { directory: app.getPath('userData'),
    canEncrypt: () => safeStorage.isEncryptionAvailable() && (!safeStorage.getSelectedStorageBackend || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
    encrypt: value => safeStorage.encryptString(value), decrypt: value => safeStorage.decryptString(value) };
  const profiles = createSshProfileStore(encryptedStorage);
  const history = createSshCommandHistory(encryptedStorage);
  const sessions = createSshSessionService({ createClient: () => new Client(), resolveProfile: args => args.config,
    shouldRememberCommands: identity => {
      try { return !history.list(identity).paused; } catch { return false; }
    },
    verifyHostKey: challenge => profiles.verifyHostKey(challenge, async () => {
      const result = await ask({ type: 'warning', title: tr("首次连接：核对 SSH 主机指纹"),
        message: `${challenge.username}@${challenge.host}:${challenge.port}`,
        detail: tr("此主机尚未被信任，请与服务器管理员核对以下指纹。\n\n{0}\n{1}\n\n确认后会将指纹保存在本机；以后指纹变化将拒绝连接。", { 0: challenge.keyType, 1: challenge.fingerprint }),
        buttons: [tr("取消连接"), tr("指纹正确，信任并连接")], defaultId: 0, cancelId: 0, noLink: true });
      return result.response === 1 && !challenge.signal?.aborted;
    }), onChange: () => controller?.publish(), onOutput: source => controller?.outputReady(source),
    onShellCommand: event => { void controller?.recordShellCommand(event); } });
  analysisSessions = sessions;
  const watchedFileSessions = new Set();
  const files = createSshFiles({ getSftp: id => {
    const context = sessions.getSessionContext(id);
    if (!watchedFileSessions.has(id)) {
      watchedFileSessions.add(id);
      context.signal.addEventListener('abort', () => { files.disposeSession(id); watchedFileSessions.delete(id); }, { once: true });
    }
    return sessions.getSftp(id);
  }, assertSession: id => sessions.getSessionContext(id).assertCurrent(),
    onChange: event => {
      controller?.publish(event);
      if (event.type === 'transfer') activities?.transfer(event.transfer, files);
    } });
  controller = createSshController({ sessions, files, profiles, history, getOwner,
    openLocalDirectory: directory => shell.openPath(directory),
    dialogs: { ask, open: options => dialog.showOpenDialog(getOwner(), options) },
    onPublish: (snapshot, owner) => owner.webContents.send('ssh:changed', snapshot),
    onConnectionStatus: (status, owner) => owner.webContents.send('ssh:connection-status', status) });
  controller.register(ipcMain);
}
module.exports = {
  register,
  getAnalysisSources: () => (analysisSessions?.snapshot().sessions || []).flatMap(session => session.terminals
    .filter(terminal => terminal.endOffset > terminal.startOffset)
    .map(terminal => ({ sessionId: session.id, terminalId: terminal.id, name: session.name, host: session.host,
      title: terminal.title, startOffset: terminal.startOffset, endOffset: terminal.endOffset }))),
  readAnalysisTerminal: item => {
    // Narrow read-only adapter: never expose profiles, credentials or write handles.
    const result = analysisSessions.terminalRead({ sessionId: item.sessionId, terminalId: item.terminalId,
      offset: Math.max(item.startOffset, item.endOffset - 8192) });
    const bytes = Buffer.from(result.hex, 'hex');
    let start = 0;
    while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++;
    // A snapshot can begin or end inside an in-flight UTF-8 character. Do not
    // fabricate replacement glyphs; omit only those incomplete boundary bytes.
    const text = new StringDecoder('utf8').write(bytes.subarray(start));
    return { text, truncated: item.endOffset > 8192 || result.truncated || Buffer.byteLength(text) < bytes.length };
  },
  needsQuitConfirmation: () => controller?.needsQuitConfirmation() || false,
  confirmQuit: ask => controller?.confirmQuit(ask) ?? true,
  reserveForMigration: () => controller?.reserveForMigration() || (() => {}),
  cleanup: async () => controller?.dispose()
};
