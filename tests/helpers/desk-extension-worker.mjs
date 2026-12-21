import { parentPort } from 'node:worker_threads';
globalThis.postMessage=data=>parentPort.postMessage(data);
await import('../../src/shared/deskExtensionWorker.js');
parentPort.once('message',data=>globalThis.onmessage({data}));
