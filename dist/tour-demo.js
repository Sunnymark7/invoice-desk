const samples = [
  { name:'示例 · 办公耗材.pdf', title:'电子发票（增值税专用发票）', lines:['发票号码：00000000000000000001','开票日期：2026年10月12日','购买方信息','名称：虚拟报销单位有限公司','销售方信息','名称：示例办公用品有限公司','项目名称：办公耗材','不含税金额：¥100.00','税率：13%','税额合计：¥13.00','（小写）¥113.00'] },
  { name:'示例 · 交通发票.pdf', title:'电子发票（普通发票）', lines:['发票号码：00000000000000000002','开票日期：2026年10月08日','购买方信息','名称：虚拟报销单位有限公司','销售方信息','名称：示例出行有限公司','项目名称：旅客运输服务','（小写）¥36.50'] },
  { name:'示例 · 交通附件.pdf', title:'滴滴出行-行程单', lines:['乘车人：示例乘客','行程日期：2026年10月08日','行程：示例站 → 示例办公区','本页作为交通发票的附件'] }
];

export async function createTourFiles(PDFDocument) {
  return Promise.all(samples.map(async ({name,title,lines}) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1000; canvas.height = 660;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle='#fffdf7';
    ctx.fillRect(0,0,1000,660);
    ctx.strokeStyle='#c9ad70';
    ctx.lineWidth=2;
    ctx.strokeRect(28,28,944,604);
    ctx.fillStyle='#7f5522';
    ctx.font='bold 34px Microsoft YaHei, sans-serif';
    ctx.fillText(title,56,93);
    ctx.fillStyle='#ae563c';
    ctx.font='bold 23px Microsoft YaHei, sans-serif';
    ctx.fillText('虚拟示例 · 仅供操作演练',56,135);
    ctx.fillStyle='#26342e';
    ctx.font='25px Microsoft YaHei, sans-serif';
    lines.forEach((line,index)=>ctx.fillText(line,56,190+index*39));
    const image=await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('示例票面生成失败')),'image/jpeg',.9));
    const pdf=await PDFDocument.create();
    const jpg=await pdf.embedJpg(await image.arrayBuffer());
    pdf.addPage([750,495]).drawImage(jpg,{x:0,y:0,width:750,height:495});
    const bytes=await pdf.save();
    return {file:new File([bytes],name,{type:'application/pdf'}),texts:[[title,...lines].join('\n')]};
  }));
}
