export function parseAuditTask(value){
  const task=JSON.parse(value),r=task.invoice;
  if(task.schema!=='invoice-desk-official-audit/v1'||!r||!/^\d{8}$|^\d{20}$/.test(r.number)||!/^\d{4}-\d{2}-\d{2}$/.test(r.date)||new Date(r.date+'T00:00:00Z').toISOString().slice(0,10)!==r.date||!Number.isFinite(r.gross))throw Error('任务字段无效，请回到票据台核对并重新复制');
  if(r.code&&!/^\d{10}$|^\d{12}$/.test(r.code))throw Error('发票代码格式不正确');
  if(r.checkCode&&!/^\d{6}$/.test(r.checkCode))throw Error('校验码需为后六位数字');
  return {number:r.number,date:r.date,gross:r.gross,net:Number.isFinite(r.net)?r.net:null,code:r.code||'',checkCode:r.checkCode||''};
}

export function captchaCandidate(data,tip){
  if(/颜色|红色|蓝色|黄色|黑色|绿色|点击|滑动|滑块|拖动/.test(tip))throw Error('此验证码有颜色或交互要求，请在官方页面人工完成');
  const text=String(data.text||'').replace(/\s/g,'');
  if(data.confidence<90||!/^[\u4e00-\u9fffA-Za-z0-9]{3,6}$/.test(text))throw Error('验证码识别不够可靠，请在官方页面人工输入');
  return text;
}
