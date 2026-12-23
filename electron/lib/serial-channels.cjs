// Supplementary tabs use the same controller as the main workspace. They
// never participate in the task engine's primary serial transport.
const { tr } = require('./localization.cjs');

const MAX_CHANNELS = 5;
function validChannelId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(value);
}

function registerSerialChannels(ipc, { getOwner, create, primary }) {
  const extras = new Map();
  let disposed = false;
  let watched;
  const denied = () => ({ success:false, error:tr('请在主窗口操作串口') });

  async function close(slot) {
    if (!slot) return { success:true };
    if (slot.closing) return slot.closing;
    slot.closing = (async () => {
      try {
        await slot.manager.dispose();
        slot.controller.releaseSubscriber();
        extras.delete(slot.id);
        return { success:true };
      } catch (error) {
        slot.closing = null;
        return { success:false, error:error.message };
      }
    })();
    return slot.closing;
  }

  const release = () => {
    for (const slot of extras.values()) void close(slot);
  };
  function watch(contents) {
    if (contents === watched) return;
    if (watched) {
      release();
      watched.off('did-start-loading',release);
      watched.off('render-process-gone',release);
      watched.off('destroyed',release);
    }
    watched = contents;
    contents.on('did-start-loading',release);
    contents.on('render-process-gone',release);
    contents.once('destroyed',release);
  }

  ipc.handle('serial:extra', async (event, request) => {
    const {channelId,action,args} = request || {};
    const owner = getOwner();
    if (disposed || !owner || owner.isDestroyed() || owner.webContents !== event.sender || !event.senderFrame ||
        owner.webContents.mainFrame !== event.senderFrame || !validChannelId(channelId) ||
        typeof action !== 'string' || args?.taskTarget) return denied();
    watch(event.sender);
    let slot = extras.get(channelId);
    if (action === 'close') return close(slot);
    if (!slot) {
      if (action === 'list') return primary.list(event, args);
      if (action === 'subscribe' && args?.active === false) return {success:true};
      if (!['subscribe','snapshot','connect','connection-status-subscribe'].includes(action)) return denied();
      if (extras.size >= MAX_CHANNELS) return { success:false, error:tr('串口工作区无效') };
      const handlers = new Map();
      slot = { id:channelId, handlers, ...create(channelId) };
      slot.controller.register({handle:(name,fn) => handlers.set(name,fn)});
      extras.set(channelId,slot);
    }
    const invoke = slot.handlers.get('serial:' + action);
    if (!invoke || slot.closing) return denied();
    const result = await invoke(event,args);
    return extras.get(channelId) === slot && !slot.closing ? result : denied();
  });

  return {
    all: () => [...extras.values()],
    async dispose() {
      disposed = true;
      const results = await Promise.all(Array.from(extras.values(),close));
      const failure = results.find(result=>!result.success);
      if (failure) throw Error(failure.error);
    }
  };
}
module.exports = { registerSerialChannels, validChannelId, MAX_CHANNELS };
