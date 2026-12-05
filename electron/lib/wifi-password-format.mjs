const utf8 = new TextEncoder();
const control = /[\u0000-\u001f\u007f-\u009f]/;

// cmd wifi accepts a passphrase rather than an unquoted, 64-digit raw PSK.
export function validPassword(security, password) {
  if (security === 'open') return password === undefined || password === '';
  if (typeof password !== 'string' || password.length > 63 || control.test(password) || !password.isWellFormed()) return false;
  const bytes = utf8.encode(password).length;
  return bytes >= (security === 'wpa3' ? 1 : 8) && bytes <= 63;
}
