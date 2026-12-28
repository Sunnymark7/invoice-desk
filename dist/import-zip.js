// Decode only ordinary files in memory. Never extract paths onto the host.
const MB=1024*1024;
const crcTable=Uint32Array.from({length:256},(_,n)=>{
  for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);
  return n;
});
function checkCrc(bytes) {
  let n=0xffffffff;
  for(let i=0;i<bytes.length;i++)n=(n>>>8)^crcTable[(n^bytes[i])&255];
  return (n^0xffffffff)>>>0;
}

async function inflate(bytes,size) {
  const reader=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const out=new Uint8Array(size);
  let pos=0;
  try {
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      if(pos+value.length>size)throw Error('ZIP 解压长度异常');
      out.set(value,pos);
      pos+=value.length;
    }
  } finally { await reader.cancel().catch(()=>{}); }
  if(pos!==size)throw Error('ZIP 文件不完整');
  return out;
}

export async function readArchive(file) {
  if(file.size>256*MB)throw Error('压缩文件过大，请分批导入');
  const bytes=new Uint8Array(await file.arrayBuffer());
  const view=new DataView(bytes.buffer);
  const u16=p=>view.getUint16(p,true),u32=p=>view.getUint32(p,true);
  let end=bytes.length-22;
  while(end>=0 && end>=bytes.length-65557 && (u32(end)!==0x06054b50 || end+22+u16(end+20)!==bytes.length))end--;
  if(end<0||end<bytes.length-65557||u16(end+4)||u16(end+6))throw Error('不支持分卷或损坏的 ZIP');
  const entries=[], names=new Set();
  const count=u16(end+10);
  if(count>1500)throw Error('单个压缩包最多 1500 项，请拆分导入');
  let p=u32(end+16),total=0;
  for(let n=0;n<count;n++){
    if(p+46>end || u32(p)!==0x02014b50)throw Error('ZIP 目录损坏');
    const flags=u16(p+8),method=u16(p+10),crc=u32(p+16),compressed=u32(p+20),size=u32(p+24);
    const length=u16(p+28),offset=u32(p+42);
    const name=new TextDecoder(flags&2048?'utf-8':'gb18030').decode(bytes.subarray(p+46,p+46+length)).replaceAll('\\','/');
    p+=46+length+u16(p+30)+u16(p+32);
    if(name.endsWith('/') || /(^|\/)(__MACOSX\/|\._)/.test(name))continue;
    if(/(^\/|^[a-z]:|(?:^|\/)\.\.(?:\/|$)|[\x00-\x1f])/i.test(name))throw Error('压缩包包含不安全的文件路径');
    if(flags&1)throw Error('请先解密 ZIP 再导入');
    if((total+=size)>256*MB || size>96*MB)throw Error('解压内容过大，请分批导入');
    entries.push({name,offset,size,method,compressed,crc});
    names.add(name.toLowerCase());
  }
  const unpack=async e=>{
    const {offset:o,compressed,size,method,crc}=e;
    if(o+30>end || u32(o)!==0x04034b50 || ![0,8].includes(method))throw Error('ZIP 格式不支持，请解压后导入');
    const start=o+30+u16(o+26)+u16(o+28);
    if(start+compressed>end)throw Error('ZIP 数据不完整');
    const data=bytes.subarray(start,start+compressed);
    const out=method===8?await inflate(data,size):data;
    if(out.length!==size||crc!==checkCrc(out))throw Error('ZIP 文件校验失败，请重新下载');
    return out;
  };
  const files=[],skips=[];
  for(const entry of entries){
    const name=entry.name, base=name.replace(/\.[^.]+$/,'').toLowerCase();
    const ext=name.split('.').pop().toLowerCase();
    const supported=/^(pdf|ofd|png|jpe?g|webp)$/.test(ext);
    if(!supported || (ext!=='pdf' && names.has(base+'.pdf')) ||
      (!['ofd','pdf'].includes(ext)&&names.has(base+'.ofd'))){
      skips.push(name);
      continue;
    }
    const f=new File([await unpack(entry)],name.split('/').pop());
    f.archivePath=name;
    files.push(f);
  }
  return {files,skips};
}
