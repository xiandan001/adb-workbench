const { tr } = require('./localization.cjs');
const fs = require('fs');
const path = require('path');
const { isHarmonyDevice } = require('./device-platform.cjs');

const LOG_LIMIT_BYTES = 100 * 1024 * 1024;

async function startRecordingLog({ deviceId, videoPath, onState = () => {}, onChunk, deviceRef, isCurrent, recheck, resumeBytes }, {
  spawnAdb = require('./adb-runtime.cjs').spawnAdb, spawnHiLog = require('./harmony-log.cjs').spawnHiLog, maxBytes = LOG_LIMIT_BYTES
} = {}) {
  if (!deviceId || !path.isAbsolute(videoPath) || !/\.(?:mp4|webm)$/i.test(videoPath)) throw new Error(tr("录屏日志参数无效"));
  const file = videoPath.replace(/\.(?:mp4|webm)$/i, '.log');
  const resume = Number.isSafeInteger(resumeBytes) && resumeBytes >= 0;
  const handle = await fs.promises.open(file, resume ? 'r+' : 'wx', 0o600);
  if (resume) {
    try {
      const stat = await handle.stat(), pathStat = await fs.promises.lstat(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== resumeBytes || stat.ino !== pathStat.ino ||
          stat.dev !== pathStat.dev || pathStat.isSymbolicLink()) throw Error(tr('复现会话记录无效或不可读取，原文件已保留。'));
    } catch (error) { await handle.close(); throw error; }
  }
  const writer = handle.createWriteStream({ autoClose: true, ...(resume && {start:resumeBytes}) });
  const result = { path: file, bytes: resume ? resumeBytes : 0, truncated: false, error: '' };
  const notify = () => { try { onState({ ...result }); } catch { /* Recording state reporting must not crash the stream. */ } };
  let child;
  let stopping = false;
  let finished = false;
  let stopPromise;
  let finishResolve;
  const completion = new Promise(resolve => { finishResolve = resolve; });
  const finish = () => { if (!finished) { finished = true; finishResolve({ ...result }); } };
  writer.on('close', finish);
  writer.on('error', error => { result.error = error.message; notify(); child?.kill(); finish(); });
  const fail = error => { result.error = error.message; notify(); if (!writer.destroyed) writer.end(); };
  try {
    // This stream is independent of AI Log Analyzer and never clears device log buffers.
    const binding = deviceRef ? { deviceRef } : {};
    child = isHarmonyDevice(deviceId) ? spawnHiLog(deviceId, { maxLines: 1, ...binding }) : spawnAdb(['-s', deviceId, 'logcat', '-v', 'threadtime', '-T', '1'], binding);
    child.on('error', fail);
    let diagnostic = '';
    child.stderr.on('data', data => { diagnostic = (diagnostic + data.toString()).slice(-2000); });
    let suspended, detached=false;
    const write = data => {
      if (writer.destroyed || writer.writableEnded) return;
      const remaining = maxBytes - result.bytes;
      const piece = data.subarray(0, Math.max(0, remaining));
      if (piece.length) {
        result.bytes += piece.length;
        onChunk?.(piece);
        if (!writer.write(piece)) { child.stdout.pause(); writer.once('drain', () => child.stdout.resume()); }
      }
      if (data.length > remaining && !result.truncated) {
        result.truncated = true;
        notify();
        child.kill();
      }
    };
    const append=data=>{
      if(detached)return;
      if(!isCurrent||isCurrent())return write(data);
      if(!recheck)return;
      // Keep at most the current chunk. Pipe backpressure bounds the rest
      // until the exact same connection has been confirmed again.
      child.stdout.pause();
      suspended=recheck().then(ok=>{
        if(ok&&isCurrent())write(data);
        else detached=true;
      }).catch(fail).finally(()=>{
        suspended=null;
        if(!writer.writableNeedDrain)child.stdout.resume();
      });
    };
    if (resume) append(Buffer.from('\n--- DEVICE CONNECTION GAP ---\n'));
    child.stdout.on('data', append);
    child.on('close', async code => {
      if(suspended)await suspended;
      if (!stopping && !result.truncated) {
        result.error ||= diagnostic.trim() || (code ? tr("日志采集已退出（{0}）", { 0: code }) : tr("日志采集提前结束"));
        notify();
      }
      if (!writer.destroyed && !writer.writableEnded) writer.end();
    });
  } catch (error) {
    fail(error);
    await completion;
    throw error;
  }
  return {
    info: () => ({ ...result }),
    stop() {
      if (stopPromise) return stopPromise;
      stopping = true;
      stopPromise = (async () => {
        if (!finished) child.kill();
        const timer = setTimeout(() => {
          if (!finished) { result.error ||= tr("日志采集停止超时，日志可能不完整"); notify(); child.stdout.destroy(); writer.end(); }
        }, 5000);
        try { return await completion; }
        finally { clearTimeout(timer); }
      })();
      return stopPromise;
    }
  };
}

module.exports = { startRecordingLog, LOG_LIMIT_BYTES };
