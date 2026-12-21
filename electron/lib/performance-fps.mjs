// Older captures stored the target or display refresh rate in fps even without frames.
export function measuredFps(sample) {
  if (sample?.state && sample.state !== 'active') return null;
  if (sample?.frames != null && !(sample.frames > 0)) return null;
  return Number.isFinite(sample?.fps) && sample.fps > 0 ? sample.fps : null;
}

export function displayRefreshRate(surface) {
  const value = surface?.refreshRate ?? (surface?.state === 'refresh_rate' ? surface.fps : null);
  return Number.isFinite(value) && value > 0 ? value : null;
}

// A frame interval in framestats is a target, not a count of frames rendered.
function targetRate(text) {
  const lines = text.split(/\r?\n/);
  const header = lines.findIndex(line => line.trimStart().startsWith('Flags,') && line.includes('IntendedVsync'));
  if (header < 0) return null;
  const index = lines[header].split(',').indexOf('FrameInterval');
  if (index < 0) return null;
  const periods = [];
  for (const line of lines.slice(header + 1)) {
    if (line.includes('---PROFILEDATA---')) break;
    const fields = line.split(',');
    const period = Number(fields[index]);
    if (Number(fields[0]) === 0 && Number.isFinite(period) && period > 0) periods.push(period);
  }
  if (!periods.length) return null;
  periods.sort((a, b) => a - b);
  return Number((1e9 / periods[Math.floor(periods.length / 2)]).toFixed(1));
}

export function measureForeground(counters, key, scope, text, at = performance.now()) {
  const totalFrames = Number(text.match(/Total frames rendered:\s*(\d+)/i)?.[1]);
  const janky = text.match(/Janky frames:\s*(\d+)/i);
  const jankyFrames = janky ? Number(janky[1]) : null;
  const pid = text.match(/Graphics info for pid (\d+)/i)?.[1];
  const since = text.match(/Stats since:\s*(\d+)/i)?.[1];
  const previous = counters.get(key);
  const valid = Number.isSafeInteger(totalFrames);
  if (valid) counters.set(key, { scope, pid, since, totalFrames, at });
  else counters.delete(key);
  const continuous = valid && previous && previous.scope === scope && previous.pid === pid &&
    previous.since === since && totalFrames >= previous.totalFrames && at > previous.at;
  const frames = continuous ? totalFrames - previous.totalFrames : 0;
  const elapsedMs = continuous ? at - previous.at : null;
  const fps = frames ? Number((frames * 1000 / elapsedMs).toFixed(1)) : null;
  return {
    fps, rawFps: fps, targetFps: targetRate(text), frames, elapsedMs,
    state: !valid ? 'unavailable' : !continuous ? 'initial' : frames ? 'active' : 'idle',
    totalFrames: valid ? totalFrames : null, jankyFrames,
    jankPercent: valid && totalFrames && jankyFrames != null ? Number((jankyFrames / totalFrames * 100).toFixed(1)) : null
  };
}
