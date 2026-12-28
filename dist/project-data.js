import {isFinanceAttachment,apiIdentity} from './finance.js?v=20261213-v0410';
import {isMileageRecord} from './mileage.js?v=20261213-v0410';

export function projectStats(draft) {
  const records = draft?.records || [];
  const files = new Set(draft?.files?.map(f=>f.id));
  const pages = new Set(draft?.units?.filter(u=>u.page>0 && files.has(u.fileId)).map(u=>u.recordId));
  let cents=0, pending=0, attachments=0, invoices=0;
  for (const record of records) {
    if (isFinanceAttachment(record)) { attachments++; continue; }
    if (record.status==='review') pending++;
    if (!record.included || !Number.isFinite(record.amount) || !pages.has(record.id)) continue;
    cents+=Math.round(record.amount*100);
    if (!isMileageRecord(record)) invoices++;
  }
  return {count:records.length,invoices,attachments,pending,cents};
}

function identity(record) {
  if (isMileageRecord(record) || isFinanceAttachment(record)) return '';
  const n=String(record.number||'').normalize('NFKC').toUpperCase().replace(/[^0-9A-Z]/g,'');
  return n.length>=10 ? 'number:'+n : /^\d{8}$/.test(n) ? apiIdentity({number:n,finance:record.finance}) : '';
}

// Copy only live records and their pages. The underlying source file remains intact.
export function addToProject(target,source,selection) {
  if (source?.version!==1 || (target && target.version!==1)) throw Error('无法读取这批票据');
  const wanted=new Set(selection);
  const dest=target || {...source,files:[],units:[],records:[],deletedPages:[],duplicatePages:0,skippedPages:0};
  const files=new Map([...dest.files,...source.files].map(f=>[f.id,f]));
  const pageKey=u=>(files.get(u.fileId)?.contentHash || u.fileId)+':'+u.page;
  const pages=new Set(dest.units.map(pageKey));
  const numbers=new Set(dest.records.map(identity).filter(Boolean));
  const seen=new Set(dest.records.map(r=>r.projectSourceId || r.id));
  const sourcePages=new Map();
  for(const unit of source.units){
    if(!sourcePages.has(unit.recordId))sourcePages.set(unit.recordId,[]);
    sourcePages.get(unit.recordId).push(unit);
  }
  const ids=new Map(), fileIds=new Map(), records=[];
  for(const r of source.records) {
    if(!wanted.has(r.id))continue;
    const number=identity(r), key=r.projectSourceId || r.id;
    const units=sourcePages.get(r.id) || [];
    if(!units.length || units.some(u=>!files.has(u.fileId)))throw Error('选中的票据缺少原件，请先核对');
    if(seen.has(key) || (number && numbers.has(number)) || units.some(u=>pages.has(pageKey(u))))continue;
    if(number)numbers.add(number);
    seen.add(key);
    for(const unit of units) {
      pages.add(pageKey(unit));
      if(!fileIds.has(unit.fileId))fileIds.set(unit.fileId,crypto.randomUUID());
    }
    if(!fileIds.has(r.fileId))throw Error('原件与票面不匹配，请先核对');
    ids.set(r.id,crypto.randomUUID());
    records.push(r);
  }
  if(!records.length)throw Error('所选票据已在此项目中');
  const next={...dest,savedAt:Date.now(),files:[...dest.files],records:[...dest.records],units:[...dest.units]};
  for (const [fileId,id] of fileIds) {
    const file=files.get(fileId);
    const existing=file.contentHash && dest.files.find(f=>f.contentHash===file.contentHash && dest.units.some(u=>u.fileId===f.id));
    if(existing)fileIds.set(fileId,existing.id);
    else next.files.push({...file,id});
  }
  const bindings=new Map();
  let nextGroup=dest.records.reduce((max,r)=>Math.max(max,r.binding?.number||0),0);
  for (const r of records) {
    if(r.binding && !bindings.has(r.binding.id)) bindings.set(r.binding.id,{id:crypto.randomUUID(),number:++nextGroup});
    const copy={...r,id:ids.get(r.id),projectSourceId:r.projectSourceId || r.id,fileId:fileIds.get(r.fileId)};
    if (r.binding) copy.binding={...bindings.get(r.binding.id),order:r.binding.order};
    if(r.linkedInvoiceId) {
      copy.linkedInvoiceId=ids.get(r.linkedInvoiceId) || '';
      if(!copy.linkedInvoiceId) {
        copy.status='review';
        copy.included=false;
        copy.reviewReason='关联发票未加入此项目，请单独核对';
      }
    }
    next.records.push(copy);
  }
  let order=dest.units.reduce((m,u)=>Math.max(m,u.importOrder||0),0);
  for(const u of source.units)if(ids.has(u.recordId))next.units.push({...u,id:crypto.randomUUID(),
    recordId:ids.get(u.recordId),fileId:fileIds.get(u.fileId),importOrder:++order});
  if(dest.units.length) {next.orderMode='manual';next.secondarySort='none';}
  return {draft:next,added:records.length,skipped:wanted.size-records.length};
}

export function projectDetails(items,values,exceptId) {
  const name=String(values.name||'').trim(), note=String(values.note||'').trim();
  if(!name || name.length>40 || note.length>160)throw Error('请填写项目名称，最多 40 字');
  if(name==='临时批次'||items.some(p=>p.id!==exceptId && p.name.normalize('NFKC').toLowerCase()===name.normalize('NFKC').toLowerCase()))
    throw Error('项目名称已使用，请换一个名称');
  if(!['整理中','报销中','已报销'].includes(values.status))throw Error('请选择报销进度');
  return {name,note,status:values.status,updated:Date.now()};
}

export function exportPrefix(name) {
  const safe=(name || '').replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e]/g,'_').trim().replace(/[. ]+$/,'');
  return safe ? safe+'-' : '';
}
