'use strict';
const path = require('node:path');
const prepareTraceProcessor = require('./prepare-trace-processor.cjs');

// The main process and the unpacked APK worker must resolve the same module
// without relying on the module type of a parent folder outside app.asar.
async function buildIdeShared(outDir) {
  const { build } = await import('vite');
  await build({
    configFile: false, publicDir: false, logLevel: 'warn',
    build: {
      outDir, emptyOutDir: false, target: 'node22', minify: false,
      lib: { entry: path.resolve(__dirname, '../src/shared/deskIde.mjs'),
        formats: ['cjs'], fileName: () => 'desk-ide-shared.cjs' },
    },
  });
}

module.exports = async () => {
  await prepareTraceProcessor();
  await buildIdeShared(path.resolve(__dirname, '../build/generated/desk-ide'));
};
module.exports.buildIdeShared = buildIdeShared;
