import {createTrack,channelReader} from '../shared/playbackTracks.js';

const sources=new Map();
let clock,trace,position=0;
function update(){
  const tracks=Array.from(sources.values(),source=>source.track.at(position));
  if(trace)tracks.push(trace.at(position));
  self.postMessage({tracks,position,uncertain:clock.uncertain});
}
self.onmessage=({data})=>{
  if(data.clock)clock=data.clock;
  if(data.file){
    const {file}=data;
    if(!sources.has(file.name))sources.set(file.name,channelReader(file,clock));
    const reader=sources.get(file.name);
    if(data.bytes)reader.feed(data.bytes,data.complete);
    else reader.track.gap();
  }
  if(data.clear)trace=undefined;
  if(data.trace){
    if(!trace)trace=createTrack('trace','Perfetto');
    for(const item of data.trace){
      const ms=item.startMs+data.offset;
      if(ms>clock.length||ms+item.durationMs<0)continue;
      trace.add(ms,[item.kind,item.durationMs+' ms',item.pid?'PID '+item.pid:'',item.thread,item.offset+' B'].filter(Boolean).join(' · '),item.durationMs);
    }
    if(data.partial)trace.gap();
  }
  if(data.position!==undefined)position=data.position;
  if(!data.file||data.complete)update();
};
