import { inspectPixels } from '../../shared/deviceVision.js';
self.onmessage=async({data})=>{
  const frames=[];
  try{
    for (const file of data.images) {
      const frame=await createImageBitmap(file);
      frames.push(frame);
      if(frame.width*frame.height>40000000)throw Error('oversize');
    }
    const last=frames.at(-1),scale=Math.min(1,1080/Math.max(last.width,last.height));
    const w=Math.max(1,Math.round(last.width*scale)),h=Math.max(1,Math.round(last.height*scale));
    const canvas=new OffscreenCanvas(w,h);
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    const pixels=frames.map(frame=>{ctx.clearRect(0,0,w,h);ctx.drawImage(frame,0,0,w,h);return ctx.getImageData(0,0,w,h).data;});
    const {heat,...result}=inspectPixels(pixels[0],pixels[1],w,h,data.masks,data.tolerance);
    ctx.putImageData(new ImageData(heat,w,h),0,0);
    self.postMessage({...result,heat:await canvas.convertToBlob(),sizes:frames.map(f=>[f.width,f.height])});
  }catch{self.postMessage({failed:true});}
  finally{frames.forEach(frame=>frame.close());}
};
