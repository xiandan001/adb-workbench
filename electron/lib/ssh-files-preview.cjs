const { tr } = require('./localization.cjs');
const { decodeText } = require('./ssh-files-policy.cjs');

const ENCODINGS = ['UTF-8', 'UTF-16LE', 'UTF-16BE', 'GB18030'];
// Guess an unmarked legacy encoding or ignore byte padding only on text-like
// paths. The result is always read-only, regardless of its extension.
const TEXT_PATH = /\.(?:java|kt|kts|gradle|groovy|properties|c|cc|cpp|h|hpp|cs|go|rs|rb|py|sh|bat|cmd|ps1|js|jsx|mjs|cjs|ts|tsx|css|vue|html?|xml|sql|ini|cfg|conf|yaml|yml|json|toml|md|markdown|log|txt|csv|diff|patch|dts|dtsi|aidl|smali|mk|bp)$|\/(?:README|Makefile|Dockerfile)$/i;
const isTextPath = path => TEXT_PATH.test(path);

function binaryPreview(base, bytes, reason = tr('无法识别文本编码或文件包含二进制数据，以下仅显示原始字节。')) {
  const sample = bytes.subarray(0, 256);
  const hexPreview = Array.from(sample, b => b.toString(16).padStart(2, '0')).join(' ').toUpperCase();
  return { ...base, kind:'binary', readOnly:true, hasMore:false, reason, hexPreview, previewBytes:sample.length };
}

function byteOrderMark(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'UTF-16LE';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'UTF-16BE';
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'UTF-8';
}

function unmarkedUtf16(bytes) {
  let le = 0, be = 0, pairs = 0;
  for (let i = 0; i + 1 < Math.min(bytes.length, 1024); i += 2) {
    const a = bytes[i], b = bytes[i+1];
    if (!a && !b) break;
    if (!b && a < 128) le++;
    if (!a && b < 128) be++;
    pairs++;
  }
  if (Math.max(le, be) < Math.max(4, pairs / 3)) return;
  if (le > 4 * be) return 'UTF-16LE';
  if (be > 4 * le) return 'UTF-16BE';
}

// Never discard an invalid suffix at EOF. If a page cuts through a character,
// prove the boundary using up to three lookahead bytes before shortening it.
function page(bytes, limit, encoding, offset) {
  const decode = n => decodeText(bytes.subarray(0,n), encoding, offset);
  const length = Math.min(limit, bytes.length);
  const text = decode(length);
  if (text !== null) return {text,length};
  for (let n = length + 1; n <= Math.min(length + 3,bytes.length); n++) {
    const extended = decode(n);
    if (extended === null) continue;
    for (let cut = length - 1; cut > 0 && cut >= length - 3; cut--) {
      const shorter = decode(cut);
      if (shorter !== null) return { text:shorter, length:cut };
    }
    return { text:extended, length:n };
  }
}

function textPreview(base, bytes, limit, preferred) {
  const {offset, size, path} = base;
  const marked = offset === 0 && byteOrderMark(bytes);
  if (preferred != null && (!ENCODINGS.includes(preferred) || (marked && marked !== preferred))) return binaryPreview(base,bytes);
  if (!offset && bytes.length >= 4 && bytes.readUInt32BE(0) === 0xcafebabe) return binaryPreview(base,bytes);
  const source = isTextPath(path);
  const detected = preferred || marked || (source && bytes.includes(0) && unmarkedUtf16(bytes));
  const encodings = detected ? [detected] : source ? ['UTF-8', 'GB18030'] : ['UTF-8'];
  for (const encoding of encodings) {
    if (encoding.startsWith('UTF-16') && offset % 2 !== 0) continue;
    let end = bytes.length;
    // Only a tail proven to reach EOF can be padding. Preserve a real UTF-16
    // character's zero high byte, and never turn an all-zero file into text.
    if (source && offset + end === size) {
      const unit = encoding.startsWith('UTF-16') ? 2 : 1;
      if (end % unit === 0) {
        while (end >= unit && !bytes[end-1] && (unit === 1 || !bytes[end-2])) end -= unit;
      }
    }
    const part = page(bytes.subarray(0,end), limit, encoding, offset);
    if (!part || (end !== bytes.length && !part.text.trim())) continue;
    if (encoding === 'GB18030' && !preferred && !/\p{Script=Han}/u.test(part.text)) continue;
    const paddingBytes = part.length === end ? bytes.length - end : 0;
    const nextOffset = offset + part.length + paddingBytes;
    if (nextOffset === offset && nextOffset < size) return binaryPreview(base,bytes);
    return { ...base, kind:'text', readOnly:true, encoding, text:part.text, nextOffset, hasMore:nextOffset < size,
      ...(paddingBytes && {paddingBytes}) };
  }
  return binaryPreview(base,bytes);
}

module.exports = { textPreview, binaryPreview, isTextPath };
