// Broad keywords are triage hints only. A component name without a failure
// signal is deliberately not an anomaly.
const domains = [
  ['board', /whiteboard|white_board|inkrender|palmreject|handwrit|stylus|strok[e_]|peninput|白板|笔迹/i],
  ['touch', /inputdispatcher|inputreader|dumpsys input|motionevent|touchscreen|evdev|goodix|focaltech|touch[_ ]|触摸|触控/i],
  ['display', /SurfaceFlinger|BufferQueue|HWC2?|RenderEngine|DisplayManager|gralloc|presentdisplay|drm_hwcomposer|vop2|mtk_disp|黑屏|闪屏/i],
  ['hdmi', /hdmi|edid|hotplug|hdcp|tmds|cec_hal|无信号/i],
  ['audio', /AudioFlinger|AudioTrack|AudioPolicy|AudioRecord|AudioService|tinyalsa|soundtrigger|音频|音轨/i],
  ['boot', /bootanimation|init:|SystemServer|boot[_ ]phase|boot_progress|BootReceiver|zygote|启动耗时/i],
  ['power', /PowerManager|wakelock|suspend|resume|wakeup|wake up|waking up|doze|休眠|唤醒/i],
  ['casting', /scrcpy|miracast|wifidisplay|wfdservice|MediaCodec|WifiP2p|RTSP|投屏|投影|无线显示/i],
  ['usb', /usb(?:host|device|port|manager|core|hub| |:|_)|xhci|dwc3|otg|hid[-_]|外设/i],
  ['system', /ANR in\b|fatal exception|fatal signal|watchdog|OutOfMemoryError|oom-kill|kernel panic|am_crash|lowmemorykiller|tombstoned|unexpected reboot/i],
];
const signal=/failed|failure|error|exception|fatal|abort|disconnected|denied|stalled|blocked|timeout|timed out|unresponsive|slow|underrun|overrun|dropped|overflow|not responding|lost|no signal|no frame|frame skip|unavailable|unable|crash|not found|hung|missed|delayed|(?:skipped|dropped) [1-9]\d*|异常|失败|丢帧|断开|超时|卡顿|死机|闪屏|黑屏|无信号/i;
const reject=/\b(?:no errors?|no failures?|without errors?|0 errors?|no timeout|no dropped frames)\b|\b(?:errors?|failures?|dropped|missed)\s*[:=]\s*(?:0|false|none)\b/i;
const stability=/ANR in\b|fatal exception|fatal signal|watchdog killing|OutOfMemoryError|oom-kill|kernel panic|unexpected reboot/i;
const schedule=()=>new Promise(resolve=>setTimeout(resolve,0));

export async function scanSpecialties(rows,{model='',current=()=>true,yieldTask=schedule}={}) {
  const groups=domains.map(([key])=>({key,count:0,rows:[]}));
  let rk=false,mtk=false;
  function device(text) {
    rk ||= /rockchip|rk35\d\d|IFPD[_-]?3576|rk_hdmirx|rk_vop/i.test(text);
    mtk ||= /mediatek|mt8\d{3}|IFPD[_-]?G520|mtk_disp|MTK[-_]/i.test(text);
  }
  device(model);
  let start=performance.now();
  for(let i=0;i<rows.length;i++){
    if(i%64===0) {
      if(!current())return null;
      if (i && (i%512===0 || performance.now()-start>=5)) {
        await yieldTask();
        if(!current())return null;
        start=performance.now();
      }
    }
    const row=rows[i];
    const text=String(row.tag||'').slice(0,96)+' '+String(row.message||row.raw||'').slice(0,1200);
    if(i<128 || text.includes('HDMI') || text.includes('vendor'))device(text);
    if(!stability.test(text) && (!signal.test(text)||reject.test(text)))continue;
    for(let index=0;index<domains.length;index++){
      if(!domains[index][1].test(text))continue;
      const group=groups[index];
      group.count++;
      group.rows[Math.min(23,group.rows.length)]=row;
    }
  }
  return current()?{platform:rk===mtk?'':rk?'RK':'MTK',groups:groups.sort((a,b)=>b.count-a.count)}:null;
}
