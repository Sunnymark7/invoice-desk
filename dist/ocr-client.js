export function createScanReader() {
  let worker=null, pending=null, sequence=0;
  function releaseScanWorker() {
    worker?.terminate();worker=null;
    if(pending){pending.reject(new Error('扫描识别已停止'));pending=null;}
  }
  async function recognizeScan(canvas, {invoiceTitle = true, opaqueCrop = false} = {}) {
    if(pending)throw new Error('已有扫描页正在识别');
    if(!worker){
      worker=new Worker(new URL('./vendor/paddle/worker.js?v=20261125-finance',import.meta.url),{type:'module'});
      worker.onmessage=({data})=>{if(pending?.id!==data.id)return;const job=pending;pending=null;data.error?job.reject(new Error(data.error)):job.resolve(data.text);};
      const current = worker;
      worker.onmessageerror=worker.onerror=()=>{if(worker===current)releaseScanWorker();};
    }
    const scale=Math.min(1,1600/Math.max(canvas.width,canvas.height));
    const image=opaqueCrop && scale===1 ? canvas : new OffscreenCanvas(Math.round(canvas.width*scale),Math.round(canvas.height*scale));
    const ctx=image.getContext('2d',{willReadFrequently:true});
    if(image!==canvas){
      ctx.fillStyle='#fff';ctx.fillRect(0,0,image.width,image.height);ctx.drawImage(canvas,0,0,image.width,image.height);
    }
    const pixels=ctx.getImageData(0,0,image.width,image.height).data;
    const payload={id:++sequence,pixels:pixels.buffer,width:image.width,height:image.height};
    const transfers=[pixels.buffer];
    if(invoiceTitle && canvas.width>canvas.height*1.2){
      const title=new OffscreenCanvas(Math.round(canvas.width*.46),Math.round(canvas.height*.23));
      const t=title.getContext('2d');t.fillStyle='#fff';t.fillRect(0,0,title.width,title.height);t.drawImage(canvas,Math.round(canvas.width*.24),0,title.width,title.height,0,0,title.width,title.height);
      const bytes=t.getImageData(0,0,title.width,title.height).data;
      Object.assign(payload,{titlePixels:bytes.buffer,titleWidth:title.width,titleHeight:title.height});transfers.push(bytes.buffer);
    }
    return new Promise((resolve,reject)=>{
      pending={resolve,reject,id:sequence};
      try { worker.postMessage(payload,transfers); }
      catch (error) { pending=null;releaseScanWorker();reject(error); }
    });
  }
  return {recognizeScan, releaseScanWorker};
}

export const {recognizeScan, releaseScanWorker} = createScanReader();
