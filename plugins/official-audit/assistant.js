import {parseAuditTask,captchaCandidate} from './task.js';
import {fillOfficialForm,fillOfficialAmount,officialCaptcha,submitOfficialCaptcha,clickOfficialVerify,readOfficialFeedback} from './official-form.js';
const el=id=>document.getElementById(id);let officialTabId=null,busy=false;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const timed=(promise,ms,message)=>{let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(message)),ms);})]).finally(()=>clearTimeout(timer));};
const run=async(fn,args=[])=>{const [reply]=await chrome.scripting.executeScript({target:{tabId:officialTabId},func:fn,args});return reply.result;};
el('open').onclick=()=>chrome.tabs.update(officialTabId,{active:true});
el('clear').onclick=()=>{if(busy)return;el('task').value='';el('consent').checked=false;el('autoCaptcha').checked=false;el('result').textContent='尚未收到查验结果。';el('challenge').hidden=true;};
el('autoCaptcha').onchange=()=>{el('start').textContent=el('autoCaptcha').checked?'填写并尝试查验一次':'填写官方表单';};
el('start').onclick=async()=>{
 if(busy)return;
 let worker;
 try{
  const invoice=parseAuditTask(el('task').value);
  if(!el('consent').checked)throw Error('请先确认本张发票向官方平台发送的查验字段');
  busy=true;el('start').disabled=true;el('clear').disabled=true;el('status').textContent='正在打开官方页面…';el('result').textContent='尚未收到本次官方结果。';el('challenge').hidden=true;
  const tab=await chrome.tabs.create({url:'https://inv-veri.chinatax.gov.cn/',active:false});officialTabId=tab.id;el('open').disabled=false;
  // Only wait for the visible form; never bypass security or verification challenges.
  let ready=false;
  for(let i=0;i<20;i++){
    try{ready=await run(()=>Boolean(document.querySelector('.t-form-item__fphm input')));if(ready)break;}catch{}
    await delay(500);
  }
  if(!ready)throw Error('官方页面未就绪，可能需要人工验证；请查看官方页面');
  await run(fillOfficialForm,[invoice]);await delay(400);const amount=await run(fillOfficialAmount,[invoice]);
  el('status').textContent=`已填写官方表单（${amount.label}），尚未提交查验。`;
  if(!el('autoCaptcha').checked){await chrome.tabs.update(officialTabId,{active:true});return;}
  // Wait for one challenge. No refresh loops or automatic retries are performed.
  let challenge;
  for(let i=0;i<8;i++){try{challenge=await run(officialCaptcha);break;}catch{await delay(400);}}
  if(!challenge)throw Error('没有取得可识别的本次验证码，请在官方页面人工完成');
  el('captchaImage').src=challenge.data;el('captchaTip').textContent=challenge.tip;el('challenge').hidden=false;
  if(/颜色|红色|蓝色|黄色|黑色|绿色|点击|滑动|滑块|拖动/.test(challenge.tip))throw Error('此验证码要求颜色或交互，请在官方页面人工完成');
  el('status').textContent='本机识别验证码…';
  let expired=false;
  const opening=Tesseract.createWorker('chi_sim',1,{workerPath:chrome.runtime.getURL('vendor/worker.min.js'),corePath:chrome.runtime.getURL('vendor/tesseract-core-simd-lstm.wasm.js'),langPath:chrome.runtime.getURL('vendor/tessdata/'),workerBlobURL:false});
  opening.then(value=>{if(expired)value.terminate().catch(()=>{});}).catch(()=>{});
  try{worker=await timed(opening,20000,'本机 OCR 初始化超时，请在官方页面人工完成');}catch(error){expired=true;throw error;}
  await worker.setParameters({tessedit_pageseg_mode:'7'});
  const recognition=await timed(worker.recognize(challenge.data),15000,'验证码识别超时，请人工输入');
  const candidate=captchaCandidate(recognition.data,challenge.tip);
  await run(submitOfficialCaptcha,[candidate]);await delay(200);await run(clickOfficialVerify);
  el('status').textContent='已发起一次查验，正在等候官方反馈；不自动重试。';
  let feedback='';for(let i=0;i<12;i++){await delay(500);feedback=await run(readOfficialFeedback);if(feedback)break;}
  el('result').textContent=feedback||'尚未读取到官方结果，请打开官方页面核对。';
  el('status').textContent='本次辅助流程结束。请核对官方页面，回票据台人工记录结果。';
  await chrome.tabs.update(officialTabId,{active:true});
 }catch(error){el('status').textContent=error.message||'辅助流程未完成，请人工接管';}
 finally{try{await worker?.terminate();}catch{}busy=false;el('start').disabled=false;el('clear').disabled=false;}
};
