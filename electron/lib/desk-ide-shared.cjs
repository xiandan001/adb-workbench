'use strict';
const path = require('node:path');
// The main process runs in app.asar, and the library worker in app.asar.unpacked.
const root = path.resolve(__dirname, '../..');
module.exports = /^app\.asar(?:\.unpacked)?$/.test(path.basename(root))
  ? require(path.join(path.dirname(root), 'desk-ide-shared.cjs'))
  : require('../../src/shared/deskIde.mjs');
