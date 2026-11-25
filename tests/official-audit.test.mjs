import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';
import {fillOfficialForm,fillOfficialAmount,submitOfficialCaptcha,clickOfficialVerify,readOfficialFeedback} from '../plugins/official-audit/official-form.js';
function page(label='开具金额(不含税)'){
 class Input{set value(v){this.current=v;}get value(){return this.current;}dispatchEvent(event){this.events.push(event.type);}constructor(){this.events=[];}}
 const fields=Object.fromEntries(['fpdm','fphm','kprq','kpje','yzm'].map(key=>[key,new Input()]));let clicks=0;
 const button={textContent:'查 验',disabled:false,click(){clicks++;}};
 const context=vm.createContext({location:{origin:'https://inv-veri.chinatax.gov.cn'},HTMLInputElement:Input,Event:class {constructor(type){this.type=type;}},document:{querySelector(selector){if(selector==='.t-form-item__kpje')return {querySelector:s=>s==='label'?{textContent:label}:fields.kpje};return fields[selector.match(/__([a-z]+)/)?.[1]];},querySelectorAll(selector){return selector==='form button'?[button]:[];}}});
 return {fields,button,context,run(fn,...args){context.args=args;return vm.runInContext(`(${fn.toString()})(...args)`,context);},get clicks(){return clicks;}};
}
test('official form preparation dispatches visible-field events and never clicks verify',()=>{
 const p=page();p.run(fillOfficialForm,{number:'11111111111111111111',date:'2026-11-01',code:''});
 assert.equal(p.fields.fphm.value,'11111111111111111111');assert.equal(p.fields.kprq.value,'20261101');assert.deepEqual(p.fields.fphm.events,['input','change','blur']);assert.equal(p.clicks,0);
 p.context.location.origin='https://untrusted.example';assert.throws(()=>p.run(fillOfficialForm,{}));
});
test('official amount preparation follows the page label and never substitutes gross for missing net',()=>{
 const r={gross:113,net:100,checkCode:'123456'};
 const net=page();assert.equal(net.run(fillOfficialAmount,r).value,'100.00');assert.throws(()=>net.run(fillOfficialAmount,{...r,net:null}));
 assert.equal(page('价税合计(含税)').run(fillOfficialAmount,r).value,'113.00');
 assert.equal(page('校验码后六位').run(fillOfficialAmount,r).value,'123456');
 assert.throws(()=>page('未知金额字段').run(fillOfficialAmount,r));
});
test('one explicit verification click is separate from captcha fill and respects disabled state',()=>{
 const p=page();p.run(submitOfficialCaptcha,'AB34');assert.equal(p.clicks,0);assert.equal(p.fields.yzm.value,'AB34');
 p.run(clickOfficialVerify);assert.equal(p.clicks,1);p.button.disabled=true;assert.throws(()=>p.run(clickOfficialVerify));assert.equal(p.clicks,1);
 assert.equal(p.run(readOfficialFeedback),'');
});
