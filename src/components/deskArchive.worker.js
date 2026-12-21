import { openArchive, archiveIndex, previewPayload } from '../shared/studioArchive.js';

let archive;
self.onmessage=async({data})=>{
  try{
    if(data.items)archive=archiveIndex(data.items);
    if(data.bytes){
      const bytes=data.bytes;
      self.postMessage(previewPayload(data.item.name,data.item.category,new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)));
      return;
    }
    if(data.file)archive=await openArchive(data.file);
    if(data.id!==undefined)self.postMessage(await archive.read(data.id));
    else self.postMessage(archive.search(data.query,data.start));
  }catch{
    self.postMessage({error:data.file?'directory':'entry'});
  }
};
