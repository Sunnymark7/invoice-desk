import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const deps=process.env.OCR_BUILD_DEPS || path.join(root,'scripts/ocr-build/node_modules');
const {build}=await import(pathToFileURL(path.join(deps,'esbuild/lib/main.js')).href);
const target=path.join(root,'dist/vendor/paddle');
await fs.mkdir(target,{recursive:true});
await build({entryPoints:[path.join(root,'scripts/ocr-worker-entry.js')],bundle:true,format:'esm',platform:'browser',minify:true,nodePaths:[deps],alias:{'onnxruntime-web':'onnxruntime-web/wasm'},external:['fs','path','crypto'],outfile:path.join(target,'worker.js')});
for(const name of ['ch_PP-OCRv4_det_infer.onnx','ch_PP-OCRv4_rec_infer.onnx','ppocr_keys_v1.txt']) await fs.copyFile(path.join(deps,'@gutenye/ocr-models/assets',name),path.join(target,name));
for(const name of ['ort-wasm-simd-threaded.mjs','ort-wasm-simd-threaded.wasm']) await fs.copyFile(path.join(deps,'onnxruntime-web/dist',name),path.join(target,name));
for(const [pkg,dest] of [['@gutenye/ocr-browser','LICENSE-guten-ocr'],['@techstark/opencv-js','LICENSE-opencv'],['onnxruntime-web','LICENSE-onnxruntime']]) {
  const folder=path.join(deps,pkg);
  const files=await fs.readdir(folder);
  const name=files.find(n=>/^licen[cs]e/i.test(n));
  if(name)await fs.copyFile(path.join(folder,name),path.join(target,dest));
}
const {createHash}=await import('node:crypto');
const hashes=[];
for(const name of (await fs.readdir(target)).filter(name=>/\.(js|mjs|wasm|onnx|txt)$/.test(name)).sort()) hashes.push(`${createHash('sha256').update(await fs.readFile(path.join(target,name))).digest('hex')}  ${name}`);
await fs.writeFile(path.join(target,'SHA256SUMS'),hashes.join('\n')+'\n');
console.log('Built local OCR assets');
