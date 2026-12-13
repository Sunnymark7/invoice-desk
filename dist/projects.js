export function mountProjects({getProjects,run,sourceIds,locked,notify,openExport}) {
  const el=id=>document.getElementById(id);
  const modal=el('projectsDialog'), list=el('projectList'), form=el('projectForm'), message=el('projectMessage');
  const currency=new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'});
  let archive=false, editing='', copyMode=false, busy=false, confirmRemove='', ids=[];
  function node(tag,text,style) {
    const n=document.createElement(tag);
    n.textContent=text;
    if(style)n.className=style;
    return n;
  }
  function button(label,click,style='') {
    const b=node('button',label,style);
    b.type='button';
    b.addEventListener('click',click);
    return b;
  }
  function entry(item,active) {
    const row=node('article','','project-entry');
    const stats=item.stats;
    const top=node('div','','project-row');
    top.append(node('h3',item.name));
    if(item.id)top.append(node('small',item.status,'project-state'));
    if(active) {
      row.classList.add('current');
      top.append(node('small','当前','project-current'));
    }
    if(item.id && !archive)top.append(button('编辑',()=>{edit(item);el('projectName').focus();}));
    row.append(top);
    if(item.note)row.append(node('p',item.note,'project-note'));
    const summary=node('div','','project-row');
    summary.append(node('strong',currency.format(stats.cents/100)),node('span',stats.count+' 条'));
    if(stats.attachments)summary.append(node('span','附件 '+stats.attachments));
    if(stats.pending)summary.append(node('span',stats.pending+' 待核对','project-pending'));
    row.append(summary);
    const actions=node('div','','project-row project-actions');
    if(archive) {
      if(confirmRemove===item.id) {
        actions.append(node('span','永久删除此项目及本机副本？','project-pending'),
          button('取消',()=>{confirmRemove='';draw();}),
          button('确认删除',()=>apply({type:'remove',id:item.id}),'project-danger'));
      } else actions.append(button('删除',()=>{confirmRemove=item.id;draw();},'project-danger'),
        button('恢复项目',()=>apply({type:'restore',id:item.id}),'project-open'));
    } else {
      if(item.id)actions.append(button('归档',()=>apply({type:'archive',id:item.id})));
      if(!copyMode && stats.count)actions.append(button('导出',()=>{
        if(active){modal.close();openExport();}
        else void apply({type:'open',id:item.id,exportAfter:true});
      }));
      if(copyMode)actions.append(button('复制到此项目',()=>apply({type:'add',id:item.id,selection:ids}),'project-open'));
      else actions.append(button(active?'继续整理':'打开',()=>active?modal.close():apply({type:'open',id:item.id}),'project-open'));
    }
    row.append(actions);
    return row;
  }
  function draw() {
    const {active,items,inbox}=getProjects();
    const q=el('projectSearch').value.trim().toLowerCase();
    el('projectsActive').setAttribute('aria-pressed',String(!archive));
    el('projectsArchived').setAttribute('aria-pressed',String(archive));
    const all=[...items].sort((a,b)=>b.updated-a.updated);
    if(!copyMode)all.unshift({id:'',name:'临时批次',archived:false,stats:inbox});
    const rows=all.filter(item=>item.archived===archive && (!copyMode||item.id!==active) &&
      [item.name,item.note,item.status].some(t=>t?.toLowerCase().includes(q)));
    list.replaceChildren(...rows.map(item=>entry(item,item.id===active)));
    if(!rows.length)list.append(node('p',q?'未找到匹配项目':archive?'暂无归档项目':'暂无其他项目，可在右侧新建','project-empty'));
  }
  function edit(item) {
    editing=item?.id || '';
    el('projectHeading').textContent=editing?'编辑项目':'新建项目';
    el('projectName').value=item?.name || '';
    el('projectNote').value=item?.note || '';
    el('projectStatus').value=item?.status || '整理中';
    el('projectCopyRow').hidden=!!editing || !ids.length;
    el('projectCopyRow').querySelector('span').textContent='复制'+(copyMode?'已选':'当前')+' '+ids.length+' 条票据';
    el('projectCopy').checked=copyMode;
    el('projectCopy').disabled=copyMode;
    el('projectSubmit').textContent=editing?'保存修改':'创建并打开';
    message.textContent='';
  }
  async function apply(action) {
    if(busy)return;
    busy=true;
    message.textContent='正在保存…';
    const previousFocus=document.activeElement;
    modal.querySelector('.projects-content').inert=true;
    el('newProject').disabled=el('closeProjects').disabled=true;
    try {
      const result=await run(action);
      if(result.switched) {
        modal.close();
        if(action.exportAfter)openExport();
        if(result.added)notify('已复制 '+result.added+' 条'+(result.skipped?'，跳过重复 '+result.skipped+' 条':''));
      } else {
        confirmRemove='';
        if(action.type==='restore')archive=false;
        edit(); draw();
        message.textContent={archive:'已归档',edit:'已保存',remove:'已删除',restore:'已恢复'}[action.type];
      }
    } catch(error) {
      message.textContent=error.name==='QuotaExceededError'?'本机空间不足，未切换项目':error.message || '项目保存失败';
      message.scrollIntoView({block:'nearest'});
    } finally {
      busy=false;
      modal.querySelector('.projects-content').inert=false;
      el('newProject').disabled=el('closeProjects').disabled=false;
      if(modal.open)(previousFocus?.isConnected ? previousFocus : el('projectSearch')).focus({preventScroll:true});
    }
  }
  function open(copy) {
    if(locked() || busy || modal.open)return;
    archive=false;copyMode=copy;confirmRemove='';
    ids=sourceIds(copy);
    if(copy && !ids.length)return;
    el('projectsTitle').textContent=copy?'加入项目 · 已选 '+ids.length+' 条':'项目管理';
    el('projectSearch').value='';
    el('projectsArchived').hidden=copy;
    el('projectsActive').textContent=copy?'可选项目':'使用中';
    edit();draw();modal.showModal();list.scrollTop=form.scrollTop=0;
  }
  el('homeProjects').addEventListener('click',()=>open(false));
  el('batchProjects').addEventListener('click',()=>open(false));
  el('projectSelected').addEventListener('click',()=>open(true));
  el('closeProjects').addEventListener('click',()=>modal.close());
  modal.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  modal.addEventListener('close',()=>{list.replaceChildren();form.reset();});
  el('projectSearch').addEventListener('input',()=>{confirmRemove='';draw();});
  el('newProject').addEventListener('click',()=>{edit();el('projectName').focus();});
  for(const id of ['projectsActive','projectsArchived'])el(id).addEventListener('click',()=>{
    archive=id==='projectsArchived';confirmRemove='';draw();
  });
  form.addEventListener('submit',event=>{
    event.preventDefault();
    const values={name:el('projectName').value,status:el('projectStatus').value,note:el('projectNote').value};
    void apply({type:editing?'edit':'create',id:editing,values,selection:!editing && el('projectCopy').checked?ids:[]});
  });
}
