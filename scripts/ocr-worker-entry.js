import Ocr from '@gutenye/ocr-browser';
import { env } from 'onnxruntime-web';

// The OCR package uses HTML canvases; workers have the same API via OffscreenCanvas.
self.document = { createElement: tag => { if (tag === 'canvas') return new OffscreenCanvas(1,1); throw new Error('Unsupported OCR element'); } };
env.wasm.numThreads=1;
env.wasm.wasmPaths=new URL('./',import.meta.url).href;
let engine;
self.onmessage=async ({data})=>{
  try {
    engine ||= await Ocr.create({models:{detectionPath:new URL('./ch_PP-OCRv4_det_infer.onnx',import.meta.url).href,recognitionPath:new URL('./ch_PP-OCRv4_rec_infer.onnx',import.meta.url).href,dictionaryPath:new URL('./ppocr_keys_v1.txt',import.meta.url).href},onnxOptions:{executionProviders:['wasm']}});
    const result=await engine.detect({data:new Uint8ClampedArray(data.pixels),width:data.width,height:data.height});
    let text=result.texts.map(line=>line.text).join('\n');
    if(data.titlePixels&&!/专用发票|普通发票|铁路电子客票|航空运输电子客票/.test(text.replace(/\s/g,''))){
      const title=await engine.detect({data:new Uint8ClampedArray(data.titlePixels),width:data.titleWidth,height:data.titleHeight});
      const titleText=title.texts.map(line=>line.text).join('\n');
      if(/专用发票|普通发票/.test(titleText.replace(/\s/g,'')))text=titleText+'\n'+text;
    }
    self.postMessage({id:data.id,text});
  } catch(error) {self.postMessage({id:data.id,error:error.message || String(error)});}
};
