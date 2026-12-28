const { workerData, parentPort }=require('node:worker_threads');
const { search }=require('./log-sources-search.cjs');
search(workerData,progress=>parentPort.postMessage({progress}))
  .then(result=>parentPort.postMessage(result),()=>parentPort.postMessage({ok:false}))
  .finally(()=>parentPort.close());
