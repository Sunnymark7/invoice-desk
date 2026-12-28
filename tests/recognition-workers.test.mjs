import test from 'node:test';
import assert from 'node:assert/strict';
import {loadApp, importSynthetic} from './app-harness.mjs';
import {createMileageScanner} from '../dist/mileage-scan.js';
import {createScanReader} from '../dist/ocr-client.js';

test('PDF imports reuse one worker and clearing waits for the old documents before releasing it', async t => {
  const app = loadApp(); t.after(app.cleanup);
  const workers = [], documents = [], closing = Promise.withResolvers();
  app.context.pdfjsLib.PDFWorker = class {
    constructor() { workers.push(this); this.promise = Promise.resolve(); }
    destroy() { this.destroyed = true; }
  };
  app.context.pdfjsLib.getDocument = ({worker}) => {
    documents.push(worker);
    return {promise: Promise.resolve({numPages:1, getPage:async () => ({}), destroy:() => closing.promise})};
  };
  await importSynthetic(app, 'a', '1'.repeat(20));
  await importSynthetic(app, 'b', '2'.repeat(20));
  assert.equal(workers.length, 1);
  assert.deepEqual(documents, [workers[0], workers[0]]);
  app.context.clearAll();
  await importSynthetic(app, 'c', '3'.repeat(20));
  assert.equal(workers.length, 2);
  assert.ok(!workers[0].destroyed);
  closing.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(workers[0].destroyed);
  assert.ok(!workers[1].destroyed);
});

test('a failed PDF worker falls back to default loading, and a corrupt document only closes its own task', async t => {
  const app = loadApp(); t.after(app.cleanup);
  const workers = [], opened = [];
  let closed = 0;
  app.context.pdfjsLib.PDFWorker = class {
    constructor() {
      workers.push(this);
      this.promise = workers.length === 1 ? Promise.reject(new Error('startup')) : Promise.resolve();
    }
    destroy() { this.destroyed = true; }
  };
  app.context.pdfjsLib.getDocument = ({worker}) => {
    opened.push(worker);
    if (opened.length === 2) return {promise:Promise.reject(new Error('bad document')),destroy(){closed++;}};
    return {promise:Promise.resolve({numPages:1,getPage:async()=>({})})};
  };
  await importSynthetic(app, 'fallback', '1'.repeat(20));
  await assert.rejects(importSynthetic(app, 'corrupt', '2'.repeat(20)), /bad document/);
  await importSynthetic(app, 'ok', '3'.repeat(20));
  assert.equal(closed, 1);
  assert.ok(workers[0].destroyed);
  assert.deepEqual(opened, [null, workers[1], workers[1]]);
  assert.equal(app.run('state.records.length'), 2);
});

test('image conversion overlaps local recognition and a failed encoder cannot leak an active scanner into the next file', async t => {
  const app = loadApp(); t.after(app.cleanup);
  const gate = Promise.withResolvers();
  const sequence = [];
  app.context.createImageBitmap = async () => ({width:500,height:1000,close(){sequence.push('close');}});
  app.context.document.createElement = () => ({getContext:() => ({fillRect(){},drawImage(){}})});
  app.context.createMileageScanner = reader => ({
    scan:async () => { sequence.push('scan'); await gate.promise; return {kind:'actual',metres:1000}; },
    release:reader.releaseScanWorker
  });
  app.context.canvasToPdf = async () => {sequence.push('encode'); throw new Error('encode failed');};
  const loading = app.context.processImageFile({file:{name:'image.jpg'}}, new Uint8Array(), 0, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sequence, ['encode', 'scan']);
  gate.resolve();
  await assert.rejects(loading, /encode failed/);
  assert.deepEqual(sequence, ['encode', 'scan', 'close']);
  await app.context.releaseOcrWorker();
});

test('mileage crops share one scanner per file and can recover from a failed message', async t => {
  t.after(() => {
    delete globalThis.OffscreenCanvas;
    delete globalThis.Worker;
  });
  const workers = [];
  let active = 0, peak = 0, failSecond = false;
  globalThis.OffscreenCanvas = class {
    constructor(width,height){this.width=width;this.height=height;}
    getContext(){return {fillRect(){},drawImage(){},getImageData:()=>({data:new Uint8ClampedArray([255,255,255,255])})};}
  };
  globalThis.Worker = class {
    constructor(){workers.push(this);}
    terminate(){this.terminated=true;}
    postMessage({width,id}){
      if (failSecond && width !== 460) throw new Error('post failed');
      peak = Math.max(peak, ++active);
      setImmediate(() => {
        active--;
        this.onmessage({data:{id,text:width===460?'51.11 km 导航里程':'51.1 km'}});
      });
    }
  };
  const reader = createScanReader();
  const scanner = createMileageScanner(reader);
  const bitmap = {width:1000,height:2100};
  assert.equal((await scanner.scan(bitmap)).metres, 51100);
  assert.equal(workers.length, 1);
  assert.equal(peak, 1);
  failSecond = true;
  await assert.rejects(scanner.scan(bitmap), /post failed/);
  assert.ok(workers[0].terminated);
  failSecond = false;
  assert.equal((await scanner.scan(bitmap)).metres, 51100);
  scanner.release();
  assert.ok(workers[1].terminated);
});

function device(app, hardwareConcurrency, deviceMemory) {
  Object.assign(app.context, {Worker:class {},OffscreenCanvas:class {},navigator:{hardwareConcurrency,deviceMemory}});
}

test('recognizer concurrency follows both CPU and RAM limits and requires worker support', t => {
  const app = loadApp(); t.after(app.cleanup);
  for (const [cores, memory, expected] of [[2,8,1],[16,2,1],[8,4,2],[6,8,3],[64,32,4],[undefined,undefined,1]]) {
    device(app, cores, memory);
    assert.equal(app.context.scanConcurrency(), expected);
  }
  device(app, 16, 16);
  delete app.context.Worker;
  assert.equal(app.context.scanConcurrency(), 1);
});

const invoice = n => `电子发票 发票号码：${String(n).padStart(20,'0')}
开票日期：2026年01月01日
名称：测试购买方 名称：合成测试商户
（小写）¥10.00`;

test('parallel PDF OCR commits by source page, counts errors and duplicates once and releases each page', async t => {
  const app = loadApp(); t.after(app.cleanup);
  device(app, 8, 8);
  const progress = [], finished = [], active = new Set();
  let peak = 0, cleaned = 0;
  const gate = Promise.withResolvers();
  app.context.pdfjsLib.getDocument = () => ({promise:Promise.resolve({
    numPages:7, getPage:async pageNo => ({
      pageNo, getTextContent:async () => ({items:[]}),getViewport:() => ({}),cleanup:() => cleaned++
    })
  })});
  app.context.ocrPage = async ({pageNo}, pct, name, lane) => {
    assert.equal(active.has(lane), false);
    active.add(lane);
    peak = Math.max(peak, active.size);
    if (pageNo === 1) await gate.promise;
    if (pageNo === 6) gate.resolve();
    await new Promise(resolve => setImmediate(resolve));
    active.delete(lane);
    finished.push(pageNo);
    if (pageNo === 3) throw new Error('unreadable page');
    return invoice(pageNo === 5 ? 1 : pageNo);
  };
  app.run('importActivity={running:true};');
  app.context.setProgress = () => progress.push(app.run('importActivity.pageDone'));
  const item = {file:{name:'sim.pdf'},id:'file'};
  app.run('state.files').push(item);
  await app.context.processPdfBytes(item,new Uint8Array([1]),0,1);
  assert.equal(peak, 4);
  assert.equal(cleaned,7);
  assert.notEqual(finished[0],1);
  assert.equal(app.run('importActivity.parallel'),4);
  assert.equal(app.run('importActivity.pageTotal'),7);
  assert.deepEqual(progress,[0,1,2,3,4,5,6,7]);
  assert.equal(app.run('state.units.map(u=>u.page).join()'),'1,2,3,4,6,7');
  assert.equal(app.run('state.duplicatePages'),1);
  assert.equal(app.run('state.skippedPages'),1);
  assert.equal(app.run('state.records[2].included'),false);
  assert.equal(app.run('totalAmount(countedRecords())'),50);
});

test('batch images overlap preparation but deduplicate identical inputs and keep original order', async t => {
  const app = loadApp(); t.after(app.cleanup);
  device(app, 8, 8);
  const finished = [], gate = Promise.withResolvers();
  app.context.prepareImage = async (item, pct, lane) => {
    if (lane === 0) await gate.promise;
    else if (lane === 3) gate.resolve();
    finished.push(item.file.name);
    return {pdfBytes:new Uint8Array([1]), text:invoice(lane === 3 ? 1 : lane + 1)};
  };
  const files = [1,2,2,3].map((n,i) => ({
    name:i+'.jpg',size:1,type:'image/jpeg',arrayBuffer:async()=>new Uint8Array([n]).buffer
  }));
  await app.context.addFiles(files);
  assert.deepEqual(finished, ['1.jpg','3.jpg','0.jpg']);
  assert.equal(app.run('state.records.map(r=>r.source).join()'),'0.jpg,1.jpg');
  assert.equal(app.run('state.duplicatePages'),2);
  assert.equal(app.run('importActivity.done'),4);
  assert.equal(app.run('totalAmount(countedRecords())'),20);
});

test('simultaneous scan failures fall back to the same sequential Tesseract worker', async t => {
  const app = loadApp(); t.after(app.cleanup);
  device(app,8,8);
  let active=0, peak=0, created=0, ended=0;
  app.context.createScanReader = () => ({recognizeScan:async () => '',releaseScanWorker(){}});
  app.context.window.Tesseract = {createWorker:async () => {
    created++;
    return {
      recognize:async canvas => {
        peak = Math.max(peak,++active);
        await new Promise(resolve => setImmediate(resolve));
        active--;
        return {data:{text:canvas.label}};
      },terminate:async()=>{ended++;}
    };
  }};
  const labels = ['a','b','c','d'];
  const results = await Promise.all(labels.map((label,lane)=>app.context.ocrCanvas({label},null,label,lane)));
  assert.deepEqual(results, labels);
  await app.context.releaseOcrWorker();
  assert.deepEqual([peak,created,ended],[1,1,1]);
});

test('live previews have a page meter, never double count and keep their canvas identity at final commit', async t => {
  const app = loadApp(); t.after(app.cleanup);
  const gate = Promise.withResolvers(), reached = Promise.withResolvers();
  const item = {file:{name:'demo.pdf'},id:'doc'};
  app.run('state.files').push(item);
  app.run("state.busy=true; importActivity={running:true,total:1,done:0,review:0,recognized:0,stage:''}");
  app.context.pdfjsLib.getDocument = () => ({promise:Promise.resolve({
    numPages:2, getPage: async n => ({n,getTextContent:()=>({items:[]}),getViewport:()=>({})})
  })});
  app.context.ocrPage = async page => {
    if (page.n === 2) { reached.resolve(); await gate.promise; }
    return invoice(page.n);
  };
  const job = app.context.processPdfBytes(item, new Uint8Array([1]), 0, 1);
  await reached.promise;
  assert.equal(app.run('state.records[0].provisional'),true);
  const id = app.run('state.units[0].id');
  assert.equal(app.node('recognitionMeter').value,0.5);
  assert.equal(app.run('totalAmount(countedRecords())'),0);
  gate.resolve(); await job;
  assert.equal(app.run('state.units[0].id'),id);
  assert.equal(app.run('state.records.length'),2);
  assert.equal(app.run('totalAmount(countedRecords())'),20);
  assert.equal(app.run('state.records.some(r=>r.provisional)'),false);
});

test('PDF lookahead extracts once, commits in order and deduplicates even if the second file finishes first',async t=>{
  const app=loadApp();
  t.after(app.cleanup);
  device(app,8,8);
  const workers=[], finished=[], reads=[], started=Promise.withResolvers();
  app.context.pdfjsLib.PDFWorker=class {
    constructor(){workers.push(this); this.promise=Promise.resolve();}
    destroy(){this.destroyed=true;}
  };
  app.context.pdfjsLib.getDocument=({data})=>{
    const id=data.at(-1);
    return {promise:Promise.resolve({numPages:1,getPage:async()=>({
      getViewport:()=>({}),cleanup(){},
      async getTextContent(){
        if(id===1) await started.promise;
        if(id===2) started.resolve();
        finished.push(id);
        return {items:invoice(id===8?1:id)};
      }
    })})};
  };
  app.context.textInReadingOrder=text=>text;
  app.context.needsOcrRecognition=()=>false;
  await app.context.addFiles([1,2,3,4,5,6,7,8,3].map(n=>({
    name:n+'.pdf',type:'application/pdf',size:6,
    arrayBuffer:async()=>{reads.push(n);return new Uint8Array([37,80,68,70,45,n]).buffer;}
  })));
  assert.equal(workers.length,2);
  assert.equal(finished[0],2);
  assert.deepEqual(finished.sort(),[1,2,3,4,5,6,7,8]);
  assert.equal(reads.length,9);
  assert.equal(app.run('state.records.map(r=>r.source).join()'),'1.pdf,2.pdf,3.pdf,4.pdf,5.pdf,6.pdf,7.pdf');
  assert.equal(app.run('state.duplicatePages'),2);
  assert.equal(app.run('totalAmount(countedRecords())'),70);
  app.context.clearAll();
  await new Promise(resolve=>setImmediate(resolve));
  assert(workers.every(worker=>worker.destroyed));
});

test('only one image reader may remain warm until the next import or project clear',async t=>{
  const app=loadApp();
  t.after(app.cleanup);
  device(app,8,8);
  let released=0;
  app.context.createScanReader=()=>({releaseScanWorker(){released++;}});
  const first=app.context.scanReader(0);
  app.context.scanReader(1);
  await app.context.releaseOcrWorker({keepWarm:true});
  assert.equal(released,1);
  assert.equal(app.context.scanReader(0),first);
  app.context.clearAll();
  assert.equal(released,2);
  device(app,4,4);
  app.context.scanReader(0);
  await app.context.releaseOcrWorker({keepWarm:true});
  assert.equal(released,3);
});
