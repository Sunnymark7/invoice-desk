import {apiIdentity, isFinanceAttachment} from './finance.js?v=20261213-v0410';

// Deterministic, local preflight. These findings never establish authenticity.
export function auditInvoices(records, isExportable=()=>true) {
  const key = r => apiIdentity(r) || r.number;
  const counts=new Map();
  for(const r of records)if(r.number&&!isFinanceAttachment(r)){
    const identity=key(r);
    counts.set(identity,(counts.get(identity)||0)+1);
  }
  return records.map(r=>{
    const issues=[],f=r.finance||{};
    if(isFinanceAttachment(r))return {id:r.id,issues:isExportable(r)?[]:['辅助凭证原件缺失']};
    if(!isExportable(r))issues.push('原始票面缺失');
    if(!r.number)issues.push('发票号码缺失');else if(counts.get(key(r))>1)issues.push('本批票号重复');
    if(!r.date)issues.push('开票日期缺失');
    if(!Number.isFinite(r.amount))issues.push('价税合计未识别');
    if(!r.buyer)issues.push('购买方缺失');
    if(!r.buyerTaxId)issues.push('购买方税号缺失');
    if(!f.type||['unknown','other'].includes(f.type))issues.push('票种需人工核对');
    if(r.included){
      if(!Number.isFinite(f.net)||!Number.isFinite(f.tax))issues.push('不含税金额或税额缺失');
      else if(Number.isFinite(r.amount)&&Math.abs(Math.round((f.net+f.tax)*100)-Math.round(r.amount*100))>2)issues.push('金额与税额之和不等于价税合计');
    }
    if(r.amount<0)issues.push('红字票据需核定冲减');
    return {id:r.id,issues};
  });
}

export function officialAuditTask(r) {
  if(!r?.number||!r.date||!Number.isFinite(r.amount))throw Error('请先核对发票号码、开票日期和价税合计');
  return {schema:'invoice-desk-official-audit/v1',invoice:{number:r.number,date:r.date,gross:r.amount,net:r.finance?.net??null,code:r.finance?.code||'',checkCode:r.finance?.checkCode?.slice(-6)||''}};
}
