import {H,W,maskPixels,staticLight} from '../../electron/lib/physical-display.mjs';

export function releaseStream(stream) {
  for(const track of stream?.getTracks?.() || []) track.stop();
}

// No camera request before both the local consent and the main-process
// station check. Late device grants arriving after cancellation are released.
export function createDisplaySampler({api,selection,canvases,changed,failed,media=navigator.mediaDevices}) {
  const streams=new Map();
  let token,closed=false,timer,calibrated=false,calibrating=false,latest;
  const sources=selection.sources;
  async function send(action,args={}) {
    const response=await api.flightDisplay({action,token,...args});
    if(!response?.ok) throw Error('unavailable');
    return response;
  }
  async function stop(){
    closed=true;clearTimeout(timer);
    streams.forEach(({video,stream})=>{releaseStream(stream);video.srcObject=null;});
    streams.clear();
    for(const key of sources)canvases[key]?.getContext('2d').clearRect(0,0,W,H);
    if(token){const previous=token;token=null;await api.flightDisplay({action:'stop',token:previous}).catch(()=>{});}
  }
  async function streamFor(key) {
    const id=selection.inputs[key];
    const stream=await media.getUserMedia({video:{...(id && {deviceId:{exact:id}}),width:{ideal:640},height:{ideal:360}},audio:false});
    if(closed){releaseStream(stream);return;}
    const video=document.createElement('video');
    video.muted=true;video.playsInline=true;
    streams.set(key,{video,stream});
    video.srcObject=stream;
    await video.play();
  }
  function paint(key,input) {
    if(closed || !canvases[key])throw Error('unavailable');
    const settings=selection.settings[key],canvas=document.createElement('canvas');
    canvas.width=W;canvas.height=H;
    const context=canvas.getContext('2d',{willReadFrequently:true});
    context.save();
    context.translate(W/2,H/2);context.rotate(settings.rotation*Math.PI/180);
    const [width,height]=settings.rotation%180 ? [H,W] : [W,H];
    context.drawImage(input,-width/2,-height/2,width,height);
    context.restore();
    const image=context.getImageData(0,0,W,H),pixels=new Uint8Array(W*H),gain=2**settings.exposure;
    for(let i=0;i<pixels.length;i++){
      const offset=i*4;
      pixels[i]=Math.min(255,Math.round(gain*(image.data[offset]*.299+image.data[offset+1]*.587+image.data[offset+2]*.114)));
    }
    const masked=maskPixels(pixels,settings);
    for(let i=0;i<masked.length;i++)image.data.fill(masked[i],i*4,i*4+3);
    canvases[key].getContext('2d').putImageData(image,0,0);
    return {pixels:masked,reference:staticLight(pixels),at:Date.now()};
  }
  async function read(key) {
    if(key==='screen'){
      const started=Date.now();
      const {bytes}=await send('screen');
      const image=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
      try{return {...paint(key,image),at:Math.round((started+Date.now())/2)};}
      finally{image.close();}
    }
    const item=streams.get(key),track=item.stream.getVideoTracks()[0],video=item.video;
    if(!track || track.readyState!=='live' || track.muted || video.readyState<2 || video.currentTime===item.lastTime) {
      canvases[key].getContext('2d').clearRect(0,0,W,H);
      return {at:Date.now(),signal:false};
    }
    item.lastTime=video.currentTime;
    const size=video.videoWidth+':'+video.videoHeight;
    item.initialSize ||=size;
    return {...paint(key,video),changed:item.initialSize!==size};
  }
  async function tick(){
    if(closed)return;
    try {
      const values=await Promise.all(sources.map(key=>read(key).catch(()=>({at:Date.now(),signal:false}))));
      if(closed)return;
      latest=Object.fromEntries(sources.map((key,i)=>[key,values[i]]));
      if(calibrated){
        const result=await send('sample',{frames:latest});
        if(!closed)changed(result);
      }else if(!calibrating)await send('heartbeat');
      if(!closed)timer=setTimeout(tick,1000);
    }catch{
      if(!closed){void stop();failed();}
    }
  }
  return {
    async open(){
      try{
        if(!selection.authorized)throw Error('denied');
        const result=await send('open',{...selection,inputs:undefined});
        token=result.token;
        if(closed) return stop();
        for(const key of sources) if(!closed && key!=='screen') await streamFor(key);
        await tick();
      }catch(error){await stop();throw error;}
    },
    async calibrate(){
      if(!latest || calibrated || closed || calibrating) throw Error('unavailable');
      calibrating=true;
      try{
        const value=await send('calibrate',{frames:latest});
        calibrated=true;
        return value.calibration;
      }finally{calibrating=false;}
    },
    stop
  };
}
