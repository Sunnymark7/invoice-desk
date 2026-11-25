// Runs only in the official origin. Do not inspect page internals or request hidden APIs.
export function fillOfficialForm(invoice){
  if(location.origin!=='https://inv-veri.chinatax.gov.cn')throw Error('页面来源不正确');
  const field=name=>document.querySelector('.t-form-item__'+name+' input');
  const set=(name,value)=>{const input=field(name);if(!input)throw Error('官方表单结构已变化，请人工填写');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));input.dispatchEvent(new Event('blur',{bubbles:true}));};
  if(!field('fphm')||!field('kprq')||!field('yzm'))throw Error('未找到官方基础表单，请人工接管');
  set('fpdm',invoice.code);set('fphm',invoice.number);set('kprq',invoice.date.replaceAll('-',''));
  return true;
}

export function fillOfficialAmount(invoice){
  const row=document.querySelector('.t-form-item__kpje');
  if(!row)throw Error('官方金额/校验码字段不匹配，请人工填写');
  const label=row.querySelector('label')?.textContent||'',input=row.querySelector('input');
  let value;
  if(/校验码/.test(label)){if(!invoice.checkCode)throw Error('缺少校验码后六位，请人工填写');value=invoice.checkCode;}
  else if(/含税|价税合计/.test(label)&&!/不含税/.test(label))value=invoice.gross.toFixed(2);
  else if(/不含税/.test(label)){if(invoice.net==null)throw Error('缺少不含税金额，请先在财务页面核对');value=invoice.net.toFixed(2);}
  else throw Error('无法确认官方要求的金额口径，请人工填写');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
  for(const type of ['input','change','blur'])input.dispatchEvent(new Event(type,{bubbles:true}));
  return {label,value};
}

export function officialCaptcha(){
  const tip=document.querySelector('.form-box-tip__yzm')?.textContent||'';
  const img=[...document.querySelectorAll('form img')].find(img=>img.width>=80&&img.height>=25);
  if(!img?.complete||!img.naturalWidth||/assets_res\/img\/code\./.test(img.src))throw Error('官方尚未返回本次验证码，请在官方页面检查字段');
  const canvas=document.createElement('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;
  canvas.getContext('2d').drawImage(img,0,0);
  return {data:canvas.toDataURL('image/png'),tip};
}

export function submitOfficialCaptcha(text){
  const input=document.querySelector('.t-form-item__yzm input');
  if(!input)throw Error('验证码输入框不可用');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,text);
  for(const type of ['input','change','blur'])input.dispatchEvent(new Event(type,{bubbles:true}));
  return true;
}

export function clickOfficialVerify(){
  const button=[...document.querySelectorAll('form button')].find(button=>button.textContent.replace(/\s/g,'')==='查验');
  if(!button||button.disabled)throw Error('官方查验按钮不可用，请人工核对字段');
  button.click();return true;
}

export function readOfficialFeedback(){
  const nodes=[...document.querySelectorAll('.t-dialog, .t-message, .t-notification')].filter(node=>node.getBoundingClientRect().width>0&&node.getBoundingClientRect().height>0);
  return nodes.map(node=>node.innerText).filter(Boolean).join('\n').slice(0,12000);
}
