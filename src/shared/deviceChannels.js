// These are presentation groups over already-authorized rows. Never substitute
// an asset or a preferred channel for an existing operation's deviceRef.
export const UNLINKED_CHANNELS_KEY = 'adb-workbench.unlinked-channels.v1';
const validAsset = key => /^asset:[a-f0-9]{64}$/.test(key);
export const assetNumber = key => validAsset(key) ? key.slice(6,18).toUpperCase() : '';

export function readUnlinked(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage.getItem(UNLINKED_CHANNELS_KEY) || '[]');
    return Array.isArray(saved) ? saved.filter(validAsset) : [];
  } catch { return []; }
}

function liveKey(row) {
  const { proof, transport, status, serverSession, transportId } = row;
  if (transport !== 'adb' || status !== 'device' || !serverSession || !transportId ||
      !proof?.android || !proof.boot || !(proof.usb || ['tcp','usb'].includes(row.connectionType))) return '';
  return [serverSession,proof.boot,proof.android].join('/');
}
function groupBy(rows, keyOf) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(row);
  }
  return groups;
}
const usb = row => row.connectionType==='usb' || row.proof?.usb===true;
const unique = values => new Set(values).size===1;

// Only remember verified groups from this window. The hint is for the card
// layout, never a device proof, a command target or a failover candidate.
export function refreshDeviceGroups(previous, rows, pending) {
  const current = new Map(rows.map(row=>[row.id,row]));
  const groups = [];
  for (const group of previous) {
    const members = group.members.filter(old=>current.has(old.id));
    if (members.length<2 || !members.some(usb)) continue;
    let changed = false;
    const compatible = members.every(old=>{
      const row = current.get(old.id);
      if (row.transport!=='adb' || !['device','unconfirmed'].includes(row.status) ||
          row.connectionType!==old.connectionType || row.endpoint!==old.endpoint) return false;
      const same = row.generation===old.generation && row.transportId===old.transportId && row.serverSession===old.serverSession;
      if (!same) changed = true;
      if (row.proof && ['boot','android','assetKey','version'].some(key=>
        row.proof[key] && old.proof[key] && row.proof[key]!==old.proof[key])) return false;
      return same || pending;
    });
    if (compatible) groups.push({key:group.key,members,changed,retained:true});
  }
  const verified = deviceChannelCards(rows).filter(card=>card.linkState==='linked' || card.linkState==='conflict');
  const replaced = new Set(verified.flatMap(card=>card.channels.map(row=>row.id)));
  return [
    ...groups.filter(group=>!group.members.some(row=>replaced.has(row.id))),
    ...verified.filter(card=>card.linkState==='linked').map(card=>({key:card.assetKey,members:card.channels}))
  ];
}

// The first ADB inventory lists connections, not physical devices. Paint local
// devices immediately; only defer network rows that could still join one of them.
export function initialDeviceRows(rows) {
  const localSessions = new Set(), pendingSessions = new Set();
  const online = row => row.transport==='adb' && row.status==='device' && row.serverSession && row.transportId;
  for (const row of rows) {
    if (!online(row) || row.connectionType==='tcp') continue;
    if (!row.proof) pendingSessions.add(row.serverSession);
    else if (usb(row) && liveKey(row)) localSessions.add(row.serverSession);
  }
  if (!localSessions.size && !pendingSessions.size) return rows;
  const ready = rows.filter(row => {
    if (!online(row) || row.connectionType!=='tcp') return true;
    if (row.proof && !liveKey(row)) return true;
    return !pendingSessions.has(row.serverSession) && (row.proof || !localSessions.has(row.serverSession));
  });
  return ready.length===rows.length ? rows : ready;
}

export function deviceChannelCards(rows,{ names={}, pinnedIds=[], raw=false, unlinked=[], activeId='', preferred={}, groups=[] }={}) {
  const byBoot = groupBy(rows, liveKey);
  const sameSession = groupBy(rows,row=>row.proof?.boot);
  const byAsset = groupBy(rows,row=>row.proof?.assetKey);
  const emitted = new Set();
  const cards = [];
  for (const row of rows) {
    if (emitted.has(row.id)) continue;
    if (!row.proof) { cards.push(row); continue; }
    const key = liveKey(row);
    const candidates = byBoot.get(key) || [row];
    const stable = row.proof.assetKey;
    const bound = byAsset.get(stable) || [];
    const bootPeers = sameSession.get(row.proof.boot) || [row];
    const conflict = !unique(bootPeers.map(peer=>peer.proof.android)) ||
      !unique(candidates.map(peer=>peer.proof.assetKey)) ||
      !unique(candidates.map(peer=>peer.proof.version)) ||
      candidates.filter(usb).length>1 || bound.length>1 && !unique(bound.map(liveKey));
    const assetKey = conflict ? '' : stable || key;
    const separated = unlinked.includes(assetKey);
    const combined = !raw && !conflict && !separated && candidates.some(usb);
    const channels = combined ? [...candidates].sort((a,b)=>Number(usb(b))-Number(usb(a))) : [row];
    for (const channel of channels) emitted.add(channel.id);
    const selected = channels.find(peer=>peer.id===activeId) ||
      channels.find(peer=>peer.id===preferred[assetKey]) || channels[0];
    const profileKey = !separated && !conflict && (stable || (channels.length>1 && channels[0].id)) || selected.id;
    const pinKey = [profileKey,...channels.map(peer=>peer.id)].find(id=>pinnedIds.includes(id));
    cards.push({ ...selected, channels, assetKey, profileKey, pinKey:pinKey || profileKey, assetPinned:Boolean(pinKey),
      assetName:names[profileKey] || channels.map(peer=>names[peer.id]).find(Boolean) || '',
      linkState: conflict ? 'conflict' : separated ? 'unlinked' : !key || (!stable && channels.length===1) ? 'unverified' :
        channels.length>1 ? 'linked' : 'single' });
  }
  if (raw || !groups.some(group=>group.retained)) return cards;
  // Project only the currently eligible rows. While a replacement is being
  // verified, keep the selected endpoint but do not expose a new route to it.
  const singles = new Map(cards.filter(card=>!card.linkState || ['single','unverified'].includes(card.linkState))
    .map(card=>[card.id,card]));
  const replacements = new Map();
  for (const {key,members,changed,retained} of groups) {
    if (!retained || unlinked.includes(key)) continue;
    const peers = members.map(old=>singles.get(old.id)).filter(Boolean);
    if (peers.length<2) continue;
    const selected = peers.find(peer=>peer.id===activeId) || peers.find(peer=>peer.id===preferred[key]) || peers[0];
    const checking = changed || peers.some(peer=>peer.status!=='device');
    const profileKey = validAsset(key) ? key : peers[0].id;
    const pinKey = [profileKey,...peers.map(peer=>peer.id)].find(id=>pinnedIds.includes(id));
    const card = checking ? {...selected,channels:peers,linkState:'checking'} :
      {...selected,channels:peers,linkState:'linked',assetKey:key,profileKey,pinKey:pinKey || profileKey,
        assetPinned:Boolean(pinKey),assetName:names[profileKey] || peers.map(peer=>names[peer.id]).find(Boolean) || ''};
    for (const peer of peers) replacements.set(peer.id,card);
  }
  return [...new Set(cards.map(card=>replacements.get(card.id) || card))];
}

export function nextLinkedChannel(id, previous, rows, unlinked) {
  const card = deviceChannelCards(previous,{activeId:id,unlinked}).find(item=>item.id===id);
  if (card?.linkState!=='linked') return '';
  for (const old of card.channels) {
    if (old.id===id) continue;
    const peer = rows.find(item=>item.id===old.id);
    if (peer && peer.generation===old.generation && peer.transportId===old.transportId &&
        peer.proof?.assetKey===old.proof.assetKey && liveKey(peer)===liveKey(old)) return peer.id;
  }
  return '';
}

// Call after both the free/VIP history slice and text filtering. Broader
// matches or inferred links for legacy entries would expose hidden endpoints.
export function historyGroups(matches,unlinked=[]) {
  const groups = new Map();
  for (const row of matches) {
    const key = row.item.assetKey;
    const id = validAsset(key) && !unlinked.includes(key) ? key : row;
    if (!groups.has(id)) groups.set(id,[]);
    groups.get(id).push(row);
  }
  return [...groups.values()];
}
