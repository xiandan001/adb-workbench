// Hash locally, before IPC. A station template never carries local board data.
export async function boardLabel(input) {
  const value=String(input || '').trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._-]{5,79}$/.test(value) ||
    /^(?:UNKNOWN|UNDEFINED|DEFAULT|0123456789ABCDEF|1234567890|COM\d+|(?:\d+\.){3}\d+|(.)\1+)$/.test(value)) return null;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('station-board:v1:'+value));
  return { digest:Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join(''),suffix:value.slice(-3) };
}
