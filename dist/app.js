import { travelEvidence, travelInvoiceFields, matchTravel } from './travel.js?v=0416';
import { readArchive } from './import-zip.js?v=0416';
import { cachedShared, checkShared, sharedQuota } from './shared-verification.js?v=0416';
import * as pdfjsLib from './vendor/pdf.min.mjs';
import { getDocument as getOfdDocument } from './vendor/ofdjs.js';
import { loadDraft, saveDraft, deleteDraft, getProjects, changeProject } from './draft-store.js?v=0414';
import { exportPrefix, projectStats } from './project-data.js?v=0414';
import { mountProjects } from './projects.js?v=0414';
import { extractFinance, financeKey, invoiceTypeLabels, financeAssessment, financeNeedsReview, financialTotals, verificationLabel, verificationKey, verificationResult, migrateVerification, financeOriginalFile, isFinanceAttachment, apiIdentity, apiVerification, planVerification, wasUnsentShared } from './finance.js?v=0416';
import { createScanReader } from './ocr-client.js?v=20261213-v0410';
import { clipboardFiles, isTextPasteTarget } from './import-clipboard.js?v=20261125-finance-page';
import { auditInvoices } from './audit-plugin.js?v=20261213-v0410';
import { makeWorkbook, zip } from './workbook.js?v=20261130-v045';
import { createGuide, createTour, tourPlan, tourSeen, markTourSeen } from './tour.js?v=0414';
import { createTourFiles } from './tour-demo.js?v=20261130-v047';
import { createMileageScanner } from './mileage-scan.js?v=20261213-v0410';
import { hasMileageLabel, isMileageRecord, mileageCents, mileageFields, parseKilometres, parseMileageText } from './mileage.js?v=20261213-v0410';

pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';

const routeParams = new URLSearchParams(window.location.search);
const tourDemo = routeParams.get('tour') === 'demo';
const state = { files: [], records: [], units: [], skippedPages: 0, duplicatePages: 0, invoiceKeys: new Set(), busy: false, exporting: false, exportKind: '', restoring: false, updating: false, activeView: 'review' };
const canvasTasks = new WeakMap();
const thumbnailCache = new Map();
let sharedOcrWorker = null;
let ocrInitializing = null;
let thumbnailObserver;
let thumbnailQueue = Promise.resolve();
const deletedPages = [];
let reviewFilter = 'all';
let reviewType = '';
let orderMode = 'import';
let secondarySort = 'none';
let layoutMode = 'grid';
const viewScaleStorageKey = 'invoice-desk.view-scale';
let preferredViewScale = readStoredViewScale();
let viewScale = preferredViewScale ?? 80;
const invoiceFieldStorageKey = 'invoice-desk.hidden-invoice-fields';
const invoiceFieldLabels = { title: 'PDF 标题', company: '公司名称', date: '开票时间' };
const hiddenInvoiceFields = readStoredHiddenInvoiceFields();
const selectedRecords = new Set();
const detailColumns = [
  ['position', '批次序号'], ['date', '开票日期'], ['amount', '报销金额（元）'], ['pdf-pages', '合并 PDF 页码'],
  ['category', '票据类别'], ['company', '销售方'], ['number', '发票号码或凭证号'], ['included', '是否计入合计'],
  ['face-amount', '票面金额（元）'], ['source', '来源文件'], ['status', '识别状态'],
  ['company', '购买方（发票抬头）'], ['tax-id', '购买方税号'], ['buyer-status', '购买方核对状态']
];
const detailAmountIndex = detailColumns.findIndex(([key]) => key === 'amount');
let selectionAnchor = '';
let previewDirty = false;
let previewRecordScope = null;
let replacementTargetId = '';
let detailSnapshot = null;
let detailsSubmissionView = false;
let tour;
let importActivity = null, verificationActivity = null;
const batchNoticeDuration = 8000;
let importNoticeTimer, deleteNoticeTimer, visibleDeletion;
const detailSelection = new Set();
let buyerCheckState = null;
let financeRecordId = '';
let financeDirty = false;
let financeVerificationTarget = null;
let financeRenderRevision = 0;
let financeApiBusy=false,financeApiConfigured=false,financeApiGeneration=0;
let verificationSingleId = '', verificationChannel = '', quotaGeneration = 0, quotaStatus = '';
const sharedEnabled = () => !tourDemo && (window.location.origin === 'https://sunnymark7.github.io' || Boolean(window.invoiceDesktop?.verifyInvoice));
const usingShared = () => !financeApiConfigured || verificationChannel === 'shared';
let financeCacheState='loading',financeBatchLast='',financeFormRecordId='',financeNoteOpen=false;
const financeSkipLabels={handled:'已有记录',attachments:'辅助凭证',invalid:'字段待核对',duplicates:'同票重复'};
const financePreviewState = { zoom:1, x:0, y:0, rotation:0, unitId:'' };
let previewRenderRevision = 0;
let projectName='', projectPrefix='';
let draftDirty = false;
let draftTimer;
let draftRevision = 0;
let draftWrites = Promise.resolve();
let resizeTimer;
const previewState = { zoom: 1, x: 0, y: 0, dragging: false, startX: 0, startY: 0, originX: 0, originY: 0, unitId: '', rotation: 0 };
const editPreviewState = { zoom: 1, x: 0, y: 0, dragging: false, startX: 0, startY: 0, originX: 0, originY: 0, rotation: 0 };
const el = (id) => document.getElementById(id);
const money = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const isLocked = () => state.busy || state.exporting || state.restoring || state.updating || financeApiBusy;
const canInspectFinance = () => !isLocked() || financeApiBusy || Boolean(importActivity?.running);
const dropZone = el('dropZone');
const fileInput = el('fileInput');
function chooseInvoices() {
  if(isLocked())return;
  if(tourDemo)void loadTourExamples();
  else fileInput.click();
}
dropZone.addEventListener('click', event => { if (event.target !== fileInput) chooseInvoices(); });
el('reviewSearch').addEventListener('input', () => { renderInvoiceTable(); el('searchToggleButton').classList.toggle('has-query', Boolean(el('reviewSearch').value.trim())); });
let searchExpanded = false;
let searchCloseTimer;
function updateSearchGeometry() {
  const control = el('searchControl');
  const button = el('searchToggleButton').getBoundingClientRect();
  control.style.setProperty('--search-open-width', `${Math.max(button.width, Math.min(320, button.right - 16))}px`);
}
function setSearchExpanded(open) {
  clearTimeout(searchCloseTimer);
  searchExpanded = open;
  const control = el('searchControl'), popover = el('searchPopover');
  el('searchToggleButton').setAttribute('aria-expanded', String(open));
  if (open) {
    updateSearchGeometry();
    popover.hidden = false;
    popover.inert = false;
    void popover.offsetWidth;
    control.classList.add('is-expanded');
    el('reviewSearch').focus({ preventScroll: true });
  } else {
    control.classList.remove('is-expanded');
    popover.inert = true;
    searchCloseTimer = setTimeout(() => { if (!searchExpanded) popover.hidden = true; }, 380);
  }
}
el('searchToggleButton').addEventListener('click', () => setSearchExpanded(!searchExpanded));
el('clearSearchButton').addEventListener('click', () => { el('reviewSearch').value = ''; renderInvoiceTable(); el('searchToggleButton').classList.remove('has-query'); el('reviewSearch').focus(); });
document.addEventListener('pointerdown', event => { if (searchExpanded && !event.target.closest?.('#searchControl')) setSearchExpanded(false); });
el('searchControl').addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !searchExpanded) return;
  event.preventDefault();
  event.stopPropagation();
  setSearchExpanded(false);
  el('searchToggleButton').focus({ preventScroll: true });
});
el('searchControl').addEventListener('focusout', event => {
  if (searchExpanded && !event.relatedTarget?.closest?.('#searchControl')) setSearchExpanded(false);
});
document.querySelectorAll('[data-filter]').forEach(button => button.addEventListener('click', () => {
  reviewFilter = button.dataset.filter;
  renderInvoiceTable();
}));
el('reviewTypeSelect').addEventListener('change', event => {
  reviewType = event.target.value;
  renderInvoiceTable();
});
el('mileageBatchVehicle').addEventListener('change', event => {
  const vehicle = event.target.value;
  event.target.value = '';
  if (isLocked() || !vehicle) return;
  const changes = visibleInvoiceRecords().filter(record => isMileageRecord(record) && record.mileage.vehicle !== vehicle);
  if (!changes.length) return;
  const recheck = changes.filter(record => record.mileage.kind === 'planned' && record.confirmed).length;
  for (const record of changes) {
    Object.assign(record, mileageFields({...record.mileage, vehicle}, false));
  }
  render();
  if (recheck) toast(`${recheck} 条路线规划已更换车型，请重新核对后计入补贴`);
});
fileInput.addEventListener('change', () => addFiles(fileInput.files));
['replacementInput', 'previewReplacementInput'].forEach(id => el(id).addEventListener('change', event => {
  const file = event.target.files?.[0];
  const targetId = replacementTargetId;
  event.target.value = '';
  replacementTargetId = '';
  if (file && targetId) replaceInvoice(targetId, file);
}));
el('previewReplaceButton').addEventListener('click', () => {
  const unit = state.units.find(unit => unit.id === previewState.unitId);
  if (unit) requestInvoiceReplacement(unit.recordId);
});
el('previewUndoReplaceButton').addEventListener('click', undoPageDelete);
el('previewBuyerCheckButton').addEventListener('click', () => {
  const recordId = state.units.find(unit => unit.id === previewState.unitId)?.recordId;
  if (recordId) openBuyerCheck('check', false, recordId);
});
let fileDragDepth = 0;
function setWindowFileHover(active) { el('windowDropHint').hidden = !active || el('feedbackDialog').open || el('projectsDialog').open; }
function isFileDrag(event) { return [...(event.dataTransfer?.types || [])].includes('Files'); }
document.addEventListener('dragenter', event => {
  if (!isFileDrag(event) || window.invoiceDesktop?.nativeDrops) return;
  event.preventDefault(); fileDragDepth += 1; setWindowFileHover(true);
});
document.addEventListener('dragover', event => {
  if (!isFileDrag(event) || window.invoiceDesktop?.nativeDrops) return;
  event.preventDefault(); event.dataTransfer.dropEffect = (el('feedbackDialog').open || el('projectsDialog').open) ? 'none' : 'copy';
});
document.addEventListener('dragleave', event => {
  if (!isFileDrag(event) || window.invoiceDesktop?.nativeDrops) return;
  fileDragDepth = Math.max(0, fileDragDepth - 1);
  if (!fileDragDepth) setWindowFileHover(false);
});
document.addEventListener('drop', event => {
  if (!isFileDrag(event) || window.invoiceDesktop?.nativeDrops) return;
  event.preventDefault(); fileDragDepth = 0; setWindowFileHover(false);
  addFiles(event.dataTransfer.files);
});
window.addEventListener('blur', () => { fileDragDepth = 0; setWindowFileHover(false); });
if (window.invoiceDesktop?.onFilesDropped) {
  window.invoiceDesktop.onFilesDropped(files => addFiles(files), setWindowFileHover,
    error => toast(`拖入文件失败：${error.message || error}`), () => !el('feedbackDialog').open && !el('projectsDialog').open).catch(error => {
      console.warn('native file drop', error);
      toast('窗口拖入暂不可用，可点击导入区域选择文件');
    });
}

let scaleCloseTimer;
let scaleLeaveTimer;
let scaleDragging = false;
let scaleExpanded = false;
let scaleHoverGuard = false;
function setScaleExpanded(open, animate = true) {
  const control = el('cardScaleControl'), panel = el('viewScalePopover');
  clearTimeout(scaleCloseTimer);
  clearTimeout(scaleLeaveTimer);
  scaleLeaveTimer = null;
  control.classList.toggle('is-instant', !animate);
  scaleExpanded = open;
  el('viewScaleButton').setAttribute('aria-expanded', String(open));
  if (open) {
    control.classList.add('is-panel-visible');
    panel.hidden = false;
    panel.inert = false;
    control.classList.add('is-measuring');
    positionScalePopover();
    void panel.offsetHeight;
    control.classList.add('is-expanded');
    control.classList.remove('is-measuring');
  } else {
    scaleHoverGuard = false;
    panel.inert = true;
    control.classList.remove('is-expanded');
    control.classList.remove('thumb-hover');
    const delay = animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 200 : 0;
    scaleCloseTimer = setTimeout(() => {
      if (!scaleExpanded) { panel.hidden = true; control.classList.remove('is-panel-visible'); }
    }, delay);
  }
}
function positionScalePopover() {
  const control = el('cardScaleControl'), panel = el('viewScalePopover');
  if (panel.hidden) return;
  const anchor = control.getBoundingClientRect();
  const left = Math.min(Math.max(8, anchor.left + anchor.width / 2 - 35), Math.max(8, window.innerWidth - panel.offsetWidth - 8));
  const top = Math.min(Math.max(8, anchor.top + anchor.height / 2 - 18), Math.max(8, window.innerHeight - panel.offsetHeight - 8));
  panel.style.left = `${left - anchor.left}px`;
  panel.style.top = `${top - anchor.top}px`;
  panel.style.setProperty('--scale-origin-x', `${anchor.width / 2 - (left - anchor.left)}px`);
  panel.style.setProperty('--scale-origin-y', `${anchor.height / 2 - (top - anchor.top)}px`);
}
function isWithinScaleControl(event) {
  const boxes = [el('cardScaleControl').getBoundingClientRect(), el('viewScalePopover').getBoundingClientRect(), el('resetViewScaleButton').getBoundingClientRect()];
  return boxes.some(box => event.clientX >= box.left - 12 && event.clientX <= box.right + 12 && event.clientY >= box.top - 12 && event.clientY <= box.bottom + 12);
}
function scheduleScaleClose() {
  if (scaleLeaveTimer || scaleDragging) return;
  scaleLeaveTimer = setTimeout(() => {
    scaleLeaveTimer = null;
    if (!scaleDragging && !el('cardScaleControl').contains(document.activeElement)) setScaleExpanded(false);
  }, 160);
}
el('viewScaleButton').addEventListener('pointerenter', event => {
  if (event.pointerType !== 'touch' && !scaleExpanded) { scaleHoverGuard = true; setScaleExpanded(true); }
});
el('viewScaleButton').addEventListener('click', event => {
  // Hover already opens it for a mouse; keyboard activation can toggle it.
  const toggle = event.detail === 0 || event.pointerType === 'touch';
  setScaleExpanded(toggle ? !scaleExpanded : true, event.detail !== 0);
});
el('cardScaleControl').addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !scaleExpanded) return;
  event.preventDefault();
  event.stopPropagation();
  setScaleExpanded(false, false);
  el('viewScaleButton').focus({ preventScroll: true });
});
el('viewScaleRange').addEventListener('input', event => applyViewScale(event.target.value));
function updateScaleThumbHover(event) {
  const panel = el('viewScalePopover').getBoundingClientRect();
  const axisX = parseFloat(el('viewScalePopover').style.getPropertyValue('--scale-origin-x')) || 35;
  const thumbY = panel.top + (160 - viewScale) * 1.42 + 30;
  el('cardScaleControl').classList.toggle('thumb-hover', scaleExpanded && Math.hypot(event.clientX - panel.left - axisX, event.clientY - thumbY) <= 14);
}
el('viewScaleRange').addEventListener('pointerenter', updateScaleThumbHover);
el('viewScaleRange').addEventListener('pointermove', updateScaleThumbHover);
el('viewScaleRange').addEventListener('pointerleave', () => el('cardScaleControl').classList.remove('thumb-hover'));
el('viewScaleRange').addEventListener('pointerdown', () => { scaleDragging = true; el('cardScaleControl').classList.add('is-scale-dragging'); });
el('resetViewScaleButton').addEventListener('click', () => applyViewScale(100));
function applyScaleEndpoint(value, event) {
  if (scaleHoverGuard && event.detail !== 0) return;
  applyViewScale(value);
}
el('scaleMaxButton').addEventListener('click', event => applyScaleEndpoint(160, event));
el('scaleMinButton').addEventListener('click', event => applyScaleEndpoint(60, event));
document.querySelectorAll('[data-invoice-field-toggle]').forEach(button => button.addEventListener('click', () => {
  const field = button.dataset.invoiceFieldToggle;
  if (hiddenInvoiceFields.has(field)) hiddenInvoiceFields.delete(field);
  else hiddenInvoiceFields.add(field);
  applyInvoiceFieldVisibility(true);
}));
document.addEventListener('pointermove', event => {
  if (!scaleExpanded || scaleDragging) return;
  if (scaleHoverGuard) {
    const box = el('cardScaleControl').getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) scaleHoverGuard = false;
  }
  if (isWithinScaleControl(event)) { clearTimeout(scaleLeaveTimer); scaleLeaveTimer = null; }
  else scheduleScaleClose();
});
document.addEventListener('pointerup', event => { if (scaleDragging) { scaleDragging = false; el('cardScaleControl').classList.remove('is-scale-dragging'); updateScaleThumbHover(event); if (!isWithinScaleControl(event)) scheduleScaleClose(); } });
el('cardScaleControl').addEventListener('focusout', event => { if (scaleExpanded && !el('cardScaleControl').contains(event.relatedTarget)) scheduleScaleClose(); });
document.addEventListener('pointercancel', () => { scaleDragging = false; el('cardScaleControl').classList.remove('is-scale-dragging'); setScaleExpanded(false); });
document.addEventListener('pointerdown', event => { if (!event.target.closest?.('#cardScaleControl') && scaleExpanded) setScaleExpanded(false); });

el('selectAllButton').addEventListener('click', toggleAllVisibleInvoices);
el('clearSelectionButton').addEventListener('click', clearSelection);
el('revealSelectionButton').addEventListener('click', revealSelection);
el('mergeSelectedButton').addEventListener('click', () => openBuyerCheck('pdf', true));
el('deleteSelectedButton').addEventListener('click', deleteSelectedInvoices);
el('undoEmptyDeleteButton').addEventListener('click', undoPageDelete);
el('dismissDeleteNoticeButton').addEventListener('click', dismissDeleteNotice);
el('dismissUndoEmptyToastButton').addEventListener('click', dismissDeleteNotice);
document.addEventListener('keydown', event => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && state.activeView !== 'finance' && !document.querySelector('dialog[open]') && !event.target?.closest?.('input,select,textarea,dialog') && deletedPages.length) { event.preventDefault(); undoPageDelete(); } });
el('addMoreButton').addEventListener('click',chooseInvoices);
el('continueImportButton').addEventListener('click',chooseInvoices);
el('reviewPendingButton').addEventListener('click', focusPendingReviews);
document.addEventListener('pointerdown', event => { if (!event.target.closest?.('#batchTools')) closeSortPanel(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeSortPanel(); });
function closeSortPanel() {}
el('copyTotalButton').addEventListener('click', copyTotalAmount);
el('copyTotalButton').addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); copyTotalAmount(); } });
el('exportButton').addEventListener('click', openDetails);
el('closeDetailsButton').addEventListener('click', () => el('detailsDialog').close());
el('detailsReviewView').addEventListener('click',()=>setDetailsView(false));
el('detailsSubmissionView').addEventListener('click',()=>setDetailsView(true));
el('detailsDialog').addEventListener('close', () => {
  detailSnapshot = null;
  detailSelection.clear();
  tour?.advance('submission','finance');
  tour?.advance('detailsClose','finance');
});
el('detailsDownloadButton').addEventListener('click', openBatchExport);
el('detailsBuyerCheckButton').addEventListener('click', () => openBuyerCheck('check'));
el('detailsCopyAllButton').addEventListener('click', () => copyDetails(false));
el('detailsCopySelectedButton').addEventListener('click', () => copyDetails(true));
el('detailsSelectAll').addEventListener('change', event => {
  detailSelection.clear();
  if (event.target.checked) detailSnapshot?.entries.forEach((_, index) => detailSelection.add(index));
  el('detailsTable').querySelectorAll('[data-detail-index]').forEach(input => { input.checked = detailSelection.has(Number(input.dataset.detailIndex)); });
  updateDetailSelection();
});
el('detailsTable').addEventListener('change', event => {
  const input = event.target.closest?.('[data-detail-index]');
  if (!input) return;
  const index = Number(input.dataset.detailIndex);
  if (input.checked) detailSelection.add(index); else detailSelection.delete(index);
  updateDetailSelection();
});
el('clearBatchButton').addEventListener('click', clearAll);
el('mergeButton').addEventListener('click', openBatchExport);
el('batchExportCancel').addEventListener('click', () => el('batchExportDialog').close());
for (const id of ['batchPdf','batchExcel']) el(id).addEventListener('change', () => {
  updateBatchExport();
  if (!el('batchExportContinue').disabled) tour?.advance('formats','confirm');
});
el('batchExportDialog').addEventListener('close', () => {
  tour?.advance('formats','export');
  tour?.advance('confirm','export');
});
el('batchExportContinue').addEventListener('click', () => {
  const formats = {pdf:el('batchPdf').checked && !el('batchPdf').disabled, excel:el('batchExcel').checked};
  if (isLocked() || (!formats.pdf && !formats.excel)) return;
  el('batchExportDialog').close();
  openBuyerCheck('batch',false,'',formats);
  tour?.advance('formats','delivery');
  tour?.advance('confirm','delivery');
});
el('closeBuyerCheckButton').addEventListener('click', () => el('buyerCheckDialog').close());
el('buyerCheckDialog').addEventListener('close', () => {
  buyerCheckState = null;
  tour?.advance('delivery','export');
});
['expectedBuyer', 'expectedBuyerTaxId'].forEach(id => el(id).addEventListener('input', renderBuyerCheck));
el('buyerCheckList').addEventListener('click', event => {
  const confirmButton = event.target.closest?.('[data-confirm-buyer]');
  if (confirmButton) return confirmBuyerRecord(confirmButton.dataset.confirmBuyer);
  const button = event.target.closest?.('[data-review-buyer]');
  if (!button) return;
  el('buyerCheckDialog').close();
  el('detailsDialog').close();
  openEdit(button.dataset.reviewBuyer);
});
el('confirmBuyerExportButton').addEventListener('click', () => {
  const action = buyerCheckState;
  if (!action || isLocked()) return;
  el('buyerCheckDialog').close();
  if(tourDemo){
    tour?.advance('delivery','done');
    return;
  }
  if (action.kind === 'pdf') mergePdfs(action.selectedOnly);
  else if (action.kind === 'xlsx') exportDetailsWorkbook(action.workbookSnapshot);
  else if (action.kind === 'batch') exportBatch(action.formats,action.workbookSnapshot);
});
el('saveEdit').addEventListener('click', saveEdit);
el('financeButton').addEventListener('click', openFinance);
el('closeFinanceButton').addEventListener('click', closeFinance);
window.addEventListener('hashchange', syncFinanceRoute);
el('financePreviewButton').addEventListener('click', () => {
  if (financeDirty) { el('financeMessage').textContent = '请先保存或重置财务修改'; return; }
  if (isLocked()) return;
  const unit = state.units.find(unit => unit.id === financePreviewState.unitId && unit.recordId === financeRecordId)
    || state.units.find(unit => unit.recordId === financeRecordId);
  if (unit) void openPreview(unit.id);
  else openEdit(financeRecordId);
});
el('financeFilter').addEventListener('change', () => {
  if(financeDirty||!canInspectFinance()){el('financeFilter').value=el('financeFilter').dataset.applied || 'all';el('financeMessage').textContent='请先保存或重置修改，等待处理结束后切换分类';return;}
  el('financeFilter').dataset.applied=el('financeFilter').value;
  if(!financeVisibleRecords(false).some(record=>record.id===financeRecordId))financeRecordId='';
  renderFinance();
  tour?.advance('financeFilter','financeBack');
});
el('financeList').addEventListener('click', event => {
  const button = event.target.closest?.('[data-finance-record]');
  if (!button) return;
  if (financeDirty || !canInspectFinance()) { el('financeMessage').textContent = '请先保存或重置当前修改，等待处理结束'; return; }
  financeRecordId = button.dataset.financeRecord;
  renderFinance(); loadFinanceForm();
});
el('financeForm').addEventListener('input', () => { financeDirty = true; el('financeMessage').textContent = '财务修改尚未保存'; });
el('financeForm').addEventListener('change', () => { financeDirty = true; el('financeMessage').textContent = '财务修改尚未保存'; });
el('financeDecision').addEventListener('change',updateFinanceDecisionFields);
el('financeAddNote').addEventListener('click',()=>{financeNoteOpen=true;updateFinanceDecisionFields();el('financeNote').focus();});
el('financeForm').addEventListener('submit', event => { event.preventDefault(); saveFinance(); });
el('financeSaveNext').addEventListener('click', () => saveFinance(true));
document.addEventListener('keydown', handleFinanceShortcut);
if (typeof ResizeObserver !== 'undefined') {
  // Progress panels opening or closing can resize the stage without a window resize.
  new ResizeObserver(() => {
    clearTimeout(financePreviewState.refitTimer);
    if (state.activeView === 'finance') financePreviewState.refitTimer = setTimeout(renderFinanceOriginal, 120);
  }).observe(el('financeStage'));
}
el('financeResetButton').addEventListener('click', loadFinanceForm);
el('financeExportButton').addEventListener('click', exportFinanceWorkbook);
el('financeRetryButton').addEventListener('click', retryRecordRecognition);
el('financeCopyButton').addEventListener('click', copyVerificationFields);
el('financeOfficialLink').addEventListener('click',openOfficialVerification);
el('financeRecordVerification').addEventListener('click',openVerificationResult);
el('financeApiVerify').addEventListener('click',()=>openVerificationPlan(financeRecordId));
el('financeApiBatch').addEventListener('click',()=>void runApiVerification(!verificationSingleId));
el('financeApiToolsButton').addEventListener('click',()=>openVerificationPlan());
el('financeChannel').addEventListener('change',event=>{
  verificationChannel=event.target.value;
  renderFinanceBatchPlan();
  void refreshQuota();
});
el('financeProviderLink').addEventListener('click', async event=>{
  if (!window.invoiceDesktop) return;
  event.preventDefault();
  try { await window.invoiceDesktop.openLemonPortal(); }
  catch { el('financeApiConfigMessage').textContent='浏览器打开失败，请访问 https://www.nmy.cn/'; }
});
el('verificationIssues').addEventListener('click',()=>{
  if (financeDirty || !canInspectFinance()) return showFinanceMessage('请先保存或重置修改');
  const filter = el('financeFilter');
  filter.value = filter.dataset.applied = 'verification-issue';
  financeRecordId = financeVisibleRecords(false)[0]?.id || '';
  renderFinance(); loadFinanceForm(); revealCurrentFinanceRecord(); setFinancePane('fields');
});
el('financeToolsClose').addEventListener('click',()=>el('financeToolsDialog').close());
el('recognitionDismiss').addEventListener('click', dismissImportNotice);
el('financeImportDismiss').addEventListener('click', dismissImportNotice);
el('verificationDismiss').addEventListener('click',dismissVerificationNotice);
el('recognitionLatest').addEventListener('click',()=>{
  const unit=state.units.find(unit=>unit.fileId===importActivity?.latestId && (!importActivity.latestPage || importActivity.latestPage===unit.page));
  if(unit)void openPreview(unit.id);
});
el('financeImportLatest').addEventListener('click',()=>{
  const record=financeRecords().find(record=>record.fileId===importActivity?.latestId && (!importActivity.latestPage || record.page===importActivity.latestPage));
  if(record)inspectFinanceResult(record.id);
});
el('verificationLatest').addEventListener('click',()=>inspectFinanceResult(verificationActivity?.latestId));
const canPractice = () => !tourDemo && !isLocked() && !previewDirty && !financeDirty && !el('tourWorkspace').open;
const showGuide = createGuide(openTourWorkspace, canPractice);
for (const id of ['startTourButton','featureGuideButton','financeGuideButton']) {
  el(id).addEventListener('click',()=>showGuide(el(id), id==='financeGuideButton' ? 'finance' : 'quick'));
}
let tourReturnFocus, tourReturnTopic;
el('tourLoadingClose').addEventListener('click',()=>el('tourWorkspace').close());
el('tourWorkspace').addEventListener('close',()=>{
  el('tourFrame').removeAttribute('src');
  markTourSeen();
  if (tourReturnTopic) showGuide(tourReturnFocus,tourReturnTopic);
  else tourReturnFocus?.focus({preventScroll:true});
  tourReturnFocus=tourReturnTopic=null;
});
window.addEventListener('message',event=>{
  if(event.origin!==window.location.origin || event.source!==el('tourFrame').contentWindow || !el('tourWorkspace').open)return;
  if(event.data==='invoice-tour:ready'){
    el('tourLoading').hidden=true;
    el('tourFrame').classList.add('is-ready');
    el('tourFrame').focus({preventScroll:true});
    return;
  }
  if(event.data?.type==='invoice-tour:menu') tourReturnTopic=tourPlan(event.data.topic).key;
  else if(event.data!=='invoice-tour:finish')return;
  el('tourWorkspace').close();
});

function openTourWorkspace(returnFocus,key){
  if(!canPractice())return;
  tourReturnFocus=returnFocus;
  el('tourLoading').hidden=false;
  el('tourFrame').classList.remove('is-ready');
  const params = new URLSearchParams({tour:'demo',lesson:tourPlan(key).key});
  if(window.invoiceDesktop)params.set('platform','desktop');
  el('tourFrame').src='?'+params;
  el('tourWorkspace').showModal();
}

let loadingTourExamples=false;
async function loadTourExamples(){
  if(!tourDemo||loadingTourExamples||isLocked())return;
  if(state.records.length)return toast('虚拟发票已加载，可以继续练习');
  loadingTourExamples=true;
  dropZone.disabled=true;
  try{
    const examples=await createTourFiles(window.PDFLib.PDFDocument);
    await addFiles(examples.map(item=>item.file),new Map(examples.map(item=>[item.file,item.texts])));
  }catch(error){console.error(error);toast('示例加载失败，请重试');}
  finally{loadingTourExamples=false;dropZone.disabled=false;}
}
el('financeApiSettings').addEventListener('click',openApiConfiguration);
el('financeApiCancel').addEventListener('click',()=>el('financeApiDialog').close());
el('financeApiConfigForm').addEventListener('submit',saveApiConfiguration);
el('financeVerified').addEventListener('change',updateVerificationAck);
el('financeResultForm').addEventListener('submit',event=>{event.preventDefault();saveVerificationResult();});
el('financeCloseResult').addEventListener('click',()=>el('financeVerificationDialog').close());
el('financeCancelResult').addEventListener('click',()=>el('financeVerificationDialog').close());
el('financeVerificationDialog').addEventListener('close',()=>{financeVerificationTarget=null;});
el('financeDownloadOriginal').addEventListener('click',downloadFinanceOriginal);
el('financeSingleExportButton').addEventListener('click', exportFinanceOriginal);
el('financeAddButton').addEventListener('click', () => { if(!isLocked()&&!financeDirty)chooseInvoices();else el('financeMessage').textContent='请先保存或重置修改，等待处理结束'; });
el('financePrevButton').addEventListener('click',()=>stepFinance(-1));
el('financeNextButton').addEventListener('click',()=>stepFinance(1));
el('financePageSelect').addEventListener('change',()=>{financePreviewState.unitId=el('financePageSelect').value;financePreviewState.rotation=0;resetFinanceTransform();renderFinanceOriginal();});
el('financeZoomIn').addEventListener('click',()=>setTransformZoom(financePreviewState,financePreviewState.zoom+.2,el('financeCanvas'),el('financeZoomReset')));
el('financeZoomOut').addEventListener('click',()=>setTransformZoom(financePreviewState,financePreviewState.zoom-.2,el('financeCanvas'),el('financeZoomReset')));
el('financeZoomReset').addEventListener('click',resetFinanceTransform);
el('financeRotate').addEventListener('click',()=>{financePreviewState.rotation=(financePreviewState.rotation+270)%360;resetFinanceTransform();renderFinanceOriginal();});
document.querySelectorAll('[data-finance-pane]').forEach(button=>button.addEventListener('click',()=>setFinancePane(button.dataset.financePane)));
document.addEventListener('paste',handleFilePaste);
document.querySelectorAll('[data-paste-image]').forEach(button=>button.addEventListener('click',pasteClipboardImage));
document.querySelectorAll('[data-layout]').forEach(button => button.addEventListener('click', () => { layoutMode = button.dataset.layout === 'grid' ? 'grid' : 'list'; renderInvoiceTable(); if (!isLocked() && state.files.length) scheduleDraftSave(); }));
el('secondarySortSelect').addEventListener('change', event => {
  secondarySort = event.target.value;
  const primary = getSortDefinition(orderMode);
  if (primary) sortInvoiceGroups(primary.field, primary.descending);
});
el('sortModeSelect').addEventListener('change', event => {
  if (event.target.value === 'date') sortByInvoiceDate();
  else if (event.target.value === 'date-desc') sortByInvoiceDate(false, true);
  else if (event.target.value === 'company') sortByCompanyName();
  else if (event.target.value === 'company-desc') sortByCompanyName(false, true);
  else if (event.target.value === 'amount') sortByPrice();
  else if (event.target.value === 'amount-desc') sortByPrice(false, true);
  else if (event.target.value === 'type') sortInvoiceGroups('type');
  else if (event.target.value === 'travel') { setOrderMode(orderMode); openTravelPlan(); }
  else if (event.target.value === 'paired') { autoArrangeFiles(); setOrderMode(orderMode); }
  else restoreImportOrder();
  closeSortPanel();
  tour?.advance('sort','delete');
});
el('closePreviewButton').addEventListener('click', closePreview);
el('previewDialog').addEventListener('cancel', event => { if (previewDirty) { event.preventDefault(); toast('有未保存的核对内容，请先保存或重置修改'); } });
el('previewPrevButton').addEventListener('click', () => stepPreview(-1));
el('previewNextButton').addEventListener('click', () => stepPreview(1));
el('previewPageForm').addEventListener('submit', event => { event.preventDefault(); jumpPreviewPage(); });
el('previewPageInput').addEventListener('change', jumpPreviewPage);
el('previewPageInput').addEventListener('focus', event => event.target.select());
el('previewPageInput').addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  updatePreviewNavigation();
  event.target.blur();
});
el('previewDialog').addEventListener('close', () => {
  previewRecordScope = null;
  previewRenderRevision += 1;
  const canvas = el('previewCanvas');
  canvasTasks.get(canvas)?.task?.cancel();
  canvasTasks.delete(canvas);
  previewStage.classList.remove('is-loading');
  previewStage.setAttribute('aria-busy', 'false');
  if(state.activeView==='finance'){renderFinance();loadFinanceForm();if (!el('financeForm').hidden) el('financePreviewButton').focus({preventScroll:true});return;}
  const focusTarget = state.records.length
    ? document.querySelector(`[data-unit-preview="${previewState.unitId}"]`) || document.querySelector(`[data-filter="${reviewFilter}"]`) || el('continueImportButton')
    : dropZone;
  focusTarget.focus({ preventScroll: true });
  tour?.advance('rotate','sort');
  tour?.advance('save','sort');
  tour?.advance('previewClose','sort');
});
el('zoomInButton').addEventListener('click', () => setPreviewZoom(previewState.zoom + .2));
el('zoomOutButton').addEventListener('click', () => setPreviewZoom(previewState.zoom - .2));
el('zoomResetButton').addEventListener('click', resetPreviewTransform);
el('rotatePreviewButton').addEventListener('click', rotateCurrentPreview);
el('undoPageDeleteButton').addEventListener('click', undoPageDelete);
el('previewForm').addEventListener('submit', event => { event.preventDefault(); savePreview(false); });
el('previewSaveNext').addEventListener('click', () => savePreview(true));
el('previewResetButton').addEventListener('click', resetPreviewForm);
function markPreviewDirty(event) {
  if (!event.target.closest('.preview-form-fields')) return;
  previewDirty = true;
  el('previewSaveHint').textContent = '有修改未保存';
}
el('previewForm').addEventListener('input', event => {
  markPreviewDirty(event);
  if (event.target.id === 'previewMileageKm' || event.target.id === 'previewMileageVehicle' || event.target.id === 'previewMileageAccepted') {
    if (event.target.id !== 'previewMileageAccepted') el('previewMileageAccepted').checked = false;
    updateMileagePreview();
  }
});
el('previewMileageChoices').addEventListener('change', event => {
  if (!event.target.value) return;
  el('previewMileageKm').value = event.target.value;
  el('previewMileageAccepted').checked = false;
  updateMileagePreview();
});
el('previewForm').addEventListener('change', markPreviewDirty);
window.addEventListener('beforeunload', event => {
  if(tourDemo)return;
  if (previewDirty || financeDirty || ((draftDirty || isLocked()) && state.files.length)) { event.preventDefault(); event.returnValue = ''; }
});
window.addEventListener('resize', () => {
  if (searchExpanded) updateSearchGeometry();
  if (scaleExpanded) positionScalePopover();
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(refitOpenPreview, 160);
});

const previewStage = el('previewStage');
setupPanZoom(previewStage, el('previewCanvas'), previewState, el('zoomResetButton'), { wheelZoom: false });
setupPreviewWheelNavigation(previewStage.closest('.preview-viewer'));
setupPanZoom(el('editPreviewStage'), el('editPreviewCanvas'), editPreviewState, el('editZoomReset'));
setupPanZoom(el('financeStage'), el('financeCanvas'), financePreviewState, el('financeZoomReset'));
document.addEventListener('keydown', event => {
  if (!el('previewDialog').open) return;
  if (event.target?.closest?.('input, select, textarea')) return;
  if (event.key === 'ArrowLeft') { event.preventDefault(); stepPreview(-1); }
  if (event.key === 'ArrowRight') { event.preventDefault(); stepPreview(1); }
});
el('editZoomIn').addEventListener('click', () => setTransformZoom(editPreviewState, editPreviewState.zoom + .2, el('editPreviewCanvas'), el('editZoomReset')));
el('editZoomOut').addEventListener('click', () => setTransformZoom(editPreviewState, editPreviewState.zoom - .2, el('editPreviewCanvas'), el('editZoomReset')));
el('editZoomReset').addEventListener('click', () => resetTransform(editPreviewState, el('editPreviewCanvas'), el('editZoomReset')));
el('editRotateButton').addEventListener('click', rotateEditPreview);
el('editPageSelect').addEventListener('change', () => {
  editPreviewState.rotation = 0;
  const record = state.records.find(item => item.id === el('editId').value);
  if (record) renderRecordPreview(record);
});

async function addFiles(fileList, sampleTexts = null) {
  if(el('feedbackDialog').open || el('projectsDialog').open || el('travelDialog').open)return;
  if(tourDemo&&!sampleTexts)return toast('引导中仅使用虚拟发票');
  if(!tourDemo&&el('tourWorkspace').open)return toast('请先退出操作引导');
  if (isLocked()) return toast('正在处理当前批次，请稍候再添加');
  if (el('moveDialog').open || el('financeToolsDialog').open) return toast('请先关闭当前操作窗口');
  if (el('financeVerificationDialog').open) return toast('请先关闭查验结果登记窗口');
  if (previewDirty) return toast('请先保存或重置核对修改，再添加票据');
  if (financeDirty) { el('financeMessage').textContent = '请先保存或重置财务修改，再添加票据'; return; }
  const incoming = [], archives=[];
  if ([...fileList].some(f=>/\.zip$/i.test(f.name))) {
    state.busy=true;
    setProgress(true,0,'正在本机读取压缩包…');
    try {
      for(const f of fileList){
        if(!/\.zip$/i.test(f.name)){if(isSupportedFile(f))incoming.push(f);continue;}
        const archive=await readArchive(f);
        archives.push(archive);
        const hasDetails=archive.files.filter(other=>other.archivePath.includes('/') && /\.pdf$/i.test(other.name)).length>=2;
        for(const item of archive.files){
          if (/^(?:发票扫描件|报销资料汇总|合并发票)[-（_(].*\.pdf$/i.test(item.name) &&
              hasDetails) {
            archive.skips.push(item.name);
          } else incoming.push(item);
        }
      }
    } catch(error) {
      fileInput.value='';
      return toast(error?.message||'压缩包读取失败，请解压后导入');
    } finally {state.busy=false;setProgress(false,100,'解压结束');}
  } else incoming.push(...[...fileList].filter(isSupportedFile));
  if (!incoming.length) {fileInput.value='';return toast('请选择含 PDF、OFD 或图片的 ZIP，或直接添加票据');}
  if (el('buyerCheckDialog').open) el('buyerCheckDialog').close();
  if (el('detailsDialog').open) el('detailsDialog').close();
  state.busy = true;
  const previousOrderMode = state.records.length ? orderMode : 'import';
  const items = incoming.map(file => ({ file, id: crypto.randomUUID(), status: '等待识别', pages: 0, kind: '' }));
  state.files.push(...items);
  clearTimeout(importNoticeTimer);
  importActivity = { running:true, total:items.length, done:0, failed:0, review:0, recognized:0, duplicates:0, attachments:0, latest:'', latestId:'', stage:'' };
  verificationActivity=null;
  renderVerificationActivity();
  render();

  const imageParallel = sampleTexts ? 1 : scanConcurrency();
  // Files commit in source order. Read at most one small PDF ahead while the
  // current file commits. OCR is only performed in the normal foreground pass.
  const pipeline = imageParallel > 1 && items.length >= 8;
  let preparedImages = [], nextPdf = null;
  rebuildInvoiceKeys();
  let refreshTimer, lastRefresh = null;
  const refreshTable = () => {
    clearTimeout(refreshTimer);
    refreshTimer = null;
    lastRefresh = Date.now();
    render(false);
  };
  for (const [index, item] of items.entries()) {
    importActivity.pageDone = importActivity.pageTotal = importActivity.parallel = 0;
    item.status = '识别中';
    const fileProgress = Math.round(index / items.length * 88);
    setProgress(true, fileProgress, '读取 · ' + item.file.name);
    try {
      if(sampleTexts){
        item.kind='pdf';
        await processPdfBytes(item,new Uint8Array(await item.file.arrayBuffer()),index,items.length,sampleTexts.get(item.file));
      } else {
        if (!preparedImages.length && imageParallel > 1) preparedImages = await prepareImageGroup(items, index, imageParallel);
        if (preparedImages.length > 1) {
          importActivity.parallel = preparedImages.length;
          setProgress(true, fileProgress, `识别 ${item.file.name} · ${preparedImages.length} 路并行`);
        }
        // Commit in input order, never in the order that the recognizers finish.
        const prepared = preparedImages.shift() || nextPdf;
        nextPdf = null;
        const next = items[index + 1];
        if (!preparedImages.length && next && next.file.size <= 8 * 1024 * 1024 &&
            /\.pdf$/i.test(next.file.name) && !next.file.type?.startsWith('image/')) {
          const lane = pipeline && /\.pdf$/i.test(item.file.name) ? (index + 1) % 2 : null;
          nextPdf = prepareNextPdf(next, lane).catch(error => ({error}));
        }
        await processFile(item, index, items.length, state, prepared);
      }
      item.processed = true;
      const reviewPages = state.records.filter(record => record.fileId === item.id && record.status === 'review').length;
      item.status = `${reviewPages ? `待核对 ${reviewPages} 页` : '已完成'}${item.duplicatePages ? ` · 去重 ${item.duplicatePages}` : ''}`;
      if (!item.recognizedPages && item.duplicatePages) item.status = `重复 · 已排除 ${item.duplicatePages}`;
    } catch (error) {
      console.warn('file needs review', item.file.name, error);
      item.status = '文件读取失败 · 待核对';
      importActivity.failed++;
      state.records.push(makeRecord({ fileId: item.id, source: item.file.name, page: 0, seller: '文件读取失败', status: 'review', included: false, reviewReason: '文件损坏、加密或格式不受支持，未计入金额；请重新导入可打开的文件。' }));
    }
    const retained = state.records.filter(record => record.fileId === item.id);
    importActivity.done++;
    importActivity.pageTotal = 0;
    importActivity.review += retained.filter(record => matchesReviewFilter(record,'review')).length;
    importActivity.recognized += retained.filter(record => record.status === 'ready' && !isFinanceAttachment(record)).length;
    importActivity.attachments += retained.filter(isFinanceAttachment).length;
    importActivity.duplicates += item.duplicatePages || 0;
    importActivity.latest = item.file.name + ' · ' + item.status;
    importActivity.latestId = item.id;
    importActivity.stage = '正在整理已完成票据';
    renderImportActivity();
    // Progress stays live. Coalesce table and thumbnail work during fast bursts.
    const wait = lastRefresh == null ? 0 : 140 - (Date.now() - lastRefresh);
    if (wait <= 0) refreshTable();
    else if (!refreshTimer) refreshTimer = setTimeout(refreshTable, wait);
  }
  clearTimeout(refreshTimer);
  await releaseOcrWorker({keepWarm:true});
  state.busy = false;
  reconcileFlightAmounts();
  const sort = getSortDefinition(previousOrderMode);
  if (sort) sortInvoiceGroups(sort.field, sort.descending, true);
  else if (previousOrderMode === 'paired') autoArrangeFiles(true);
  else if (previousOrderMode === 'import') {
    state.units.sort((a, b) => a.importOrder - b.importOrder);
    setOrderMode('import');
  }
  syncRecordsToUnits();
  importActivity.running = false;
  importActivity.stage = '';
  importNoticeTimer = setTimeout(dismissImportNotice, batchNoticeDuration);
  renderImportActivity();
  if(state.activeView==='finance')void hydrateApiVerification();
  render();
  fileInput.value = '';
  if (tourDemo && state.units.length) {
    dismissImportNotice();
    tour?.examplesReady();
  }
  const review = state.records.filter(record => record.status === 'review').length;
  const duplicates = state.duplicatePages;
  if(archives.length){
    const ids=new Set(items.map(item=>item.id));
    openTravelPlan(archives.flatMap(a=>a.skips),ids);
    return;
  }
  const note = `${duplicates ? `，排除 ${duplicates} 张重复发票` : ''}`;
  toast(`本批次共 ${state.files.length} 个文件${review ? `，${review} 条待核对` : ''}${note}；${previousOrderMode === 'import' ? '保留导入顺序' : '已沿用当前排序'}`);
}

function handleFilePaste(event) {
  if(el('feedbackDialog').open||el('projectsDialog').open||event.defaultPrevented||isTextPasteTarget(event.target))return;
  const files=clipboardFiles(event.clipboardData);
  if(!files.length)return;
  event.preventDefault();
  if(el('previewDialog').open||el('editDialog').open||el('detailsDialog').open||el('buyerCheckDialog').open||el('financeVerificationDialog').open)return toast('请先关闭当前核对窗口，再粘贴新票据');
  return addFiles(files);
}

async function pasteClipboardImage() {
  if(tourDemo)return;
  if(isLocked())return toast('正在处理批次，请稍候再粘贴');
  if(financeDirty||previewDirty)return toast('请先保存或重置修改，再粘贴票据');
  if(!navigator.clipboard?.read)return toast('请复制截图后，在页面空白处按 Ctrl+V');
  try{
    const items=await navigator.clipboard.read(),files=[];
    for(const item of items){
      const type=item.types.find(type=>/^image\/(png|jpeg|webp)$/.test(type));
      if(!type)continue;
      const blob=await item.getType(type),extension=type==='image/jpeg'?'jpg':type.split('/')[1];
      files.push(new File([blob],`粘贴图片-${dateTimeStamp()}-${files.length+1}.${extension}`,{type}));
    }
    if(!files.length)return toast('剪贴板中没有图片；文件可在页面空白处按 Ctrl+V 粘贴');
    await addFiles(files);
  }catch{toast('未能读取剪贴板，请复制图片后按 Ctrl+V');}
}

function requestInvoiceReplacement(recordId) {
  if(tourDemo)return toast('正式工作区可选择替换文件');
  if (isLocked()) return toast('正在处理批次，请稍后替换');
  if (previewDirty) return toast('请先保存或重置核对修改，再替换发票');
  if (!state.records.some(record => record.id === recordId)) return;
  replacementTargetId = recordId;
  const input = el(el('previewDialog').open ? 'previewReplacementInput' : 'replacementInput');
  input.value = '';
  input.click();
}

async function replaceInvoice(recordId, file) {
  if (isLocked()) return toast('正在处理批次，请稍后替换');
  if (previewDirty) return toast('请先保存或重置核对修改，再替换发票');
  if (!isSupportedFile(file)) return toast('替换文件须为 PDF、OFD、JPG、PNG 或 WebP');
  const original = state.records.find(record => record.id === recordId);
  if (!original) return;
  // Parse into an isolated batch. The current invoice survives every failed attempt.
  const item = { file, id: crypto.randomUUID(), status: '正在替换', pages: 0, kind: '' };
  const batch = { files: [...state.files, item], records: state.records.filter(record => record.id !== recordId),
    units: state.units.filter(unit => unit.recordId !== recordId), invoiceKeys: new Set(), skippedPages: 0, duplicatePages: 0 };
  const existingIds = new Set(batch.records.map(record => record.id));
  let committed = false;
  let failureMessage = '';
  state.busy = true;
  render();
  setProgress(true, 2, `正在识别替换文件 · ${file.name}`);
  try {
    await processFile(item, 0, 1, batch);
    const records = batch.records.filter(record => !existingIds.has(record.id));
    const units = batch.units.filter(unit => unit.fileId === item.id);
    if (item.duplicatePages) throw new Error('替换文件与本批其他发票重复，请选择不同文件');
    if (records.length !== 1 || !units.length || units.length !== item.pages) throw new Error('请选择一张发票的完整文件；合并了多张发票的文件请先拆分再替换');
    const replacement = records[0];
    const entries = state.units.map((unit, index) => ({ unit: { ...unit }, index,
      previousId: state.units[index - 1]?.id, nextId: state.units[index + 1]?.id })).filter(entry => entry.unit.recordId === recordId);
    const recordIndex = state.records.indexOf(original);
    const at = entries[0]?.index ?? state.units.length;
    const baseOrder = entries.length ? Math.min(...entries.map(entry => entry.unit.importOrder)) : state.files.indexOf(state.files.find(file => file.id === original.fileId)) * 1000000;
    const nextOrder = Math.min(...batch.units.filter(unit => unit.importOrder > baseOrder).map(unit => unit.importOrder), baseOrder + 1000000);
    const token = crypto.randomUUID();
    Object.assign(replacement, { binding: original.binding, id: recordId, confirmed: false, replacementToken: token });
    units.forEach((unit, index) => Object.assign(unit, { recordId, importOrder: baseOrder + (nextOrder - baseOrder) * index / (units.length + 1) }));
    const history = { kind: 'replace', records: [{ record: cloneHistoryRecord(original), index: recordIndex }], entries,
      replacementId: recordId, replacementToken: token, replacementFileId: item.id, source: original.source };
    state.files.push(item);
    item.processed = true;
    item.status = replacement.status === 'review' ? '替换完成 · 待核对' : '替换完成';
    state.records.splice(recordIndex, 1, replacement);
    state.units = state.units.filter(unit => unit.recordId !== recordId);
    state.units.splice(at, 0, ...units);
    addDeletionHistory(history);
    state.skippedPages += batch.skippedPages;
    reconcileFlightAmounts();
    rebuildInvoiceKeys();
    syncRecordsToUnits();
    // Keep the exact position; changing date/company/amount never silently reorders a replacement.
    setOrderMode('manual');
    if (el('previewDialog').open) previewState.unitId = units[0].id;
    committed = true;
  } catch (error) {
    console.warn('invoice replacement', error);
    failureMessage = `替换未完成，原发票已保留：${error.message || '请重新选择可读取的文件'}`;
  } finally {
    await releaseOcrWorker();
    if (!committed) item.pdfDoc?.destroy?.();
    state.busy = false;
    setProgress(false, 100, '替换处理结束');
    render();
  }
  if (committed) {
    if (el('previewDialog').open) await openPreview(previewState.unitId);
    toast('已替换整张发票并保留位置，请重新核对；可撤销替换');
  } else toast(failureMessage);
}

async function readImportFile(item) {
  const bytes = new Uint8Array(await withTimeout(item.file.arrayBuffer(), 20000, '读取原文件超时'));
  item.contentHash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2,'0')).join('');
  return {bytes, kind:detectRealFileKind(bytes, item.file)};
}

function matchingFile(item, batch) {
  return batch.files.find(candidate => candidate !== item && candidate.processed && candidate.contentHash === item.contentHash && batch.units.some(unit => unit.fileId === candidate.id));
}

async function prepareImageGroup(items, start, limit) {
  const group = [];
  for (const item of items.slice(start, start + limit)) {
    if (item.file.size > 16 * 1024 * 1024 || !(/\.(jpe?g|png|webp)$/i.test(item.file.name) || item.file.type.startsWith('image/'))) break;
    group.push(item);
  }
  if (group.length < 2) return [];
  const sources = await Promise.all(group.map(item => readImportFile(item).catch(error => ({error}))));
  // A mislabelled PDF/OFD must have sole use of the same bounded scanner pool.
  if (sources.some(source => source.kind && source.kind !== 'image')) return sources;
  const hashes = new Set();
  return sources.map((source, lane) => {
    const item = group[lane];
    if (source.error || hashes.has(item.contentHash) || matchingFile(item, state)) return source;
    hashes.add(item.contentHash);
    return prepareImage(item, null, lane).then(image => ({kind:'image', image}), error => ({error}));
  });
}

// Prefetch only searchable text from small single-page PDFs. The serial pass
// retains ownership of matching, OCR, grouping, error handling and progress.
async function prepareNextPdf(item, lane) {
  const source = await readImportFile(item);
  if (lane === null || source.kind !== 'pdf' || matchingFile(item, state) || (!lane && !pdfWorkers[0])) return source;
  const pdf = await openLocalPdf(source.bytes, '读取文件超时', lane);
  source.pdf = pdf;
  if (pdf.numPages === 1) {
    try {
      const page = await withTimeout(pdf.getPage(1), 15000, '读取第 1 页超时');
      source.content = await withTimeout(page.getTextContent(), 15000, '读取第 1 页文字超时');
    } catch { /* Normal page handling will retry or flag the source for review. */ }
  }
  return source;
}

async function processFile(item, fileIndex, fileCount, batch = state, prepared = null) {
  const source = await (prepared || readImportFile(item));
  if (source.error) throw source.error;
  const existing = matchingFile(item, batch);
  if (existing) {
    if (source.pdf) Promise.resolve(source.pdf.destroy?.()).catch(() => {});
    item.pages = existing.pages;
    item.kind = existing.kind;
    item.recognizedPages = 0;
    item.duplicatePages = Math.max(1,batch.records.filter(record => record.fileId === existing.id && record.included).length);
    batch.duplicatePages += item.duplicatePages;
    return;
  }
  const {kind, bytes} = source;
  item.kind = kind;
  if (kind === 'image') return processImageFile(item, bytes, fileIndex, fileCount, batch, source.image);
  if (kind === 'ofd') return processOfdFile(item, bytes, fileIndex, fileCount, batch);
  if (kind !== 'pdf') throw new Error('Unsupported file format');
  return processPdfBytes(item, bytes, fileIndex, fileCount, null, batch, [], null, source);
}

// PDF.js creates a new document cache per invoice. Share only the bundled
// CMaps, fonts and decoders. Transfer a copy so the cached buffer stays usable.
const pdfAssetCache = new Map();
class LocalPdfAssets {
  constructor(paths) { this.paths = paths; }
  async fetch({kind,filename}) {
    if (!['cMapUrl','standardFontDataUrl','wasmUrl'].includes(kind) || !/^[\w.-]+$/.test(filename) || filename.includes('..'))
      throw new Error('不支持的 PDF 资源');
    const url = this.paths[kind] + filename;
    let pending = pdfAssetCache.get(url);
    if (!pending) {
      pending = fetch(url).then(async response => {
        if (!response.ok) throw new Error('PDF 资源读取失败');
        return new Uint8Array(await response.arrayBuffer());
      });
      if (pdfAssetCache.size >= 32) pdfAssetCache.delete(pdfAssetCache.keys().next().value);
      pdfAssetCache.set(url, pending);
      pending.catch(() => { if (pdfAssetCache.get(url) === pending) pdfAssetCache.delete(url); });
    }
    return (await pending).slice();
  }
}

// One reusable worker by default. A second is reserved for bounded lookahead
// on capable devices. Each document needs its worker until previews are closed.
let pdfWorkers = [];
async function openLocalPdf(bytes, timeoutMessage, lane = 0) {
  let pdfWorker = pdfWorkers[lane] || null;
  if ((!pdfWorker || pdfWorker.destroyed) && pdfjsLib.PDFWorker) {
    let worker;
    try {
      worker = new pdfjsLib.PDFWorker();
      await withTimeout(worker.promise, 10000, 'PDF 引擎初始化超时');
      pdfWorkers[lane] = pdfWorker = worker;
      worker.port?.addEventListener?.('error', () => {
        if (pdfWorkers[lane] === worker) pdfWorkers[lane] = null;
        worker.destroy();
      }, { once:true });
    } catch {
      worker?.destroy();
      pdfWorker = null; // Fall back to PDF.js's built-in worker creation.
    }
  }
  const task = pdfjsLib.getDocument({
    worker: pdfWorker, BinaryDataFactory: LocalPdfAssets, useWorkerFetch:false,
    data: bytes.slice(),
    cMapUrl: new URL('./vendor/cmaps/', import.meta.url).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('./vendor/standard_fonts/', import.meta.url).href,
    wasmUrl: new URL('./vendor/wasm/', import.meta.url).href,
    useSystemFonts: true
  });
  try { return await withTimeout(task.promise, 20000, timeoutMessage); }
  catch (error) {
    Promise.resolve(task.destroy?.()).catch(() => {});
    throw error;
  }
}

function releasePdfDocuments(files) {
  const workers = pdfWorkers;
  pdfWorkers = [];
  const closing = files.map(async item => item.pdfDoc?.destroy?.());
  Promise.allSettled(closing).then(() => workers.forEach(worker=>worker?.destroy()));
}

async function processPdfBytes(item, bytes, fileIndex, fileCount, providedTexts = null, batch = state, providedFallbackTexts = [], mileage = null, prepared = null) {
  item.pdfBytes = bytes;
  const pdf = prepared?.pdf || await openLocalPdf(bytes, '读取文件超时');
  item.pdfDoc = pdf;
  item.pages = pdf.numPages;
  const pageTexts = [];
  const pageOcrTexts = [...providedFallbackTexts];
  const pageIssues = [];
  item.recognizedPages = 0;
  item.skippedPages = 0;
  item.duplicatePages = 0;
  if (mileage && pdf.numPages === 1) {
    await withTimeout(pdf.getPage(1), 15000, '读取行程截图超时');
    const record = makeRecord({ fileId:item.id, source:item.file.name, category:'因公驾车',
      ...mileageFields({ kind:mileage.kind, metres:mileage.metres, estimates:mileage.estimates || [], vehicle:'' }, false) });
    item.recognizedPages = 1;
    batch.records.push(record);
    batch.units.push({ id:crypto.randomUUID(), fileId:item.id, recordId:record.id, page:1, source:item.file.name, text:'', importOrder:batch.files.indexOf(item) * 1000000 });
    return;
  }
  const parallel = providedTexts ? 1 : Math.min(pdf.numPages, scanConcurrency());
  let nextPage = 0, completed = 0;
  // A page may be part of a multi-page invoice. Show it read-only until the
  // complete document can be grouped and deduplicated, without adding it twice.
  const streaming = !providedTexts && pdf.numPages > 1 && batch === state && state.busy && importActivity?.running;
  const previews = new Map();
  let lastPaint = 0;
  const pendingPreviews = [];
  function showCompletedPage(page) {
    if (completed === pdf.numPages) return;
    pendingPreviews.push(page);
    if (lastPaint && Date.now() - lastPaint < 250) return;
    lastPaint = Date.now();
    for (const n of pendingPreviews.splice(0)) preparePreview(n);
    removePreviews();
    for (const n of [...previews.keys()].sort((a,b)=>a-b)) {
      batch.records.push(previews.get(n).record);
      batch.units.push(previews.get(n).unit);
    }
    importActivity.latestId = item.id;
    importActivity.latestPage = page;
    importActivity.latest = '第 ' + page + ' 页 · 整份识别后合并计费';
    render(false);
  }
  function preparePreview(page) {
    const i = page - 1;
    const text = [pageTexts[i], pageOcrTexts[i]].filter(Boolean).join('\n');
    const [record] = parsePages([pageTexts[i] || ''], item.file.name, item.id, [], [pageIssues[i]], [pageOcrTexts[i]]);
    if (!record) return;
    Object.assign(record, {page, pages:[page], provisional:true, included:false});
    const unit = { id:crypto.randomUUID(), fileId:item.id, page, source:item.file.name, recordId:record.id, text,
      importOrder:batch.files.indexOf(item) * 1000000 + i };
    previews.set(page, {record, unit});
  }
  function removePreviews() {
    if (!previews.size) return;
    batch.records = batch.records.filter(record => record.fileId !== item.id);
    batch.units = batch.units.filter(unit => unit.fileId !== item.id);
  }
  function reportPages() {
    if (providedTexts) return;
    if (importActivity?.running) Object.assign(importActivity, {pageDone:completed, pageTotal:pdf.numPages, parallel});
    const pct = Math.round(((fileIndex + completed / pdf.numPages) / fileCount) * 88);
    setProgress(true, pct, `${item.file.name} · 已完成 ${completed}/${pdf.numPages} 页${parallel > 1 ? ' · ' + parallel + ' 路并行' : ''}`);
  }
  async function readPage(pageNo, lane) {
    let page;
    try {
      page = await withTimeout(pdf.getPage(pageNo), 15000, `读取第 ${pageNo} 页超时`);
      const content = providedTexts ? null : prepared?.content || await withTimeout(page.getTextContent(), 15000, `读取第 ${pageNo} 页文字超时`);
      const text = providedTexts?.[pageNo - 1] ?? (content ? textInReadingOrder(content.items, page.getViewport({ scale: 1 })) : '');
      pageTexts[pageNo - 1] = text;
      const continuation=pageNo>1 && /^(?:税费\s*\/Taxes|Important information)/i.test(text.trim());
      if (!providedTexts && !continuation && needsOcrRecognition(text)) {
        const ocrText = await ocrPage(page, null, `${item.file.name} · 第 ${pageNo}/${pdf.numPages} 页`, lane).catch(error => {
          pageIssues[pageNo - 1] = /超时/.test(error.message) ? '识别超时，已继续处理后续页面' : '文字识别失败，已保留原始票面';
          return '';
        });
        pageOcrTexts[pageNo - 1] = ocrText;
      }
      if (!hasRecognizableSignal(text) && !hasRecognizableSignal(pageOcrTexts[pageNo - 1])) {
        item.skippedPages += 1;
        batch.skippedPages += 1;
        pageIssues[pageNo - 1] ||= '未识别出票据信息，请对照原图补录';
        return;
      }
      item.recognizedPages += 1;
    } catch (error) {
      console.warn('page needs review', item.file.name, pageNo, error);
      item.skippedPages += 1;
      batch.skippedPages += 1;
      pageTexts[pageNo - 1] = '';
      pageIssues[pageNo - 1] = '此页读取或识别超时，请预览后手动补录';
    } finally {
      page?.cleanup?.();
      completed++;
      if (streaming) {
        try { showCompletedPage(pageNo); } catch (error) { console.warn('Page preview unavailable', error); }
      }
      reportPages();
    }
  }
  reportPages();
  // Workers pull another page only after releasing their previous bitmap.
  // Results are stored by source page and deduplicated once, in document order.
  try {
    await Promise.all(Array.from({length:parallel}, async (_, lane) => {
      while (nextPage < pdf.numPages) await readPage(++nextPage, lane);
    }));
  } finally {
    removePreviews();
    if (streaming) importActivity.latestPage = null;
  }
  const combinedTexts = pageTexts.map((text, index) => [text, pageOcrTexts[index]].filter(Boolean).join('\n'));
  const pageMetas = inferPageOrderMetas(combinedTexts);
  item.orderMeta = detectFileOrderMeta(combinedTexts);
  const parsedRecords = mergeMultiPageRecords(parsePages(pageTexts, item.file.name, item.id, pageMetas, pageIssues, pageOcrTexts));
  // addFiles seeds once and updates the index as each invoice commits.
  // Isolated replacement/retry batches must build their own exclusion index.
  if (batch !== state || !importActivity?.running) rebuildInvoiceKeys(batch);
  const records = parsedRecords.filter(record => {
    if (!record.included || !Number.isFinite(record.amount)) return true;
    const text = combinedTexts[(record.page || 1) - 1] || '';
    const keys = invoiceDedupKeys(record, text);
    const duplicate = keys.some(key => batch.invoiceKeys.has(key));
    if (duplicate) {
      item.duplicatePages += 1;
      batch.duplicatePages += 1;
      return false;
    }
    keys.forEach(key => batch.invoiceKeys.add(key));
    return true;
  });
  item.recognizedPages = records.length;
  const recordByPage = new Map();
  const importBase = batch.files.indexOf(item) * 1000000;
  for (const record of records) {
    for (const page of record.pages?.length ? record.pages : [record.page]) recordByPage.set(page, record);
    const preview = previews.get(record.page);
    if (preview) record.id = preview.record.id;
  }
  batch.records.push(...records);
  combinedTexts.forEach((text, pageIndex) => {
    const record = recordByPage.get(pageIndex + 1);
    if (!record) {
      return;
    }
    batch.units.push({
      id: previews.get(pageIndex + 1)?.unit.id || crypto.randomUUID(), fileId: item.id, page: pageIndex + 1, source: item.file.name,
      recordId: record.id, orderMeta: pageMetas[pageIndex], text,
      importOrder: importBase + pageIndex
    });
  });
}

async function processImageFile(item, bytes, fileIndex, fileCount, batch = state, prepared = null) {
  if (!prepared) setProgress(true, Math.round((fileIndex / fileCount) * 88), `正在转换照片 · ${item.file.name}`);
  const {pdfBytes, text, trip} = prepared || await prepareImage(item, Math.round(((fileIndex + .5) / fileCount) * 88), 0);
  await processPdfBytes(item, pdfBytes, fileIndex, fileCount, [''], batch, [text], trip);
}

async function prepareImage(item, pct, lane) {
  const decoding = createImageBitmap(item.file, { imageOrientation: 'from-image' });
  let expired = false;
  decoding.then(bitmap => { if (expired) bitmap.close?.(); }).catch(() => {});
  const bitmap = await withTimeout(decoding, 20000, '图片解码超时', () => { expired = true; });
  const maxSide = 2600;
  const ratio = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
  canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  // Finish both tasks even on encoder failure, before the next file reuses the OCR worker.
  const encoding = canvasToPdf(canvas).catch(error => ({error}));
  const mileageScanner = createMileageScanner(scanReader(lane));
  let trip;
  try {
    trip = await mileageScanner.scan(bitmap).catch(() => null);
  } finally { bitmap.close?.(); }
  const text = trip ? '' : await ocrCanvas(canvas, pct, item.file.name, lane).catch(() => '');
  if (!trip && text && !hasRecognizableSignal(text)) {
    const detected = parseMileageText(text);
    if (detected.kind !== 'review') trip = detected;
    else if (hasMileageLabel(text)) trip = {kind:'actual', metres:null};
  }
  const pdfBytes = await encoding;
  canvas.width = canvas.height = 0;
  if (pdfBytes.error) throw pdfBytes.error;
  return {pdfBytes, text, trip};
}

async function processOfdFile(item, bytes, fileIndex, fileCount, batch = state) {
  setProgress(true, Math.round((fileIndex / fileCount) * 88), `正在解析 OFD · ${item.file.name}`);
  let expired = false;
  const opening = getOfdDocument(bytes);
  opening.then(doc => { if (expired) doc.destroy?.(); }).catch(() => {});
  const ofd = await withTimeout(opening, 20000, 'OFD 解析超时', () => { expired = true; });
  try {
    const converted = await window.PDFLib.PDFDocument.create();
    const pageTexts = [];
    const fallbackTexts = [];
    for (let pageNo = 1; pageNo <= ofd.numPages; pageNo++) {
      const page = await withTimeout(ofd.getPage(pageNo), 15000, `OFD 第 ${pageNo} 页读取超时`);
      const textContent = await withTimeout(page.getTextContent(), 15000, `OFD 第 ${pageNo} 页文字读取超时`);
      const text = textContent.items.map(item => item.text).join(' ').replace(/[ \t]+/g, ' ').trim();
      const viewport = page.getViewport({ scale: 1.7, rotation: 0 });
      const canvas = document.createElement('canvas');
      const task = page.render({ canvasContext: canvas.getContext('2d'), viewport, pixelRatio: 1 });
      await withTimeout(task.promise, 15000, `OFD 第 ${pageNo} 页渲染超时`, () => task.cancel?.());
      const pageCanvas = document.createElement('canvas');
      pageCanvas.width = canvas.width;
      pageCanvas.height = canvas.height;
      const pageContext = pageCanvas.getContext('2d');
      pageContext.fillStyle = '#fff';
      pageContext.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
      pageContext.drawImage(canvas, 0, 0);
      const pct = Math.round(((fileIndex + pageNo / ofd.numPages) / fileCount) * 88);
      const encoding = canvasToJpegBytes(pageCanvas).catch(error => ({error}));
      fallbackTexts.push(needsOcrRecognition(text) ? await ocrCanvas(pageCanvas, pct, item.file.name).catch(() => '') : '');
      pageTexts.push(text);
      const jpg = await encoding;
      if (jpg.error) throw jpg.error;
      const image = await converted.embedJpg(jpg);
      const width = viewport.width * .75;
      const height = viewport.height * .75;
      const pdfPage = converted.addPage([width, height]);
      pdfPage.drawImage(image, { x: 0, y: 0, width, height });
    }
    const pdfBytes = new Uint8Array(await converted.save());
    await processPdfBytes(item, pdfBytes, fileIndex, fileCount, pageTexts, batch, fallbackTexts);
  } finally { ofd.destroy?.(); }
}

function isSupportedFile(file) {
  return /\.(pdf|ofd|jpe?g|png|webp)$/i.test(file.name) || file.type === 'application/pdf' || file.type.startsWith('image/');
}

function detectRealFileKind(bytes, file) {
  const signature = String.fromCharCode(...bytes.slice(0, 8));
  if (signature.startsWith('%PDF-')) return 'pdf';
  if (signature.startsWith('PK')) return 'ofd';
  if (file.type.startsWith('image/') || /\.(jpe?g|png|webp)$/i.test(file.name)) return 'image';
  return '';
}

async function canvasToPdf(canvas) {
  const pdf = await window.PDFLib.PDFDocument.create();
  const jpg = await canvasToJpegBytes(canvas);
  const image = await pdf.embedJpg(jpg);
  const fit = Math.min(1, 842 / Math.max(canvas.width, canvas.height));
  const width = canvas.width * fit;
  const height = canvas.height * fit;
  const page = pdf.addPage([width, height]);
  page.drawImage(image, { x: 0, y: 0, width, height });
  return new Uint8Array(await pdf.save());
}

function canvasToJpegBytes(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('图片转换失败')), 'image/jpeg', .94))
    .then(blob => blob.arrayBuffer()).then(buffer => new Uint8Array(buffer));
}

const scanReaders = [];
let scanIdleTimer;
let tesseractQueue = Promise.resolve();
function scanConcurrency() {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return 1;
  const cores = globalThis.navigator?.hardwareConcurrency || 1;
  const memory = globalThis.navigator?.deviceMemory || 4;
  if (cores < 4 || memory < 4) return 1;
  return Math.min(memory >= 8 ? 4 : 2, Math.floor(cores / 2));
}

function scanReader(lane) {
  clearTimeout(scanIdleTimer);
  return scanReaders[lane] ||= createScanReader();
}

async function ocrPage(page, pct, fileName, lane = 0) {
  if (!window.Tesseract && (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined')) return '';
  if (pct !== null) setProgress(true, pct, `正在 OCR 扫描件 · ${fileName}`);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(4, 2600 / Math.max(base.width, base.height)) });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const task = page.render({ canvasContext: canvas.getContext('2d'), viewport });
  try {
    await withTimeout(task.promise, 15000, '渲染扫描页超时', () => task.cancel());
    return await ocrCanvas(canvas, pct, fileName, lane);
  } finally { canvas.width = canvas.height = 0; }
}

async function ocrCanvas(canvas, pct, fileName, lane = 0) {
  if (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined') {
    const {recognizeScan, releaseScanWorker} = scanReader(lane);
    try {
      if (pct !== null) setProgress(true,pct,`正在精确识别扫描页 · ${fileName}`);
      const text=await withTimeout(recognizeScan(canvas),75000,'扫描页精确识别超时',releaseScanWorker);
      if(hasRecognizableSignal(text))return normalizeOcrText(text);
    }catch(error){console.warn('Local OCR fallback',error.message);releaseScanWorker();}
  }
  // Only one fallback model, as it has mutable per-page parameters.
  const job = tesseractQueue.then(() => ocrCanvasTesseract(canvas,pct,fileName));
  tesseractQueue = job.catch(() => {});
  return job;
}

async function ocrCanvasTesseract(canvas, pct, fileName) {
  if (!window.Tesseract) return '';
  let active = true;
  let worker;
  let terminated = false;
  const terminate = async () => { if (worker && !terminated) { terminated = true; await worker.terminate(); } };
  try {
    const opening = sharedOcrWorker ? Promise.resolve(sharedOcrWorker) : (ocrInitializing ||= window.Tesseract.createWorker('chi_sim', 1, {
      workerPath: './vendor/worker.min.js',
      corePath: './vendor/tesseract-core-simd-lstm.wasm.js',
      langPath: new URL('./vendor/tessdata/', import.meta.url).href,
      gzip: true, logger: () => {}
    }));
    opening.then(created => { if (!active) created.terminate().catch(() => {}); }).catch(() => {});
    worker = await withTimeout(opening, 20000, `OCR ${fileName} 初始化超时`);
    sharedOcrWorker = worker;
    await worker.setParameters?.({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '3' });
    if (pct !== null) setProgress(true, pct, `正在识别扫描文字 · ${fileName}`);
    const result = await withTimeout(worker.recognize(canvas), 30000, `OCR ${fileName} 超时`, terminate);
    let text = result.data.text;
    // Landscape VAT scans have a stable upper-right invoice/date block.
    // Re-reading it avoids QR codes and seals confusing the full-page layout.
    if (canvas.width > canvas.height * 1.2 && (!extractNumber(normalizeOcrText(text), false) || !extractDate(normalizeOcrText(text)))) {
      await worker.setParameters?.({ tessedit_pageseg_mode: '6' });
      const extra = await withTimeout(worker.recognize(canvas, { rectangle: { left: Math.floor(canvas.width * .70), top: Math.floor(canvas.height * .035), width: Math.floor(canvas.width * .295), height: Math.floor(canvas.height * .20) } }), 15000, '扫描页号码区识别超时', terminate);
      text += '\n' + extra.data.text;
    }
    return normalizeOcrText(text);
  } catch (error) {
    await terminate().catch(() => {});
    sharedOcrWorker = null; ocrInitializing = null;
    throw error;
  } finally { active = false; }
}

async function releaseOcrWorker({keepWarm=false}={}) {
  // Reuse one local recognizer for consecutive uploads. Never retain the
  // fallback engine or extra lanes, or reserve memory on a low-memory device.
  clearTimeout(scanIdleTimer);
  const keep = keepWarm && scanReaders[0] && globalThis.navigator?.deviceMemory >= 8 && !document.hidden;
  for (const reader of scanReaders.splice(keep ? 1 : 0)) reader?.releaseScanWorker();
  if (keep) scanIdleTimer = setTimeout(() => {
    scanReaders[0]?.releaseScanWorker();
    scanReaders.length = 0;
  }, 30000);
  const worker = sharedOcrWorker;
  sharedOcrWorker = null; ocrInitializing = null;
  await worker?.terminate().catch(() => {});
}

function normalizeOcrText(value) {
  return String(value || '').normalize('NFKC')
    .replace(/(小\s*写\s*\))\s*\)+\s*/g, '$1 ')
    .replace(/(\d)\.[ \t]+(?=\d{1,2}(?:\D|$))/g, '$1.')
    .replace(/(小\s*写\s*[)）]?\s*[:：]?\s*)[兰圣羊￥]/g, '$1¥')
    .replace(/((?:发票号码|发票编号)\s*[:：]\s*)([\d \t]{20,30})/g, (match, label, digits) => digits.replace(/\s/g, '').length === 20 ? label + digits.replace(/\s/g, '') : match)
    .replace(/[ \t]+/g, ' ').trim();
}

function hasRecognizableSignal(text) {
  const compact = String(text || '').replace(/\s+/g, '');
  if (!compact) return false;
  if (travelEvidence(text)) return true;
  return /电子发票|E-?INVOICE|发票号码|登机凭证|BOARDING|行程校验单|机票总金额|航空|机票|旅客运输电子客票|铁路电子客票|电子客票号|滴滴出行|旅客运输|住宿|酒店|宾馆|收款收据|服务费用/.test(compact)
    || /(?:¥|￥|CNY)\s*\d+(?:\.\d{1,2})?/.test(text);
}

function normalizeInvoiceText(text) {
  return String(text || '').normalize('NFKC').replace(/[，,]/g, '').replace(/￥/g, '¥').replace(/[\u200b-\u200d\ufeff]/g, '');
}

function needsOcrRecognition(text) {
  if (travelEvidence(text)) return false;
  if (/航空运输电子客票行程单/.test(text.replace(/\s/g,'')) && travelInvoiceFields(text,{}).amount && extractNumber(normalizeInvoiceText(text),false)) return false;
  if (!hasRecognizableSignal(text)) return true;
  const normalized = normalizeInvoiceText(text);
  const compact = normalized.replace(/\s/g, '');
  // Attachments do not require invoice amounts or invoice numbers.
  if (/登机凭证|BOARDING|滴滴出行-?行程单|DIDITRAVEL-?TRIPTABLE/i.test(compact) && !/电子发票|发票号码/.test(compact)) return false;
  const flightLike = /行程校验单|机票总金额/.test(compact);
  const invoiceLike = /电子发票|发票号码|增值税.*发票|INVOICE/i.test(compact);
  return (invoiceLike || flightLike) && (extractAmount(normalized, flightLike) == null || !extractDate(normalized)
    || (invoiceLike && (!extractNumber(normalized, false) || extractSeller(normalized, detectCategory(normalized, flightLike, false), flightLike, false).includes('待核对')
      || (/购买方|购货单位|购方|购\s*销|抬头/.test(normalized) && !extractBuyer(normalized).name))));
}

function withTimeout(promise, ms, message, onTimeout) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(message));
      try { Promise.resolve(onTimeout?.()).catch(() => {}); } catch {}
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// An eight-digit number is only unique within its invoice code. Use the
// verification identity for these invoices and retain legacy long-number keys.
function invoiceIdentityKey(record) {
  if (isMileageRecord(record)) return '';
  const number = String(record.number || '').normalize('NFKC').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (number.length >= 10) return 'number:' + number;
  return /^\d{8}$/.test(number) ? apiIdentity({ number, finance: record.finance }) : '';
}

function hasInvoiceConflict(record) {
  const key = invoiceIdentityKey(record);
  return Boolean(key && state.records.some(other => other.id !== record.id &&
    (other.included || other.linkedInvoiceId) && invoiceIdentityKey(other) === key));
}

function invoiceDedupKeys(record, text) {
  if (isMileageRecord(record)) return [];
  const identity = invoiceIdentityKey(record);
  if (identity) return [identity];
  const normalize = value => String(value || '').toUpperCase().replace(/[^0-9A-Z\u4e00-\u9fff]/g, '');
  const number = normalize(record.number);
  const content = normalize(text);
  if (content.length >= 60) return [`content:${number}|${simpleHash(content)}`];
  const seller = normalize(record.seller);
  if (record.date && seller && Number.isFinite(record.amount)) {
    return [`fields:${number}|${record.date}|${seller}|${Number(record.amount).toFixed(2)}|${normalize(record.category)}`];
  }
  return [];
}

function simpleHash(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function parsePages(pageTexts, source, fileId, pageMetas = [], pageIssues = [], fallbackTexts = []) {
  const records = [];
  pageTexts.forEach((text, pageIndex) => {
    const primary = normalizeInvoiceText(text);
    const fallback = normalizeInvoiceText(fallbackTexts[pageIndex]);
    const normalized = [primary, fallback].filter(Boolean).join('\n');
    const compact = normalized.replace(/\s+/g, '');
    const evidence=travelEvidence(normalized);
    const continuation=pageIndex>0 && records.at(-1)?.travelKind==='air' && /^(?:税费\s*\/Taxes|Important information)/i.test(normalized.trim());
    if(evidence || continuation){
      const label=continuation?'机票行程附件 · 续页':evidence.label;
      records.push(makeRecord({source,fileId,page:pageIndex+1,date:evidence?.days[0] || '',category:'附件',seller:label,
        amount:null,included:false,status:'attachment',travelKind:evidence?.kind||'air',attachmentContinuation:continuation}));
      return;
    }
    const invoiceLike = /电子发票|E-?INVOICE|发票(?:号码|编号|号)|增值税.*发票/i.test(compact);
    const flightLike = pageMetas[pageIndex]?.type === 'flight-itinerary' || /行程校验单|机票总金额/.test(compact);
    const boardingLike = pageMetas[pageIndex]?.type === 'flight-boarding' || /登机凭证|BOARDING/i.test(compact);
    const tripAttachment = pageMetas[pageIndex]?.type === 'taxi-itinerary' || (/滴滴出行\s*-?\s*行程单/i.test(normalized) && !invoiceLike);
    if (tripAttachment || boardingLike) {
      records.push(makeRecord({ source, fileId, page: pageIndex + 1, date: extractDate(normalized), number: boardingLike ? extractFlightNumberFromText(normalized) : '', category: '附件', seller: boardingLike ? '登机凭证' : '打车行程单', amount: null, included: false, status: 'attachment' }));
      return;
    }
    const billableSignal = invoiceLike || flightLike || /铁路电子客票|电子客票号|票据号码/.test(compact);
    if (!hasRecognizableSignal(normalized) || !billableSignal) {
      const receipt = /收款收据|收据|服务费用|服务单/.test(compact);
      const receiptAmount = receipt ? normalized.match(/合\s*计\s*金\s*额\s*[:：]?\s*[¥￥]?\s*(\d+\.\d{2})(?!\d)/)?.[1] : null;
      records.push(makeRecord({ source, fileId, page: pageIndex + 1, seller: receipt ? '收据 / 服务单 · 请核对原图' : '未识别票据 · 请核对原图', amount:receiptAmount?Number(receiptAmount):null,date:receipt?extractDate(normalized):'',included: false, status: 'review', finance:extractFinance(normalized,receiptAmount?Number(receiptAmount):null), reviewReason: pageIssues[pageIndex] || (receipt?'非税务发票，未自动计入金额；请核对报销依据和金额':'未识别出票据信息，请对照原图补录') }));
      return;
    }

    const invoiceStart = normalized.lastIndexOf('电子发票');
    const followsTripSheet = invoiceStart > 0 && /滴滴出行\s*-?\s*行程单|DIDI\s+TRAVEL/i.test(normalized.slice(0, invoiceStart));
    const recordText = followsTripSheet ? normalized.slice(invoiceStart) : normalized;
    // Native text remains authoritative per field. OCR only fills missing fields.
    const primaryStart = primary.lastIndexOf('电子发票');
    const primaryText = followsTripSheet ? (primaryStart >= 0 ? primary.slice(primaryStart) : '') : primary;
    const primaryAmount = extractAmount(primaryText, flightLike);
    const fallbackAmount = extractAmount(fallback, flightLike);
    let amount = primaryAmount ?? fallbackAmount;
    const number = extractNumber(primaryText, flightLike) || extractNumber(fallback, flightLike);
    const date = extractDate(primaryText) || extractDate(fallback);
    let category = detectCategory(recordText, flightLike, boardingLike);
    const nativeSeller = extractSeller(primaryText, category, flightLike, boardingLike);
    let seller = nativeSeller && !nativeSeller.includes('待核对') ? nativeSeller : extractSeller(fallback || recordText, category, flightLike, boardingLike);
    const nativeBuyer = extractBuyer(primaryText), fallbackBuyer = extractBuyer(fallback);
    let buyer = nativeBuyer.name || fallbackBuyer.name;
    const extra=travelInvoiceFields(primaryText||recordText,{seller,buyer});
    amount=extra.amount??amount;buyer=extra.buyer||buyer;seller=extra.seller||seller;category=extra.category||category;
    // Only fill a tax ID from OCR when its buyer agrees with the native buyer.
    const buyerTaxId = nativeBuyer.taxId || (!nativeBuyer.name || normalizeBuyer(nativeBuyer.name) === normalizeBuyer(fallbackBuyer.name) ? fallbackBuyer.taxId : '');
    const requiresNumber = invoiceLike && !flightLike;
    const scanned = !primary.trim();
    const review = scanned || amount == null || !seller || seller.includes('待核对') || !date || (requiresNumber && !number);
    records.push(makeRecord({
      date, number, category, categorySource: '票面自动识别', seller: seller || '销售方待核对', buyer, buyerTaxId, amount,
      buyerSource: nativeBuyer.name ? '票面自动提取' : fallbackBuyer.name ? 'OCR 补充识别' : '',
      included: Number.isFinite(amount),
      status: review ? 'review' : 'ready',
      reviewReason: review ? (pageIssues[pageIndex] || (scanned ? '扫描件 OCR 识别，请对照票面核对' : '信息未识别完整，请核对')) : '',
      recognitionSource: scanned ? 'ocr' : 'native',
      amountSource: Number.isFinite(primaryAmount) ? '票面自动提取' : Number.isFinite(fallbackAmount) ? 'OCR 补充识别' : '',
      requiresNumber,
      finance: extractFinance(recordText, amount),
      source, fileId, page: pageIndex + 1,
      invoicePage: parseInvoicePageLabel(normalized),
      finalAmount: /小\s*写/.test(recordText) ? amount : null
    }));
  });
  return records;
}

function mergeMultiPageRecords(records) {
  const grouped = [];
  const byInvoice = new Map();
  records.forEach(record => {
    const identity = invoiceIdentityKey(record);
    const groupKey = identity && record.invoicePage?.total > 1 ? identity : `page:${record.page}`;
    let group = byInvoice.get(groupKey);
    if (!group) {
      group = { ...record, pages: [record.page], pageCount: 1, amountPages: [record.amount].filter(Number.isFinite) };
      byInvoice.set(groupKey, group);
      grouped.push(group);
      return;
    }
    group.pages.push(record.page);
    group.pageCount = group.pages.length;
    if (Number.isFinite(record.amount)) group.amountPages.push(record.amount);
    group.amount = Number.isFinite(record.finalAmount) ? record.finalAmount : Math.max(...group.amountPages, group.amount ?? 0) || null;
    if (Number.isFinite(record.finalAmount)) group.finalAmount = record.finalAmount;
    if (record.finance?.tax != null && (group.finance?.tax == null || Number.isFinite(record.finalAmount))) group.finance = record.finance;
    if (!group.date && record.date) group.date = record.date;
    if (!group.number && record.number) group.number = record.number;
    if ((!group.seller || group.seller.includes('待核对')) && record.seller) group.seller = record.seller;
    if (!group.buyer && record.buyer) { group.buyer = record.buyer; group.buyerSource = record.buyerSource; }
    if (!group.buyerTaxId && record.buyerTaxId && normalizeBuyer(group.buyer) === normalizeBuyer(record.buyer)) group.buyerTaxId = record.buyerTaxId;
    if (group.status !== 'review' && record.status === 'review') group.status = 'review';
    if (!group.reviewReason && record.reviewReason) group.reviewReason = record.reviewReason;
    group.included = Number.isFinite(group.amount);
  });
  return grouped.map(record => ({
    ...record,
    pages: [...new Set(record.pages)].sort((a, b) => a - b),
    page: Math.min(...record.pages),
    pageCount: record.pages.length,
    amountPages: undefined,
    status: record.status === 'attachment' ? 'attachment' : record.recognitionSource !== 'ocr' && Number.isFinite(record.amount) && record.date && record.seller && !record.seller.includes('待核对') && (!record.requiresNumber || record.number) ? 'ready' : 'review',
    reviewReason: record.recognitionSource !== 'ocr' && Number.isFinite(record.amount) && record.date && record.seller && !record.seller.includes('待核对') && (!record.requiresNumber || record.number) ? '' : record.reviewReason
  }));
}

function textInReadingOrder(items, viewport) {
  const orientationWeights = new Map();
  items.filter(item => item.str?.trim() && item.transform).forEach(item => {
    const angle = Math.round(Math.atan2(item.transform[1], item.transform[0]) / (Math.PI / 2)) * 90;
    orientationWeights.set(angle, (orientationWeights.get(angle) || 0) + item.str.trim().length);
  });
  const angle = [...orientationWeights].sort((a,b) => b[1]-a[1])[0]?.[0] || 0;
  const cos = Math.round(Math.cos(angle * Math.PI / 180)), sin = Math.round(Math.sin(angle * Math.PI / 180));
  const tokens = items.filter(item => item.str?.trim() && item.transform).map(item => {
    const tx = item.transform[4], ty = item.transform[5];
    return { text: item.str.trim(), x: cos * tx + sin * ty, y: -sin * tx + cos * ty, width: Math.abs(item.width || 0), height: Math.abs(item.height || item.transform[3] || 9) };
  });
  const lines = [];
  tokens.sort((a, b) => b.y - a.y || a.x - b.x).forEach(token => {
    let line = lines.find(candidate => Math.abs(candidate.y - token.y) <= Math.min(3, token.height * .3));
    if (!line) { line = { y: token.y, tokens: [] }; lines.push(line); }
    line.tokens.push(token);
  });
  return lines.sort((a, b) => b.y - a.y).map(line => {
    const ordered = line.tokens.sort((a, b) => a.x - b.x);
    return ordered.map((token, index) => {
      const previous = ordered[index - 1];
      if (!previous) return token.text;
      // Some PDFs draw every digit separately. Join only adjacent numeric/date
      // fragments; retain spaces across table columns and between ordinary words.
      const numericFragment = /[\d¥￥.年月]$/.test(previous.text) && /^[\d.年月日]/.test(token.text);
      const gap = token.x - (previous.x + previous.width);
      const adjacent = gap <= Math.max(.5, Math.min(previous.height, token.height) * .15);
      return `${numericFragment && adjacent ? '' : ' '}${token.text}`;
    }).join('');
  }).join('\n');
}

function parseInvoicePageLabel(text) {
  const compact = text.replace(/\s/g, '');
  const match = compact.match(/共(\d{1,3})页[，,]?第(\d{1,3})页/) || compact.match(/(\d{1,3})\/(\d{1,3})页/);
  if (!match) return null;
  return /共/.test(match[0]) ? { total: Number(match[1]), current: Number(match[2]) } : { total: Number(match[2]), current: Number(match[1]) };
}

function reconcileFlightAmounts() {
  state.records.filter(record => record.linkedInvoiceId).forEach(record => {
    record.included = record.beforeLinkIncluded;
    record.status = record.beforeLinkStatus;
    record.linkedInvoiceId = '';
    record.reviewReason = '';
  });
  const invoices = state.units.filter(unit => unit.orderMeta?.type === 'flight-invoice');
  state.units.filter(unit => unit.orderMeta?.type === 'flight-itinerary').forEach(unit => {
    const itinerary = state.records.find(record => record.id === unit.recordId);
    if (!itinerary || itinerary.linkOverride || !Number.isFinite(itinerary.amount) || !unit.orderMeta.key) return;
    const matches = invoices.filter(invoiceUnit => {
      const invoice = state.records.find(record => record.id === invoiceUnit.recordId);
      const travelDate = extractDate(invoiceUnit.text.match(/行程信息[^\n]*/)?.[0] || '');
      return invoice?.included && invoiceUnit.orderMeta.key === unit.orderMeta.key
        && Math.round(invoice.amount * 100) === Math.round(itinerary.amount * 100)
        && (travelDate ? travelDate === itinerary.date : invoiceUnit.fileId === unit.fileId);
    });
    if (matches.length === 1) {
      itinerary.beforeLinkIncluded = itinerary.included;
      itinerary.beforeLinkStatus = itinerary.status;
      itinerary.linkedInvoiceId = matches[0].recordId;
      itinerary.included = false;
      itinerary.status = 'attachment';
      itinerary.reviewReason = '同航班、同金额发票已计入；行程校验单保留为附件';
    }
  });
}

function extractAmount(text, flightLike) {
  text = normalizeInvoiceText(text);
  const capital = extractCapitalTotal(text);
  const airlineInvoice = /航空|航\s*空|旅客运输电子客票|电\s*子\s*发\s*票/.test(text);
  const patterns = flightLike ? [
    /(?:机\s*票\s*)?总\s*金\s*额\s*[¥]?\s*(\d+(?:\.\d{1,2})?)/i,
    /总\s*价\s*[:：]?\s*[¥]?\s*(\d+(?:\.\d{1,2})?)/i,
    ...(!/总\s*金\s*额|总\s*价/.test(text) ? [/(?:票\s*价|FARE)[\s:：]*[¥]?\s*(\d+(?:\.\d{1,2})?)/i] : [])
  ] : [
    /[（(]?小\s*写[）)]?\s*[:：]?\s*[¥]?\s*(-?\d+(?:\.\d{1,2})?)(?!\d)/i,
    /TOTAL\s+INCLUDING\s+TAX\s*[¥]?\s*(\d+(?:\.\d{2}))/i,
    /[大壹贰叁肆伍陆柒捌玖拾佰仟万零圆角分整]{3,}\s*¥\s*(\d+(?:\.\d{2}))/i,
    /价\s*税\s*合\s*计[\s\S]{0,45}?[（(]?\s*小\s*写\s*[）)]?[\s:：]*[¥]?\s*(\d+(?:\.\d{2}))/i,
    ...(!/小\s*写/.test(text) ? [/票\s*价\s*[:：]?\s*[¥]\s*(-?\d+\.\d{1,2})/i] : [])
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match && isCompleteAmount(text, match)) {
      const value = Number(match[1]);
      return capital == null || Math.round(value * 100) === Math.round(capital * 100) ? value : null;
    }
  }
  if (capital != null) return capital;
  // An unreadable labelled total must stay pending rather than fall back to a
  // line-item amount or tax from elsewhere on the invoice.
  if (/小\s*写/.test(text)) return null;
  if (flightLike && /总\s*金\s*额|总\s*价/.test(text)) return null;
  if (/价\s*税\s*合\s*计|增\s*值\s*税/.test(text)) return null;
  if (airlineInvoice) {
    const cnyAmounts = [...text.matchAll(/CNY\s*(\d+(?:\.\d{2}))/gi)].map(match => Number(match[1])).filter(n => n > 0);
    if (cnyAmounts.length) return Math.max(...cnyAmounts);
  }
  const afterSymbol = [...text.matchAll(/[¥]\s*(\d+(?:\.\d{2}))/g)].filter(match => isCompleteAmount(text, match)).map(match => Number(match[1])).filter(n => n > 0);
  if (afterSymbol.length) return Math.max(...afterSymbol);
  const beforeSymbol = [...text.matchAll(/(\d+(?:\.\d{2}))\s*¥/g)].map(match => Number(match[1])).filter(n => n > 0);
  if (beforeSymbol.length) return Math.max(...beforeSymbol);
  return null;
}

function extractCapitalTotal(text) {
  const match = text.match(/价\s*税\s*合\s*计\s*[（(]?\s*大\s*写\s*[）)]?[^壹贰叁肆伍陆陸柒捌玖拾佰仟万萬亿億零〇负\d]{0,10}([负壹贰叁肆伍陆陸柒捌玖拾佰仟万萬亿億零〇圆元角分整正\s]+)/);
  if (!match) return null;
  const value = match[1].replace(/\s/g, '');
  const parts = value.match(/^(负?)([壹贰叁肆伍陆陸柒捌玖拾佰仟万萬亿億零〇]+)[圆元](?:(整|正)|(?:零?([壹贰叁肆伍陆陸柒捌玖])角)?(?:零?([壹贰叁肆伍陆陸柒捌玖])分)?)$/);
  if (!parts) return null;
  const digits = { 零:0, 〇:0, 壹:1, 贰:2, 叁:3, 肆:4, 伍:5, 陆:6, 陸:6, 柒:7, 捌:8, 玖:9 };
  const units = { 拾:10, 佰:100, 仟:1000, 万:10000, 萬:10000, 亿:100000000, 億:100000000 };
  let total = 0, section = 0, digit = 0, lastSmallUnit = 10000;
  for (const character of parts[2]) {
    if (Object.hasOwn(digits, character)) {
      if (digit) return null;
      digit = digits[character];
    }
    else {
      const unit = units[character];
      if (unit < 10000) {
        if (unit >= lastSmallUnit || (!digit && (unit !== 10 || section))) return null;
        section += (digit || 1) * unit;
        lastSmallUnit = unit;
      }
      else if (unit === 10000) { total += (section + digit) * unit; section = 0; lastSmallUnit = 10000; }
      else { total = (total + section + digit) * unit; section = 0; lastSmallUnit = 10000; }
      digit = 0;
    }
  }
  const cents = (total + section + digit) * 100 + (digits[parts[4]] || 0) * 10 + (digits[parts[5]] || 0);
  return Number.isSafeInteger(cents) ? cents / 100 * (parts[1] ? -1 : 1) : null;
}

function isCompleteAmount(text, match) {
  // A detached following digit or decimal point means this is a prefix, not a total.
  return !/^(?:[\d.]|[ \t]+[\d.])/.test(text.slice(match.index + match[0].length));
}

function extractNumber(text, flightLike) {
  text = normalizeInvoiceText(text);
  if (flightLike) return extractFlightNumberFromText(text) || text.match(/\b\d{10,14}[A-Z]?\b/)?.[0] || '';
  return text.match(/(?:发\s*票\s*(?:号\s*码|编\s*号|号)|电\s*子\s*客\s*票\s*号|票\s*据\s*号\s*码)\s*[:：]?\s*(\d{8,22})(?!\d)/)?.[1]
    || text.match(/\b(\d{20})\b/)?.[1]
    || text.match(/INVOICE\s+NO\.?\s*[:：]?\s*([A-Z0-9-]+)/i)?.[1]
    || '';
}

function extractDate(text) {
  text = normalizeInvoiceText(text);
  const date = '(20\\d{2})\\s*[年\\-/\\.]\\s*(\\d{1,2})\\s*[月\\-/\\.]\\s*(\\d{1,2})\\s*日?';
  const match = text.match(new RegExp('(?:开\\s*票\\s*日\\s*期|开\\s*具\\s*日\\s*期|出\\s*票\\s*日\\s*期|INVOICE\\s*DATE|DATE\\s*OF\\s*ISSUE)\\s*[:：]?\\s*' + date, 'i'))
    || text.match(new RegExp('(?:DATE|日\\s*期)\\s*[:：]?\\s*' + date, 'i'))
    || text.match(new RegExp(date));
  if (!match) return '';
  const value = `${match[1]}-${String(match[2]).padStart(2, '0')}-${String(match[3]).padStart(2, '0')}`;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : '';
}

function invoiceServiceCategory(text) {
  // Taxable service names take priority over hotel names in trip destinations,
  // buyer names or remarks. Keep filenames out of this classifier.
  const body = normalizeInvoiceText(text).split(/备\s*注|开\s*票\s*人/)[0].replace(/\s/g, '').replace(/[＊﹡∗]/g, '*');
  const transport = /\*(?:交通)?运输服务\*|\*旅客运输服务\*|运输服务.{0,12}(?:客运服务|旅客运输|出租车|网约车)/.test(body);
  const lodging = /\*(?:住宿服务|旅馆住宿服务)\*|\*生活服务\*(?:住宿|客房|房费)|住宿服务.{0,8}(?:住宿费|房费|客房)/.test(body);
  if (transport && lodging) return '其他';
  return transport ? '交通' : lodging ? '住宿' : '';
}

function recoverCategories(records, units) {
  for (const record of records) {
    if (record.confirmed || record.categorySource === '人工核对' || record.category !== '住宿') continue;
    const text = units.filter(unit => unit.recordId === record.id).map(unit => unit.text || '').join('\n');
    if (invoiceServiceCategory(text) === '交通') {
      record.category = '交通'; record.categorySource = '票面自动识别';
    }
  }
}

function detectCategory(text, flightLike, boardingLike) {
  if (flightLike) return '机票';
  if (boardingLike) return '附件';
  const service = invoiceServiceCategory(text);
  if (service) return service;
  if (/金融服务|人身保险|保单号|保险服务/.test(text)) return '保险';
  if (/代订附加|服务包/.test(text)) return '其他';
  if (/航\s*空|机\s*票|飞\s*机\s*票|旅\s*客\s*运\s*输\s*电\s*子\s*客\s*票/.test(text)) return '机票';
  if (/铁路电子客票|电子客票号|中国铁路|12306/.test(text)) return '交通';
  if (/住宿|酒店|宾馆|房费/.test(text)) return '住宿';
  if (/旅客运输|交通运输|出租车|客运|出行/.test(text)) return '交通';
  if (/电子元件|电力电子元器件|电阻|电容|电磁阀|气泵|半导体|集成电路|线路板|印制电路|电池|手套|研发耗材/.test(text)) return '研发耗材';
  if (/开发板|电子设备|办公设备/.test(text)) return '办公设备';
  if (/技术服务|SERVICE|Service Tax/i.test(text)) return '技术服务';
  return /发票|票据号码|INVOICE/i.test(text.replace(/\s+/g,'')) ? '其他' : '附件';
}

function normalizeBuyer(value) {
  return String(value || '').normalize('NFKC').replace(/\s+/g, '').toUpperCase();
}

function extractBuyer(text) {
  text = normalizeInvoiceText(text).replace(/购\s*买\s*方/g, '购买方').replace(/销\s*售\s*方/g, '销售方');
  const cleanName = value => String(value || '').replace(/^[\s:：]+/, '').replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '$1').trim();
  const stop = /名\s*称\s*[:：]|统一社会|纳税人|税号|地址|电话|开户|账号|项目名称|货物或|\s+(?:销售方|销货单位|购买方)(?:信息|名称)?(?:[:：]|\s)/;
  const trimName = value => cleanName(String(value || '').split(stop)[0]);
  const marker = /(?:^|[\n\t ])(?:购买方(?:信息|名称)?|购货单位|购方名称|购买单位|客户名称|发票抬头|抬头名称|BILL\s*TO|BUYER(?:\s*NAME)?)(?=\s|[:：]|名\s*称)/i;
  const marked = marker.exec(text);
  let name = '', taxId = '', region = '';
  if (marked) {
    region = text.slice(marked.index + marked[0].length).split(/销售方|销货单位|项目名称|货物或应税/)[0];
    const inline = region.match(/^\s*(?:名\s*称\s*)?[:：]\s*([^\n]+)/);
    const labelled = region.match(/名\s*称\s*[:：]\s*([^\n]+)/);
    name = trimName(inline?.[1] || labelled?.[1]);
    const tax = region.match(/(?:统一社会信用代码\s*\/?\s*)?(?:纳税人识别号|税号|统一社会信用代码)\s*[:：]?\s*([0-9A-Z][0-9A-Z \t]{13,25})/i);
    if (tax) taxId = normalizeBuyer(tax[1]);
  }
  const rows = text.split('\n');
  const pairIndex = rows.findIndex(row => (row.match(/名\s*称\s*[:：]/g) || []).length >= 2);
  // Standard VAT forms place purchaser on the left and seller on the right.
  // Explicit reversed role labels are handled above, never by this layout fallback.
  const reversed = /销售方[\s\S]*购买方/.test(rows.slice(0, pairIndex + 1).join('\n'));
  if (pairIndex >= 0 && !reversed) {
    const names = [...rows[pairIndex].matchAll(/名\s*称\s*[:：]\s*(.+?)(?=名\s*称\s*[:：]|$)/g)];
    if (!name) name = trimName(names[0]?.[1]);
    if (!taxId) {
      const block = rows.slice(pairIndex + 1).join('\n').split(/项目名称|货物或应税|价税合计/)[0];
      // Some PDFs extract both tax codes before their printed labels.
      const codes = block.split('\n').map(line => {
        const direct = [...line.matchAll(/(?<![0-9A-Z])[0-9A-Z]{15,20}(?![0-9A-Z])/gi)].map(match => match[0]);
        return direct.length === 2 ? direct : [...line.replace(/[ \t]+/g, '').matchAll(/(?<![0-9A-Z])[0-9A-Z]{15,20}(?![0-9A-Z])/gi)].map(match => match[0]);
      });
      const pairedCodes = codes.find(values => values.length === 2);
      if (pairedCodes) taxId = pairedCodes[0].toUpperCase();
    }
  }
  if (!name || /^(?:个人|消费者|未填写|无)$/.test(name)) return { name, taxId: '' };
  return { name, taxId: /^(?:[0-9A-Z]{15}|[0-9A-Z]{18}|[0-9A-Z]{20})$/.test(taxId) ? taxId : '' };
}

function extractSeller(text, category, flightLike, boardingLike) {
  if (flightLike) return '航空行程校验单';
  if (boardingLike) return '登机凭证';
  if (/铁路电子客票|电子客票号|中国铁路|12306/.test(text)) return '中国铁路网络有限公司';
  const sellerSection = text.replace(/销\s*售\s*方/g, '销售方').match(/(?:销售方(?:信息)?|销货单位)([\s\S]*?)(?=购买方|项目名称|货物或应税|$)/);
  if (sellerSection && (sellerSection[1].match(/名\s*称\s*[:：]/g) || []).length <= 1) {
    const match = sellerSection[1].match(/(?:名\s*称\s*)?[:：]\s*([^\n]+)|名\s*称\s*[:：]\s*([^\n]+)/);
    const named = (match?.[1] || match?.[2] || '').split(/统一社会|纳税人|税号|地址|电话|名\s*称\s*[:：]/)[0].trim();
    if (named) return named.replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '$1');
  }
  // Spatial reading order puts the buyer and seller names on the same row.
  const nameRows = text.split('\n').filter(line => /名\s*称\s*[:：]/.test(line));
  for (const row of nameRows) {
    const names = [...row.matchAll(/名\s*称\s*[:：]\s*(.+?)(?=名\s*称\s*[:：]|统一社会|$)/g)].map(match => match[1].trim());
    if (names.length >= 2) return names[names.length - 1].split(/下[载栽]次数/)[0].replace(/\s+(?=[\u4e00-\u9fff])/g, '').trim();
  }
  const known = [
    /名称\s*[:：]\s*(滴滴出行科技有限公司(?:武汉分公司)?)/,
    /(山\s*东\s*航\s*空\s*股\s*份\s*有\s*限\s*公\s*司(?:\s*[（(]\s*网\s*上\s*直\s*营\s*渠\s*道\s*[）)])?)/,
    /(杭州深度求索人工智能基础技术研究有限公司)/,
    /(深圳市乐晓数字技术有限公司)/,
    /(深圳市集芯电子科技有限公司)/,
    /(武汉市洪山区宁宁宾馆)/,
    /(武汉市江汉区[^\s]{2,24}(?:商行|公司|店))/, 
    /(SEA\s+GAMER\s+MALL\s+SDN\s+BHD)/i
  ];
  for (const pattern of known) {
    const match = text.match(pattern);
    if (match) {
      const value = match[1].replace(/\s+/g, ' ').trim();
      return /^[\u4e00-\u9fff（）() ]+$/.test(value) ? value.replace(/\s+/g, '') : value;
    }
  }
  const names = [...text.matchAll(/名称\s*[:：]\s*([^\n]{3,45}?)(?=\s+统一社会信用代码|\s+名称\s*[:：]|\s+项目名称|$)/g)].map(m => m[1].trim());
  const seller = names.find(name => !/元思/.test(name) && !/\.pdf|研发耗材|合并发票|票据/.test(name));
  return seller ? seller.replace(/^名称\s*[:：]\s*/, '').trim() : `${category}票据（销售方待核对）`;
}

function detectFileOrderMeta(pageTexts) {
  const text = pageTexts.join(' ').replace(/\s+/g, ' ');
  const compact = text.replace(/\s+/g, '');
  const flightNumber = extractFlightNumberFromText(text);
  if (/登机凭证|BOARDINGPASS/i.test(compact)) return { type: 'flight-boarding', key: flightNumber };
  if (/行程校验单|机票总金额/.test(compact)) return { type: 'flight-itinerary', key: flightNumber };
  if (/电子发票|发票号码/i.test(compact) && (/航空|机票|旅客运输电子客票/.test(compact) || flightNumber)) return { type: 'flight-invoice', key: flightNumber };
  const didiInvoice = /电子发票/.test(compact) && /滴滴出行|旅客运输服务/.test(compact);
  if (didiInvoice) return { type: 'taxi-invoice', key: '' };
  if (/滴滴出行-?行程单|DIDITRAVEL-?TRIPTABLE/i.test(compact)) return { type: 'taxi-itinerary', key: '' };
  return { type: 'other', key: '' };
}

function inferPageOrderMetas(pageTexts) {
  return pageTexts.map(text => detectFileOrderMeta([text]));
}

function extractFlightNumberFromText(text) {
  const contextMatch = text.match(/(?:航\s*班(?:\s*号)?|FLIGHT)\s*[:：#]?\s*([A-Z0-9]{2})\s*([0-9OQDILZSBG]{3,5})/i);
  const match = contextMatch || text.match(/\b(CA|MU|CZ|HU|SC|MF|ZH|HO|FM|KN|JD|BK|GS|GJ|NS|EU|PN|TV|KY|QW|GX|AQ|LT|JR|RY|FU|UQ|DR|8L|9C|3U)\s*([0-9OQDILZSBG]{3,5})\b/i);
  if (!match) return '';
  const digitMap = { O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', B: '8', G: '8' };
  const digits = match[2].toUpperCase().replace(/[OQDILZSBG]/g, character => digitMap[character]);
  return `${match[1].toUpperCase()}${digits}`;
}

function makeRecord(values) {
  return { id: crypto.randomUUID(), date: '', number: '', category: '其他', seller: '', buyer: '', buyerTaxId: '', buyerSource: '', buyerReviewedKey: '', amount: null, included: true, status: 'review', confirmed: false, source: '', page: 1, ...values };
}

function hasExportablePage(record) {
  return state.units.some(unit => unit.recordId === record.id && unit.page > 0 && state.files.some(file => file.id === unit.fileId && file.pdfDoc && file.pdfBytes));
}

function countedRecords(records = state.records) {
  const files = new Set(state.files.filter(file => file.pdfDoc && file.pdfBytes).map(file => file.id));
  const available = new Set(state.units.filter(unit => unit.page > 0 && files.has(unit.fileId)).map(unit => unit.recordId));
  return records.filter(record => record.included && !isFinanceAttachment(record) && Number.isFinite(record.amount) && available.has(record.id));
}

function totalAmount(records) {
  return records.reduce((sum, record) => sum + Math.round(record.amount * 100), 0) / 100;
}

function mileageDescription(record) {
  const {metres, vehicle} = record.mileage;
  const units = metres ? `${metres / 1000} 公里` : '里程待核对';
  return [units, vehicle === 'fuel' ? '油车 · ¥1.00/公里' : vehicle === 'electric' ? '电车 · ¥0.50/公里' : '车型未选'].join(' · ');
}

function matchesReviewFilter(record, filter) {
  if (filter === 'all') return true;
  if (filter === 'mileage') return isMileageRecord(record);
  if (isFinanceAttachment(record)) return filter === 'attachment';
  if (filter === 'confirmed') return record.status === 'ready' && record.confirmed;
  if (filter === 'ready') return record.status === 'ready' && !record.confirmed;
  return record.status === filter;
}

function applyViewScale(value, persist = true) {
  viewScale = Math.min(160, Math.max(60, Math.round(Number(value) || 100)));
  document.documentElement?.style.setProperty('--view-scale', String(viewScale / 100));
  document.documentElement?.style.setProperty('--list-text-compensation', String(Math.max(1, 100 / viewScale)));
  document.documentElement?.style.setProperty('--card-ui-compensation', String(100 / viewScale));
  el('viewScalePopover').style.setProperty('--thumb-y', ((160 - viewScale) * 1.42 + 30) + 'px');
  el('viewScaleRange').value = String(viewScale);
  el('viewScaleValue').textContent = viewScale + '%';
  el('viewScaleRange').setAttribute('aria-valuetext', viewScale + '%');
  if (persist) {
    preferredViewScale = viewScale;
    try { if(!tourDemo)window.localStorage.setItem(viewScaleStorageKey, String(viewScale)); }
    catch { toast('比例已调整，但本地设置未能保存'); }
  }
  if (persist && !isLocked() && state.files.length) scheduleDraftSave();
}

function readStoredViewScale() {
  try {
    const value = Number(window.localStorage.getItem(viewScaleStorageKey));
    return Number.isInteger(value) && value >= 60 && value <= 160 ? value : null;
  } catch { return null; }
}

function readStoredHiddenInvoiceFields() {
  try {
    const fields = JSON.parse(window.localStorage.getItem(invoiceFieldStorageKey));
    return new Set(Array.isArray(fields) ? fields.filter(field => Object.hasOwn(invoiceFieldLabels, field)) : []);
  } catch { return new Set(); }
}

function applyInvoiceFieldVisibility(persist = false) {
  const collection = el('invoiceCollection');
  document.querySelectorAll('[data-invoice-field-toggle]').forEach(button => {
    const field = button.dataset.invoiceFieldToggle;
    const hidden = hiddenInvoiceFields.has(field);
    collection.classList.toggle(`hide-card-${field}`, hidden);
    button.setAttribute('aria-pressed', String(hidden));
    button.title = `${hidden ? '显示' : '隐藏'}${invoiceFieldLabels[field]}${hidden ? '（当前已隐藏）' : ''}`;
  });
  collection.querySelectorAll('.invoice-item-info').forEach(info => {
    info.hidden = hiddenInvoiceFields.size === 3 && !info.querySelector('.invoice-issue');
  });
  if (persist) {
    try { if(!tourDemo)window.localStorage.setItem(invoiceFieldStorageKey, JSON.stringify([...hiddenInvoiceFields])); }
    catch { toast('显示设置已调整，但本地设置未能保存'); }
  }
}

function setOrderMode(mode) {
  orderMode = ['import', 'date', 'date-desc', 'company', 'company-desc', 'amount', 'amount-desc', 'type', 'paired', 'manual'].includes(mode) ? mode : 'import';
  el('sortModeSelect').value = orderMode;
  const primary = getSortDefinition(orderMode);
  if (primary && getSortDefinition(secondarySort)?.field === primary.field) secondarySort = 'none';
  el('secondarySortSelect').value = secondarySort;
  el('secondarySortSelect').querySelectorAll('option').forEach(option => { option.disabled = Boolean(primary && getSortDefinition(option.value)?.field === primary.field); });
}

// Keep the DOM, focus and painted thumbnails for invoices that did not change.
const invoiceMarkup = new WeakMap();
function reconcileInvoices(body, records, markup) {
  if (!body.ownerDocument) { body.innerHTML = markup.join(''); return; }
  const existing = new Map([...body.children].map(row => [row.dataset.key, row]));
  let cursor = body.firstElementChild;
  for (let i = 0; i < records.length; i++) {
    const key = records[i].id;
    let row = existing.get(key);
    if (!row || invoiceMarkup.get(row) !== markup[i]) {
      const template = document.createElement('template');
      template.innerHTML = markup[i];
      const next = template.content.firstElementChild;
      next.dataset.key = key;
      invoiceMarkup.set(next, markup[i]);
      if (row) {
        const canvases = new Map([...row.querySelectorAll('[data-thumb]')].map(c => [c.dataset.thumb, c]));
        for (const canvas of next.querySelectorAll('[data-thumb]')) {
          const prior = canvases.get(canvas.dataset.thumb);
          if (prior) canvas.replaceWith(prior);
        }
        if (cursor === row) cursor = next;
        row.replaceWith(next);
      }
      row = next;
    }
    if (cursor !== row) body.insertBefore(row, cursor);
    cursor = row.nextElementSibling;
    existing.delete(key);
  }
  for (const row of existing.values()) row.remove();
}

function resetWorkspaceFilters() {
  reviewFilter = 'all';
  reviewType = '';
  el('reviewSearch').value = '';
  el('searchToggleButton').classList.remove('has-query');
  renderInvoiceTable();
}
el('filterReset').addEventListener('click', resetWorkspaceFilters);

function renderInvoiceTable() {
  const mileageRecords = state.records.filter(isMileageRecord);
  if (reviewFilter === 'mileage' && !mileageRecords.length) reviewFilter = 'all';
  el('mileageSummary').hidden = reviewFilter !== 'mileage';
  const types = [...new Set(state.records.filter(record => matchesReviewFilter(record, reviewFilter)).map(reviewTypeLabel))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  if (!types.includes(reviewType)) reviewType = '';
  const typeSelect = el('reviewTypeSelect');
  const typeOptions = '<option value="">全部类型</option>' + types.map(type => `<option value="${escapeHtml(type)}">${escapeHtml(type)}</option>`).join('');
  if (typeSelect.dataset.options !== typeOptions) {
    typeSelect.innerHTML = typeOptions;
    typeSelect.dataset.options = typeOptions;
  }
  typeSelect.value = reviewType;
  typeSelect.disabled = !types.length;
  const records = visibleInvoiceRecords();
  const query = el('reviewSearch').value.trim();
  el('filterReset').hidden = !query && !reviewType && reviewFilter === 'all';
  el('filterReset').textContent = (query ? '“' + query + '” · ' : '') + records.length + ' / ' + state.records.length + ' 条 · 清除筛选 ×';
  el('filterReset').title = el('filterReset').textContent;
  if (reviewFilter === 'mileage') {
    const paidTrips = countedRecords(records);
    const pending = records.length - paidTrips.length;
    el('mileageBatchVehicle').disabled = isLocked() || !records.length;
    el('mileageDistance').textContent = `${paidTrips.reduce((sum, record) => sum + record.mileage.metres, 0) / 1000} 公里`;
    el('mileageTotal').textContent = `¥${money.format(totalAmount(paidTrips))}`;
    el('mileagePending').textContent = pending ? `${pending} 条待核对或选车型` : '';
  }
  const unitsByRecord = new Map();
  state.units.forEach(unit => {
    if (!unitsByRecord.has(unit.recordId)) unitsByRecord.set(unit.recordId, []);
    unitsByRecord.get(unit.recordId).push(unit);
  });
  const recordPositions = new Map(state.records.map((record, index) => [record.id, index + 1]));
  const bindings = groupIndex();
  const existingIds = new Set(state.records.map(record => record.id));
  selectedRecords.forEach(id => { if (!existingIds.has(id)) selectedRecords.delete(id); });
  document.querySelectorAll('[data-filter]').forEach(button => {
    if (button.dataset.filter === 'mileage') button.hidden = !mileageRecords.length;
    button.classList.toggle('active', button.dataset.filter === reviewFilter);
    button.setAttribute('aria-pressed', String(button.dataset.filter === reviewFilter));
  });
  document.querySelectorAll('[data-filter-count]').forEach(node => { node.textContent = state.records.filter(record => matchesReviewFilter(record, node.dataset.filterCount)).length; });
  document.querySelectorAll('[data-layout]').forEach(button => {
    button.classList.toggle('active', button.dataset.layout === layoutMode);
    button.setAttribute('aria-pressed', String(button.dataset.layout === layoutMode));
  });
  el('invoiceCollection').dataset.layout = layoutMode;
  const body = el('invoiceBody');
  thumbnailObserver?.disconnect();
  if (!state.records.length) {
    body.innerHTML = '<div class="collection-empty"><div class="empty-illustration"><span>票</span></div><strong>将 PDF 拖进窗口，开始整理</strong><p>也可以点击上方导入区域选择文件。</p></div>';
  } else if (!records.length) {
    body.innerHTML = '<div class="collection-empty"><strong>没有匹配的票据</strong><p>试试其他关键词或切换识别状态。</p><button id="resetReviewFilters" class="secondary-button" type="button">显示全部票据</button></div>';
    el('resetReviewFilters').addEventListener('click', resetWorkspaceFilters);
  } else {
    const usableFiles = new Set(state.files.filter(item => item.pdfDoc && item.pdfBytes).map(item => item.id));
    const markup = records.map(record => {
      const units = unitsByRecord.get(record.id) || [];
      const first = units[0];
      const position = recordPositions.get(record.id);
      const group = bindings.get(record.id);
      const tag = group ? `<button type="button" class="binding-tag" data-select-group="${record.id}" title="${escapeHtml(record.travelLabel || '选择整组')}，共 ${group.size} 条" ${isLocked()?'disabled':''}>${escapeHtml(record.travelLabel || ("组 "+group.number))} · ${group.index}/${group.size}</button>` : '';
      const attachment = isFinanceAttachment(record);
      const trip = record.mileage;
      const displayLabel = trip ? mileageDescription(record) : record.seller || '销售方待核对';
      const status = attachment ? '附件，不计金额' : record.status === 'review' ? '待核对' : record.confirmed ? '已人工核对' : '已识别，尚未人工核对';
      const statusLabel = record.provisional ? '预览' : attachment ? '附件' : record.status === 'review' ? '待核对' : record.confirmed ? '已核对' : '已识别';
      const statusClass = attachment ? 'attachment' : record.status === 'review' ? 'review' : record.confirmed ? 'confirmed' : 'recognized';
      const disabled = isLocked() ? 'disabled' : '';
      const thumbs = units.map(unit => `<div class="invoice-page"><button class="invoice-page-preview" type="button" data-unit-preview="${unit.id}" aria-label="放大查看${escapeHtml(record.source)}第${unit.page}页${record.confirmed ? '，已人工核对' : ''}"><canvas data-thumb="${unit.id}" aria-hidden="true"></canvas>${record.confirmed ? '<span class="page-confirmed" role="img" aria-label="已人工核对" title="已人工核对"><img src="./vendor/icons/check2.svg" alt=""></span>' : ''}<span class="page-magnifier" aria-hidden="true"><img src="./vendor/icons/search.svg" alt=""></span></button><button class="invoice-page-delete" type="button" data-unit-delete="${unit.id}" aria-label="删除${escapeHtml(record.source)}第${unit.page}页" ${disabled}><img src="./vendor/icons/x-lg.svg" alt=""></button></div>`).join('');
      return `<div class="invoice-entry" role="listitem"><div class="invoice-sequence"><button class="position-marker" type="button" data-move-record="${record.id}" title="按整批编号移动" aria-label="移动第${position}条票据" ${disabled || (state.records.length < 2 ? 'disabled' : '')}>${position}</button><span class="recognition-dot ${record.status === 'review' ? 'is-red' : 'is-green'}" role="img" aria-label="${status}" title="${status}"></span><button type="button" class="item-select" data-select-record="${record.id}" aria-label="选择第${position}条票据" aria-pressed="${selectedRecords.has(record.id)}" ${disabled}><img src="./vendor/icons/check2.svg" alt=""></button></div><article class="invoice-item ${group?'is-bound ':''}${selectedRecords.has(record.id) ? 'is-selected' : ''}" data-record-id="${record.id}" data-unit-id="${first?.id || ''}">
        
        <div class="invoice-item-pages">${thumbs || '<span class="no-page">暂无票面，请重试读取</span>'}</div>
        <div class="invoice-item-info">${tag || (record.travelLabel&&!record.binding?'<span class="travel-warning">'+escapeHtml(record.travelLabel)+'</span>':'')}<strong class="invoice-filename" title="${escapeHtml(record.source)}">${escapeHtml(record.source)}</strong><div class="invoice-facts"><span>${escapeHtml(trip ? trip.kind === 'planned' ? '路线规划' : '已完成行程' : record.date || '日期待核对')}</span></div><span class="${trip ? 'trip-card-mileage' : 'invoice-company'}" title="${escapeHtml(displayLabel)}">${escapeHtml(displayLabel)}</span>${record.reviewReason ? `<p class="invoice-issue">${escapeHtml(record.reviewReason)}</p>` : ''}</div>
        <footer class="invoice-item-footer"><div class="invoice-item-amount">${(record.included || record.provisional) && Number.isFinite(record.amount) ? `¥ ${money.format(record.amount)}` : !trip && !attachment && !Number.isFinite(record.amount) ? '<span class="amount-missing">金额待补</span>' : '<span>不计入金额</span>'}</div><span class="invoice-status is-${statusClass}" title="${status}">${statusLabel}</span><span class="invoice-category">${escapeHtml(record.category)}</span><div class="invoice-item-controls"><button class="row-action card-select" type="button" data-select-record="${record.id}" aria-pressed="${selectedRecords.has(record.id)}" aria-label="选择${escapeHtml(record.source)}" ${disabled}><svg class="card-action-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/><path class="selection-tick" d="m8 12 3 3 5-6"/></svg><span data-select-label>${selectedRecords.has(record.id) ? '已选' : '选择'}</span></button><button type="button" class="row-action invoice-move" data-move-record="${record.id}" aria-label="移动${escapeHtml(record.source)}" title="输入目标编号移动本张" ${disabled || (state.records.length < 2 ? 'disabled' : '')}><svg class="card-action-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 19V4m-4 4 4-4 4 4m6-3v15m-4-4 4 4 4-4"/></svg>移动</button><button class="row-action invoice-replace" type="button" data-replace-record="${record.id}" aria-label="替换${escapeHtml(record.source)}整张发票" title="替换整张发票，保留当前位置，可撤销" ${disabled}><svg class="card-action-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h15m-4-4 4 4-4 4M20 17H5m4-4-4 4 4 4"/></svg><span>替换</span></button>${!units.some(unit => unit.page > 0 && usableFiles.has(unit.fileId)) ? `<button class="row-action" data-retry="${record.fileId}" ${disabled}>重试读取</button><button class="row-action" data-remove-failed="${record.fileId}" ${disabled}>移除</button>` : ''}</div></footer>
      </article></div>`;
    });
    reconcileInvoices(body, records, markup);
    setupListReordering(body);
    observeListThumbnails(body);
  }
  renderDeleteNotice();
  applyInvoiceFieldVisibility();
  updateSelectionVisuals();
}


function renderBatchSurface() {
  const hasFiles = state.records.length > 0 || (state.busy && state.files.length > 0);
  el('uploadPanel').hidden = hasFiles;
  el('startTourButton').hidden = hasFiles;
  el('feedbackButton').hidden = hasFiles;
  el('homeProjects').hidden = hasFiles || tourDemo;
  el('batchProjects').disabled = el('homeProjects').disabled = isLocked() || tourDemo;
  if(!tourDemo) {
    for (const id of ['batchProjects','homeProjects']) {
      const button=el(id), label=button.querySelector('span');
      if(label)label.textContent=projectName || '项目管理';
      button.title=projectName ? '项目管理 · '+projectName : '项目管理';
      button.setAttribute('aria-label',button.title);
    }
    el('clearBatchButton').textContent=projectName?'清空项目':'清空本批';
  }
  el('resultsPanel').hidden = !hasFiles;
  el('batchTools').hidden = !hasFiles;
  const header = el('appHeader');
  if (header) header.hidden = !hasFiles;
  const retainedCount = state.records.length;
  el('sideFileCount').textContent = String(retainedCount);
  el('sideFileCount').setAttribute('aria-label', `当前保留 ${retainedCount} 条票据`);
  el('addMoreButton').title = `当前保留 ${retainedCount} 条票据（含附件、待核对，多页同票计一条）；点击继续添加`;
  el('addMoreButton').setAttribute('aria-label', `添加更多票据，当前保留 ${retainedCount} 条`);
  el('addMoreButton').disabled = isLocked();
  el('continueImportButton').disabled = isLocked();
  document.body?.classList.toggle('has-files', hasFiles);
  if (!hasFiles) closeSortPanel();
}

function render(persist = true) {
  renderBatchSurface();
  renderInvoiceTable();
  const included = countedRecords();
  const total = totalAmount(included);
  const locked = isLocked();
  const review = state.records.filter(record => matchesReviewFilter(record, 'review')).length;
  const attachments = state.records.filter(isFinanceAttachment).length;
  el('totalAmount').textContent = money.format(total);
  el('invoiceCount').textContent = included.filter(record => !isMileageRecord(record)).length;
  el('reviewCount').textContent = review;
  el('attachmentCount').textContent = attachments;
  const hasPendingAmount = included.some(record => record.status === 'review');
  el('totalHint').textContent = importActivity?.running ? '识别中 · 暂计' : hasPendingAmount ? '含待核对金额' : '';
  el('totalHint').hidden = !el('totalHint').textContent;
  el('reviewPendingButton').disabled = (locked && !importActivity?.running) || !review;
  el('reviewPendingButton').classList.toggle('has-pending', review > 0);
  el('reviewPendingButton').setAttribute('aria-label', review ? `${review} 条待核对，点击筛选` : '暂无待核对票据');
  el('exportButton').disabled = locked || !state.records.length;
  el('financeButton').disabled = locked || !state.records.some(record => !isMileageRecord(record));
  el('clearBatchButton').disabled = locked || !state.files.length;
  el('mergeButton').disabled = locked || !state.records.length;
  dropZone.setAttribute('aria-disabled', String(locked));
  fileInput.disabled = locked;
  el('replacementInput').disabled = locked;
  el('previewReplacementInput').disabled = locked;
  el('reviewView').setAttribute('aria-busy', String(locked && !importActivity?.running));
  el('mergeButton').textContent = state.exporting ? '正在导出…' : '导出报销资料';
  el('exportButton').textContent = '查看明细';
  el('sortModeSelect').disabled = locked || state.units.length < 2;
  el('secondarySortSelect').disabled = locked || state.units.length < 2 || !getSortDefinition(orderMode);
  el('secondarySortSelect').parentElement.hidden = !getSortDefinition(orderMode);
  el('uploadPanel').classList.toggle('has-files', state.files.length > 0);
  el('searchToggleButton').classList.toggle('has-query', Boolean(el('reviewSearch').value.trim()));
  if (el('previewDialog').open && !previewDirty) {
    if (state.units.some(unit => unit.id === previewState.unitId)) resetPreviewForm();
    else el('previewDialog').close();
  }
  if (persist && !locked && state.files.length) scheduleDraftSave();
  if(state.activeView==='finance') {ensureFinanceFields();renderFinance();if(!financeDirty)loadFinanceForm();}
  tour?.refresh();
}

function focusPendingReviews() {
  if ((isLocked() && !importActivity?.running) || !state.records.some(record => record.status === 'review')) return;
  reviewFilter = 'review';
  el('reviewSearch').value = '';
  el('searchToggleButton').classList.remove('has-query');
  renderInvoiceTable();
  el('invoiceCollection').scrollIntoView?.({ block: 'start' });
  el('invoiceBody').querySelector('[data-unit-preview], [data-retry], [data-replace-record]')?.focus({ preventScroll: true });
}

function removeFailedFile(fileId) {
  if (isLocked() || state.units.some(unit => unit.fileId === fileId)) return;
  state.files = state.files.filter(file => file.id !== fileId);
  state.records = state.records.filter(record => record.fileId !== fileId);
  rebuildInvoiceKeys();
  render();
  if (!state.files.length) clearLocalDraft();
}

function retryFailedFile(fileId) {
  if (isLocked()) return;
  const file = state.files.find(file => file.id === fileId)?.file;
  if (!file || state.units.some(unit => unit.fileId === fileId)) return;
  removeFailedFile(fileId);
  addFiles([file]);
}

function toggleAllVisibleInvoices() {
  if (isLocked()) return;
  const ids = visibleInvoiceRecords().map(record => record.id);
  const all = ids.length && ids.every(id => selectedRecords.has(id));
  ids.forEach(id => { if (all) selectedRecords.delete(id); else selectedRecords.add(id); });
  selectionAnchor = all ? '' : ids[0] || '';
  updateSelectionVisuals();
}

function clearSelection() {
  if (isLocked()) return;
  selectedRecords.clear();
  selectionAnchor = '';
  updateSelectionVisuals();
}

function revealSelection() {
  if (isLocked()) return;
  reviewFilter = 'all';
  reviewType = '';
  el('reviewSearch').value = '';
  el('searchToggleButton').classList.remove('has-query');
  renderInvoiceTable();
}

function cloneHistoryRecord(record) { return { ...record, pages: record.pages ? [...record.pages] : undefined }; }
function cloneDeletionHistory(deletion) {
  if (deletion.kind === 'batch' || deletion.kind === 'replace') return { ...deletion,
    records: deletion.records.map(item => ({ ...item, record: cloneHistoryRecord(item.record) })),
    entries: deletion.entries.map(item => ({ ...item, unit: { ...item.unit } })) };
  return { ...deletion, unit: { ...deletion.unit }, record: cloneHistoryRecord(deletion.record) };
}
function deletionUsesFile(deletion, fileId) {
  return deletion.kind === 'batch' || deletion.kind === 'replace'
    ? deletion.replacementFileId === fileId || deletion.entries.some(item => item.unit.fileId === fileId)
    : deletion.unit?.fileId === fileId;
}

function hasMileageDuplicate(record, ignoredId = '') {
  if (!isMileageRecord(record)) return false;
  const hash = state.files.find(file => file.id === record.fileId)?.contentHash;
  return Boolean(hash && state.records.some(other => other.id !== ignoredId && other.id !== record.id &&
    isMileageRecord(other) && state.files.some(file => file.id === other.fileId && file.contentHash === hash)));
}

function deleteSelectedInvoices() {
  if (isLocked() || !selectedRecords.size) return;
  const records = state.records.map((record, index) => ({ record: cloneHistoryRecord(record), index })).filter(item => selectedRecords.has(item.record.id));
  if (!records.length) return;
  const entries = state.units.map((unit, index) => ({ unit: { ...unit }, index,
    previousId: state.units[index - 1]?.id, nextId: state.units[index + 1]?.id })).filter(item => selectedRecords.has(item.unit.recordId));
  addDeletionHistory({ kind: 'batch', records, entries });
  state.units = state.units.filter(unit => !selectedRecords.has(unit.recordId));
  state.records = state.records.filter(record => !selectedRecords.has(record.id));
  selectedRecords.clear(); selectionAnchor = '';
  reconcileFlightAmounts(); rebuildInvoiceKeys(); syncRecordsToUnits(); render();
  toast(`已删除 ${records.length} 条票据，可撤销`);
}

function undoBatchDelete() {
  if (isLocked() || !['batch', 'replace'].includes(deletedPages.at(-1)?.kind)) return;
  const last = deletedPages.at(-1);
  if (last.records.some(({record}) => hasMileageDuplicate(record, last.replacementId))) return toast('本批已有相同行程截图，请先移除重复项再撤销');
  const previewUnit = state.units.find(unit => unit.id === previewState.unitId);
  const restorePreview = el('previewDialog').open && last.kind === 'replace' && previewUnit?.recordId === last.replacementId;
  if (last.kind === 'replace') {
    const current = state.records.find(record => record.id === last.replacementId);
    if (!current || current.replacementToken !== last.replacementToken) return toast('请先撤销后续操作，再撤销此替换');
    const source = state.files.find(file => file.id === last.records[0]?.record.fileId);
    if (last.entries.length && !source?.pdfDoc) return toast('原发票票面未能恢复，已保留当前替换文件');
    state.records = state.records.filter(record => record.id !== last.replacementId);
    state.units = state.units.filter(unit => unit.recordId !== last.replacementId);
    rebuildInvoiceKeys();
  }
  const batch = deletedPages.pop();
  batch.records.forEach(item => {
    if (state.records.some(record => record.id === item.record.id)) return;
    const record = cloneHistoryRecord(item.record);
    const text = batch.entries.find(entry => entry.unit.recordId === record.id)?.unit.text || '';
    if (record.included && invoiceDedupKeys(record, text).some(key => state.invoiceKeys.has(key))) {
      Object.assign(record, { included: false, confirmed: false, status: 'review', reviewReason: '已恢复票面，本批有相同票号，请核对后再计入金额。' });
    }
    state.records.splice(Math.min(item.index, state.records.length), 0, record);
  });
  batch.entries.forEach(entry => {
    if (state.units.some(unit => unit.id === entry.unit.id)) return;
    const next = state.units.findIndex(unit => unit.id === entry.nextId);
    const previous = state.units.findIndex(unit => unit.id === entry.previousId);
    const at = next >= 0 ? next : previous >= 0 ? previous + 1 : Math.min(entry.index, state.units.length);
    state.units.splice(at, 0, { ...entry.unit });
  });
  batch.records.forEach(item => {
    const record = state.records.find(candidate => candidate.id === item.record.id);
    if (record && state.units.some(unit => unit.recordId === record.id)) syncRecordPages(record);
  });
  reconcileFlightAmounts(); rebuildInvoiceKeys(); syncRecordsToUnits();
  if (restorePreview && batch.entries.length) previewState.unitId = batch.entries[0].unit.id;
  render();
  if (restorePreview && batch.entries.length) openPreview(previewState.unitId);
  toast(batch.kind === 'replace' ? '已撤销替换，原发票及金额已恢复' : `已恢复 ${batch.records.length} 条票据`);
}

function addDeletionHistory(entry) {
  deletedPages.push(entry);
  visibleDeletion = entry;
  clearTimeout(deleteNoticeTimer);
  if (!tourDemo) deleteNoticeTimer = setTimeout(dismissDeleteNotice, batchNoticeDuration);
}

function dismissDeleteNotice() {
  clearTimeout(deleteNoticeTimer);
  visibleDeletion = undefined;
  renderDeleteNotice();
}

function renderDeleteNotice() {
  const last = deletedPages.at(-1);
  const visible = Boolean(last && last === visibleDeletion);
  el('pageDeleteNotice').hidden = !visible || !state.records.length;
  el('undoEmptyDeleteToast').hidden = !visible || Boolean(state.records.length);
  el('undoPageDeleteButton').disabled = isLocked();
  el('undoPageDeleteButton').textContent = last?.kind === 'replace' ? '撤销替换' : '撤销删除';
  if (visible) el('pageDeleteMessage').textContent = last.kind === 'replace'
    ? `已替换 ${last.source}，保留原位置，可撤销。` : last.kind === 'batch'
    ? `已删除 ${last.records.length} 条票据，原始文件不变。`
    : `已移除 ${last.unit.source}，原始文件不变。`;
}


function matchesInvoiceSearch(record, query) {
  if (!query) return true;
  if ([record.date, record.number, record.seller, record.buyer, record.buyerTaxId, record.source, record.travelLabel, record.travelSegments, record.category, reviewTypeLabel(record)].some(value => String(value ?? '').toLocaleLowerCase().includes(query))) return true;
  if (!Number.isFinite(record.amount)) return false;
  const priceQuery = query.replace(/[¥￥元,，\s]/g, '');
  if (!/^-?\d+(?:\.\d*)?$/.test(priceQuery)) return false;
  return [String(record.amount), record.amount.toFixed(2), money.format(record.amount)].some(value => value.replace(/,/g, '').includes(priceQuery));
}

function reviewTypeLabel(record) {
  if (isMileageRecord(record)) return record.mileage.kind === 'planned' ? '因公驾车 · 路线规划' : '因公驾车 · 已完成行程';
  return isFinanceAttachment(record) ? '附件' : record.category || '其他';
}

function visibleInvoiceRecords() {
  const query = el('reviewSearch').value.trim().toLocaleLowerCase();
  return state.records.filter(record => matchesReviewFilter(record, reviewFilter) && (!reviewType || reviewTypeLabel(record) === reviewType) && matchesInvoiceSearch(record, query));
}

function selectInvoice(recordId, modifiers = {}) {
  if (isLocked()) return;
  const ids = visibleInvoiceRecords().map(record => record.id);
  if (!ids.includes(recordId)) return;
  const additive = modifiers.ctrlKey || modifiers.metaKey;
  if (modifiers.shiftKey && selectionAnchor && ids.includes(selectionAnchor)) {
    if (!additive) selectedRecords.clear();
    const a = ids.indexOf(selectionAnchor), b = ids.indexOf(recordId);
    ids.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(id => selectedRecords.add(id));
  } else if (additive) {
    if (selectedRecords.has(recordId)) selectedRecords.delete(recordId); else selectedRecords.add(recordId);
    selectionAnchor = recordId;
  } else {
    selectedRecords.clear(); selectedRecords.add(recordId); selectionAnchor = recordId;
  }
  updateSelectionVisuals();
}

function selectInvoicesInRect(rectangle, boxes, additiveIds = []) {
  if (isLocked()) return;
  selectedRecords.clear();
  additiveIds.forEach(id => selectedRecords.add(id));
  boxes.filter(box => box.left < rectangle.right && box.right > rectangle.left && box.top < rectangle.bottom && box.bottom > rectangle.top)
    .forEach(box => selectedRecords.add(box.id));
  updateSelectionVisuals();
}

function updateSelectionVisuals() {
  const visibleIds = visibleInvoiceRecords().map(record => record.id);
  const all = visibleIds.length > 0 && visibleIds.every(id => selectedRecords.has(id));
  el('selectionStrip').hidden = !selectedRecords.size;
  el('selectAllButton').hidden = !selectedRecords.size;
  el('projectSelected').hidden = !selectedRecords.size || tourDemo;
  const chosen = state.records.filter(r => selectedRecords.has(r.id));
  const withGroups = wholeGroups(selectedRecords);
  const groups = chosen.length ? boundRecords() : new Map();
  const groupIds = new Set(chosen.map(r => r.binding?.id).filter(id=>groups.has(id)));
  const sameGroup = groupIds.size===1 && chosen.every(r => groupIds.has(r.binding?.id));
  el('bindSelected').hidden = chosen.length < 2 || sameGroup;
  const available = chosen.length ? new Set(state.units.map(u=>u.recordId)) : null;
  el('bindSelected').disabled = isLocked() || chosen.some(r => !available.has(r.id));
  el('bindSelected').textContent = groupIds.size ? `合并成组（${withGroups.size} 条）` : '绑定成组';
  el('unbindSelected').hidden = !groupIds.size;
  el('unbindSelected').disabled = isLocked();
  el('unbindSelected').textContent = groupIds.size>1 ? `解散 ${groupIds.size} 组` : '解散组';
  el('moveSelectedButton').textContent = withGroups.size > chosen.length ? `整组移动（${withGroups.size} 条）` : '移动到…';
  el('moveSelectedButton').hidden = !selectedRecords.size;
  el('moveSelectedButton').disabled = isLocked() || withGroups.size >= state.records.length;
  el('projectSelected').disabled = isLocked();
  el('mergeSelectedButton').hidden = !selectedRecords.size;
  el('mergeSelectedButton').disabled = isLocked() || !state.units.some(unit => selectedRecords.has(unit.recordId));
  el('mergeSelectedButton').textContent = state.exporting && state.exportKind === 'pdf' ? '正在导出…' : `合并选中（${selectedRecords.size}）`;
  el('deleteSelectedButton').hidden = !selectedRecords.size;
  el('selectAllButton').textContent = all ? '取消当前全选' : '全选当前';
  el('selectAllButton').disabled = isLocked() || !visibleIds.length;
  el('selectAllButton').setAttribute('aria-pressed', String(all));
  el('deleteSelectedButton').disabled = isLocked();
  const visibleSet = new Set(visibleIds);
  const hiddenCount = [...selectedRecords].filter(id => !visibleSet.has(id)).length;
  el('clearSelectionButton').hidden = !selectedRecords.size;
  el('clearSelectionButton').disabled = isLocked();
  el('revealSelectionButton').hidden = !hiddenCount;
  el('revealSelectionButton').disabled = isLocked();
  el('deleteSelectedButton').title = `删除全部已选 ${selectedRecords.size} 条票据${hiddenCount ? `，含隐藏的 ${hiddenCount} 条` : ''}，可撤销`;
  el('invoiceCollection').classList.toggle('has-selection', selectedRecords.size > 0);
  el('invoiceBody').querySelectorAll('[data-record-id]').forEach(item => {
    const selected = selectedRecords.has(item.dataset.recordId);
    item.classList.toggle('is-selected', selected);
    (item.closest('.invoice-entry') || item).querySelectorAll('[data-select-record]').forEach(button => {
      button.setAttribute('aria-pressed', String(selected));
      if (button.classList.contains('card-select')) button.querySelector('[data-select-label]').textContent = selected ? '已选' : '选择';
    });
  });
  el('selectionSummary').hidden = !selectedRecords.size;
  el('selectionSummary').textContent = selectedRecords.size ? `已选 ${selectedRecords.size} 条${hiddenCount ? `（隐藏 ${hiddenCount} 条）` : ''}` : '';
}

// Binding is independent from reimbursement, invoice identity and automatic pairing.
function boundRecords() {
  const groups = new Map();
  for (const r of state.records) if (r.binding?.id) {
    if (!groups.has(r.binding.id)) groups.set(r.binding.id, []);
    groups.get(r.binding.id).push(r);
  }
  for (const [id, members] of groups) {
    if (members.length < 2) groups.delete(id);
    else members.sort((a,b)=>a.binding.order-b.binding.order);
  }
  return groups;
}

function groupIndex() {
  const index = new Map();
  for (const members of boundRecords().values()) members.forEach((r,i)=>{
    index.set(r.id, {number:members[0].binding.number, index:i+1, size:members.length, members});
  });
  return index;
}

function wholeGroups(ids) {
  const expanded = new Set(ids);
  if (!ids.size) return expanded;
  const groups = new Set(state.records.filter(r=>ids.has(r.id)).map(r=>r.binding?.id).filter(Boolean));
  if (groups.size) for (const r of state.records) if (groups.has(r.binding?.id)) expanded.add(r.id);
  return expanded;
}

function selectGroup(recordId) {
  if (isLocked()) return;
  selectedRecords.clear();
  wholeGroups(new Set([recordId])).forEach(id=>selectedRecords.add(id));
  selectionAnchor=recordId;
  updateSelectionVisuals();
}

function bindSelection() {
  if (isLocked() || selectedRecords.size<2) return;
  const ids=wholeGroups(selectedRecords);
  const members=state.records.filter(r=>ids.has(r.id));
  const available = new Set(state.units.map(u=>u.recordId));
  if (members.length!==ids.size || members.some(r=>!available.has(r.id))) return toast('请先补齐所选票据的原件');
  const id=crypto.randomUUID();
  const number=state.records.reduce((max,r)=>Math.max(max,r.binding?.number||0),0)+1;
  const first=state.records.indexOf(members[0]);
  placeRecords(ids,first+1);
  members.forEach((r,order)=>{ delete r.travelLabel; r.binding={id,number,order}; });
  selectedRecords.clear();selectionAnchor='';
  setOrderMode('manual');render();
  highlightPlacement(ids);
  toast(`已绑定组 ${number} · ${members.length} 条，排序时保持组内顺序`);
}

function unbindSelection() {
  if (isLocked()) return;
  const ids=wholeGroups(selectedRecords);
  for (const r of state.records) if (ids.has(r.id)) { delete r.binding; delete r.travelLabel; delete r.travelSegments; }
  selectedRecords.clear(); selectionAnchor='';
  render(); toast('已解散组，原顺序不变');
}
el('bindSelected').addEventListener('click',bindSelection);
el('unbindSelected').addEventListener('click',unbindSelection);

function splitsGroup(remaining, position) {
  const group=remaining[position-2]?.binding?.id;
  return Boolean(group && group===remaining[position-1]?.binding?.id);
}

function highlightPlacement(ids) {
  const rows=[...el('invoiceBody').querySelectorAll('.invoice-entry')].filter(row=>ids.has(row.dataset.key));
  rows[0]?.querySelector('.invoice-move')?.focus({preventScroll:true});
  rows[0]?.scrollIntoView({block:'nearest', inline:'nearest'});
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    for (const row of rows.slice(0,12)) row.querySelector('.invoice-item')?.animate?.(
      [{boxShadow:'0 0 0 3px #129785'}, {boxShadow:'0 0 0 3px transparent'}], {duration:1250});
}

// A position is the final one-based record number, including hidden records and attachments.
function placeRecords(ids, position) {
  if (isLocked() || !ids.size || !Number.isInteger(position)) return false;
  const moving = [], remaining = [];
  for (const record of state.records) (ids.has(record.id) ? moving : remaining).push(record);
  if (moving.length !== ids.size || position < 1 || position > remaining.length + 1) return false;
  if (splitsGroup(remaining,position)) return false;
  const next = [...remaining.slice(0, position - 1), ...moving, ...remaining.slice(position - 1)];
  if (next.every((record, i) => record === state.records[i])) return false;
  const groups = new Map();
  for (const unit of state.units) {
    if (!groups.has(unit.recordId)) groups.set(unit.recordId, []);
    groups.get(unit.recordId).push(unit);
  }
  const units = next.flatMap(record => groups.get(record.id) || []);
  if (units.length !== state.units.length) return false;
  state.records = next;
  state.units = units;
  setOrderMode('manual');
  return true;
}

function moveSelectedRecordsToTarget(recordId, targetId) {
  const from = state.records.findIndex(record => record.id === recordId);
  const to = state.records.findIndex(record => record.id === targetId);
  return from >= 0 && to >= 0 && moveSelectedRecordsAtGap(recordId, targetId, from < to);
}

function moveSelectedRecordsAtGap(recordId, targetId, after) {
  const ids = wholeGroups(selectedRecords.has(recordId) ? selectedRecords : new Set([recordId]));
  const remaining = state.records.filter(record => !ids.has(record.id));
  const target = remaining.findIndex(record => record.id === targetId);
  if (target<0) return false;
  const group = groupIndex().get(targetId);
  const start = target + 2 - (group?.index || 1);
  return placeRecords(ids, start + (after ? group?.size || 1 : 0));
}

function createDragCardPreview(drag, body) {
  const source = drag.capture;
  const rect = source.getBoundingClientRect();
  const scale = Math.min(.66, 310 / rect.width, 275 / rect.height);
  const viewZoom = viewScale / 100;
  const sourceWidth = rect.width / viewZoom;
  const ghost = document.createElement('div');
  ghost.className = `drag-card-preview ${el('invoiceCollection').className}`;
  ghost.dataset.layout = layoutMode;
  ghost.setAttribute('aria-hidden', 'true');
  const layer = document.createElement('div');
  layer.className = 'drag-card-layer';
  layer.style.width = `${sourceWidth}px`;
  layer.style.zoom = String(viewZoom);
  layer.style.transform = `scale(${scale})`;
  const selected = [...body.querySelectorAll('[data-record-id]')].filter(item => drag.ids.has(item.dataset.recordId) && item !== source);
  const cards = [source, ...selected].slice(0, 3);
  cards.reverse().forEach((card, index) => {
    const clone = card.cloneNode(true);
    clone.classList.remove('is-moving', 'is-drop-target', 'gap-left', 'gap-right', 'gap-up', 'gap-down');
    clone.classList.add('drag-card-copy');
    clone.style.width = `${sourceWidth}px`;
    clone.style.left = `${(cards.length - index - 1) * 6}px`;
    clone.style.top = `${(cards.length - index - 1) * 6}px`;
    clone.style.zIndex = String(index);
    const originalCanvases = card.querySelectorAll('canvas');
    clone.querySelectorAll('canvas').forEach((canvas, i) => {
      if (!originalCanvases[i]) return;
      canvas.width = originalCanvases[i].width; canvas.height = originalCanvases[i].height;
      if (canvas.width && canvas.height) canvas.getContext('2d').drawImage(originalCanvases[i], 0, 0);
    });
    layer.append(clone);
  });
  ghost.append(layer); document.body.append(ghost);
  drag.preview = ghost;
  drag.offsetX = (drag.x - rect.left) * scale;
  drag.offsetY = (drag.y - rect.top) * scale;
  // Measure once in list coordinates, independent of scroll and gap transforms.
  const top = body.getBoundingClientRect().top;
  const groups = groupIndex();
  const positions = new Map(state.records.filter(r=>!drag.ids.has(r.id)).map((r,i)=>[r.id,i+1]));
  drag.boxes = [];
  const edges = new Map();
  for (const node of body.querySelectorAll('[data-record-id]')) {
    const id = node.dataset.recordId;
    if (drag.ids.has(id)) { node.classList.add('is-moving'); continue; }
    const group = groups.get(id), box = node.getBoundingClientRect();
    const first = positions.get(id) - (group?.index || 1) + 1;
    const entry = {node, first, end:first+(group?.size || 1), left:box.left, right:box.right, top:box.top-top, bottom:box.bottom-top};
    const range = edges.get(first) || {start:entry};
    range.finish = entry;
    edges.set(first, range);
    entry.range = range;
    drag.boxes.push(entry);
  }
}

function showDragInsertion(drag, body, x, clientY) {
  const scroller = el('invoiceScroll'), bounds = scroller.getBoundingClientRect();
  const top = body.getBoundingClientRect().top, y = clientY - top;
  const inside = x >= bounds.left && x <= bounds.right && clientY >= bounds.top && clientY <= bounds.bottom;
  const grid = layoutMode === 'grid';
  let target, distance = Infinity;
  if (inside) for (const box of drag.boxes) {
    const dx = Math.max(box.left - x, 0, x - box.right), dy = Math.max(box.top - y, 0, y - box.bottom);
    if (dx * dx + dy * dy < distance) { target = box; distance = dx * dx + dy * dy; }
  }
  drag.preview.style.transform = 'translate3d('+(x-drag.offsetX)+'px,'+(clientY-drag.offsetY)+'px,0)';
  const marker = el('dragInsertMarker'), badge = el('dragSelectionBadge');
  const valid = target && distance <= 120 ** 2;
  const after = valid && (grid ? x >= (target.left + target.right)/2 : y >= (target.top + target.bottom)/2);
  const edge = valid ? (after ? target.range.finish : target.range.start) : null;
  const position = valid ? (after ? target.end : target.first) : 0;
  if (edge !== drag.edge || position !== drag.position) {
    drag.edge?.node.classList.remove('gap-left','gap-right','gap-up','gap-down');
    edge?.node.classList.add(grid ? (after?'gap-left':'gap-right') : (after?'gap-up':'gap-down'));
    drag.edge = edge;
    drag.position = position;
    const end = position + drag.ids.size - 1;
    badge.textContent = !valid ? '松开取消' : '移至第 '+position+(end>position?'–'+end:'')+' 条'+(target.end-target.first>1 ? (after?' · 组后':' · 组前'):'');
    badge.hidden = false;
    marker.classList.toggle('is-horizontal',!grid);
  }
  badge.style.left = Math.max(6,Math.min(x+16,window.innerWidth-194))+'px';
  badge.style.top = (clientY+60>bounds.bottom ? clientY-48 : clientY+16)+'px';
  marker.hidden = !valid;
  if (valid) {
    const lineY = top + (grid ? edge.top : after ? edge.bottom+6 : edge.top-6);
    const t = Math.max(bounds.top+4,lineY), b = Math.min(bounds.bottom-4,top+edge.bottom);
    marker.hidden = grid ? b <= t : lineY < bounds.top || lineY > bounds.bottom;
    Object.assign(marker.style,grid ?
      {left:((after?edge.right+6:edge.left-6)-2)+'px',top:t+'px',width:'4px',height:(b-t)+'px'} :
      {left:edge.left+'px',top:(lineY-2)+'px',width:(edge.right-edge.left)+'px',height:'4px'});
  }
  const zone = Math.min(82,bounds.height / 4);
  if (!inside || zone <= 0) return 0;
  const speed = Math.max(0,1-Math.min(clientY-bounds.top,bounds.bottom-clientY)/zone);
  return Math.sign(clientY-(bounds.top+bounds.bottom)/2)*speed*speed*18;
}

let selectionHandlersInstalled = false;
function setupListReordering(body) {
  if (selectionHandlersInstalled) return;
  selectionHandlersInstalled = true;
  body.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    const data = button.dataset;
    if (data.retry) retryFailedFile(data.retry);
    else if (data.removeFailed) removeFailedFile(data.removeFailed);
    else if (data.selectGroup) selectGroup(data.selectGroup);
    else if (data.moveRecord) openMoveDialog(data.moveRecord);
    else if (data.replaceRecord) requestInvoiceReplacement(data.replaceRecord);
    else if (data.unitPreview) openPreview(data.unitPreview);
    else if (data.unitDelete) deletePage(data.unitDelete);
    else if (data.unitMove) moveInvoiceGroup(data.unitMove, Number(data.direction));
  });
  let drag;
  let suppressClickUntil = 0;
  const region = el('invoiceCollection');
  const scroller = el('invoiceScroll');
  const paint = now => {
    if (!drag?.preview) return;
    drag.frame = 0;
    const speed = showDragInsertion(drag, body, drag.clientX, drag.clientY);
    const before = scroller.scrollTop;
    if (speed) scroller.scrollTop += Math.sign(speed)*Math.max(1,Math.abs(speed)*Math.min(2,(now-(drag.lastFrame || now-16))/16));
    drag.lastFrame = now;
    if (scroller.scrollTop !== before) schedulePaint();
  };
  const schedulePaint = () => {
    if (drag?.preview && !drag.frame) drag.frame = requestAnimationFrame(paint);
  };
  scroller.addEventListener('scroll',schedulePaint,{passive:true});
  const clean = () => {
    if (!drag) return;
    if (drag.frame) cancelAnimationFrame(drag.frame);
    body.querySelectorAll('.invoice-item').forEach(item => item.classList.remove('is-moving', 'is-drop-target', 'gap-left', 'gap-right', 'gap-up', 'gap-down'));
    drag?.preview?.remove();
    el('dragInsertMarker').hidden = true;
    el('selectionRect').hidden = true;
    el('dragSelectionBadge').hidden = true;
    if (drag?.capture?.hasPointerCapture?.(drag.pointerId)) drag.capture.releasePointerCapture(drag.pointerId);
    drag = null;
  };
  window.addEventListener('blur',clean);
  window.addEventListener('resize',clean);
  document.addEventListener('pointerdown', event => {
    suppressClickUntil = 0;
    if (drag || state.activeView === 'finance' || isLocked() || event.button !== 0 || !state.records.length) return;
    if (event.target.closest?.('dialog,.workspace-fixed,.topbar,.workspace-toolbar,.summary-grid,.batch-tools,.selection-actions,.page-delete-notice,.undo-empty-toast,.toast')) return;
    if (!event.target.closest?.('[data-record-id]') && event.clientY < region.getBoundingClientRect().top - 18) return;
    const item = event.target.closest('[data-record-id]');
    const interactive = event.target.closest('input, select, a, button');
    if (interactive && !interactive.matches('.reorder-handle,.invoice-page-preview')) return;
    if (event.pointerType === 'touch' && !event.target.closest('.reorder-handle')) return;
    if (item) {
      const recordId = item.dataset.recordId;
      // Do not shift cards by revealing selection actions before a preview click completes.
      drag = { kind: 'items', recordId, pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false, targetId: '', capture: item,
        modifiers: { ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey }, interactive: Boolean(interactive) };
    } else {
      event.preventDefault();
      drag = { kind: 'rect', pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false,
        additive: event.ctrlKey || event.metaKey || event.shiftKey ? [...selectedRecords] : [],
        boxes: [...body.querySelectorAll('[data-record-id]')].map(node => { const box = node.getBoundingClientRect(); return { id: node.dataset.recordId, left: box.left, top: box.top, right: box.right, bottom: box.bottom }; }), capture: region };
    }
  });
  document.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
    event.preventDefault();
    if (!drag.moved) { drag.moved = true; drag.capture.setPointerCapture?.(event.pointerId); }
    if (drag.kind === 'rect') {
      const rect = { left: Math.min(drag.x, event.clientX), top: Math.min(drag.y, event.clientY), right: Math.max(drag.x, event.clientX), bottom: Math.max(drag.y, event.clientY) };
      Object.assign(el('selectionRect').style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.right - rect.left}px`, height: `${rect.bottom - rect.top}px` });
      el('selectionRect').hidden = false;
      selectInvoicesInRect(rect, drag.boxes, drag.additive);
      return;
    }
    if (!drag.preview) {
      drag.ids = wholeGroups(selectedRecords.has(drag.recordId) ? selectedRecords : new Set([drag.recordId]));
      createDragCardPreview(drag, body);
    }
    drag.clientX = event.clientX;
    drag.clientY = event.clientY;
    schedulePaint();
  });
  document.addEventListener('pointerup', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (drag.preview) showDragInsertion(drag,body,event.clientX,event.clientY);
    const { kind, moved, recordId, ids, position, additive, modifiers, interactive } = drag;
    clean();
    if (kind === 'items' && moved && position && placeRecords(ids,position)) {
      render(); highlightPlacement(ids);
      toast('已移至第 '+position+(ids.size>1?'–'+(position+ids.size-1):'')+' 条');
    } else if (kind === 'items' && !moved && (!interactive || modifiers.ctrlKey || modifiers.metaKey || modifiers.shiftKey)) {
      selectInvoice(recordId, modifiers);
    } else if (kind === 'rect' && !moved && !additive.length) {
      selectedRecords.clear(); selectionAnchor = ''; updateSelectionVisuals();
    }
    if (moved) suppressClickUntil = Date.now() + 300;
  });
  document.addEventListener('pointercancel', clean);
  body.addEventListener('click', event => {
    if (Date.now() < suppressClickUntil || ((event.ctrlKey || event.metaKey || event.shiftKey) && event.target.closest('.invoice-page-preview'))) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  body.addEventListener('click', event => {
    const button = event.target.closest('[data-select-record]');
    if (button) selectInvoice(button.dataset.selectRecord, { ctrlKey: true });
  });
  document.addEventListener('keydown', event => {
    if (state.activeView === 'finance' || isLocked() || document.querySelector('dialog[open]') || event.target?.closest?.('input,select,textarea,[contenteditable]')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault(); visibleInvoiceRecords().forEach(record => selectedRecords.add(record.id)); updateSelectionVisuals();
    } else if (event.key === 'Escape') { if (drag) { clean(); return; } selectedRecords.clear(); selectionAnchor = ''; updateSelectionVisuals(); }
  });
}


function moveRecordToPosition(recordId, position) {
  if (isLocked()) return false;
  const from = state.records.findIndex(record => record.id === recordId);
  if (from < 0 || !Number.isInteger(position) || position < 1 || position > state.records.length) {
    toast(`请输入 1 到 ${state.records.length} 的顺序编号`);
    return false;
  }
  return placeRecords(wholeGroups(new Set([recordId])), position);
}

let movePlan = null;
function openMoveDialog(recordId) {
  if (isLocked() || state.activeView !== 'review') return;
  const ids = wholeGroups(recordId ? new Set([recordId]) : selectedRecords);
  const all = state.records.map(r => r.id);
  const first = all.findIndex(id => ids.has(id));
  const remaining = state.records.filter(r => !ids.has(r.id));
  if (!remaining.length) return toast('整批已绑定为一组，解散组后可单独移动');
  if (first < 0 || all.length - remaining.length !== ids.size) return;
  const max = remaining.length + 1;
  movePlan = { ids, all, first, remaining, max };
  const batch = ids.size > 1;
  const hidden = ids.size - visibleInvoiceRecords().filter(r => ids.has(r.id)).length;
  el('moveTitle').textContent = batch ? `移动选中的 ${ids.size} 条` : '移动票据';
  el('moveSource').textContent = batch
    ? '保留所选票据的相对顺序' + (hidden ? `，含筛选隐藏的 ${hidden} 条` : '')
    : `当前第 ${first + 1} 条 · ${state.records[first].source}`;
  el('moveRange').textContent = (batch ? '起始编号 ' : '') + `1–${max}`;
  el('movePosition').value = String(first + 1);
  previewMove();
  el('moveDialog').showModal();
  el('movePosition').select?.();
}

function previewMove() {
  if (!movePlan) return;
  const {ids, all, first, remaining, max} = movePlan;
  const raw = el('movePosition').value.trim().normalize('NFKC');
  const n = Number(raw);
  const valid = /^\d+$/.test(raw) && Number.isInteger(n) && n >= 1 && n <= max;
  const same = valid && first === n - 1 && all.slice(first, first + ids.size).every(id => ids.has(id));
  if (valid && splitsGroup(remaining,n)) {
    const group=groupIndex().get(remaining[n-1].id);
    const before=n-group.index+1;
    el('movePreview').textContent=`第 ${n} 条位于组 ${group.number} 内，请选组前 ${before} 或组后 ${before+group.size}`;
    el('moveSubmit').disabled=true;
    el('movePosition').setAttribute('aria-invalid','true');
    return null;
  }
  el('movePosition').setAttribute('aria-invalid', String(!valid));
  el('moveSubmit').disabled = !valid || same;
  const next = remaining[n - 1];
  const range = ids.size > 1 ? `${n}–${n + ids.size - 1}` : n;
  el('movePreview').textContent = !valid ? `请输入 1 到 ${max} 的整数` : same ? '输入新编号，按回车确认' :
    `移至第 ${range} 条 · ` + (next ? `排在「${next.source}」前` : '排在整批最后');
  return valid && !same ? n : null;
}

el('moveSelectedButton').addEventListener('click', () => openMoveDialog());
el('movePosition').addEventListener('input', previewMove);
for (const id of ['moveFirst', 'moveLast']) el(id).addEventListener('click', () => {
  el('movePosition').value = String(id === 'moveFirst' ? 1 : movePlan.max);
  previewMove();
  el('movePosition').select?.();
});
for (const id of ['moveCancel', 'moveClose']) el(id).addEventListener('click', () => el('moveDialog').close());
el('moveDialog').addEventListener('close', () => { movePlan = null; });
el('moveForm').addEventListener('submit', event => {
  event.preventDefault();
  const position = previewMove();
  if (!position || isLocked()) return;
  const { ids, all } = movePlan;
  if (all.length !== state.records.length || all.some((id, i) => state.records[i].id !== id)) {
    el('moveDialog').close();
    return toast('票据顺序已改变，请重新选择');
  }
  if (!placeRecords(ids, position)) return;
  el('moveDialog').close();
  render();
  highlightPlacement(ids);
  toast(ids.size === 1 ? `已移至整批第 ${position} 条` : `已移至第 ${position}–${position + ids.size - 1} 条`);
});

function moveGroupBefore(fromId, toId) {
  const source = state.units.find(unit => unit.id === fromId), target = state.units.find(unit => unit.id === toId);
  if (!source || !target || source.recordId === target.recordId) return false;
  const from = state.records.findIndex(record => record.id === source.recordId);
  const to = state.records.findIndex(record => record.id === target.recordId);
  return moveRecordToPosition(source.recordId, to + 1 - (from < to ? 1 : 0));
}


function observeListThumbnails(body) {
  const draw = canvas => {
    if (canvas.dataset.painting || canvas.dataset.painted || !canvas.isConnected) return;
    const unit = state.units.find(item => item.id === canvas.dataset.thumb);
    if (!unit) return;
    canvas.dataset.painting = '1';
    renderUnitThumbnail(unit, canvas).catch(error => console.warn('thumbnail', error)).finally(() => delete canvas.dataset.painting);
  };
  if (typeof IntersectionObserver !== 'undefined') {
    thumbnailObserver ??= new IntersectionObserver(entries => entries.forEach(entry => { if (entry.isIntersecting) { thumbnailObserver.unobserve(entry.target); draw(entry.target); } }), { root: el('invoiceScroll'), rootMargin: '180px' });
    body.querySelectorAll('[data-thumb]:not([data-painted])').forEach(canvas => thumbnailObserver.observe(canvas));
  } else body.querySelectorAll('[data-thumb]').forEach(draw);
}

function moveInvoiceGroup(id, direction) {
  if (isLocked()) return;
  const unit = state.units.find(item => item.id === id);
  if (!unit) return;
  const position = state.records.findIndex(record => record.id === unit.recordId) + 1;
  if (!moveRecordToPosition(unit.recordId, position + direction)) return;
  render();
  const buttons = [...el('invoiceBody').querySelectorAll('[data-unit-move]')];
  buttons.find(button => button.dataset.unitMove === id && Number(button.dataset.direction) === direction && !button.disabled)?.focus();
  toast('已更新顺序，导出将使用此顺序');
}

function syncRecordPages(record) {
  record.pages = state.units.filter(unit => unit.recordId === record.id).map(unit => unit.page).sort((a, b) => a - b);
  record.page = record.pages[0];
  record.pageCount = record.pages.length;
}

function rebuildInvoiceKeys(batch = state) {
  batch.invoiceKeys.clear();
  const firstPageText = new Map();
  for (const unit of batch.units) {
    if (!firstPageText.has(unit.recordId)) firstPageText.set(unit.recordId, unit.text || '');
  }
  batch.records.filter(record => (record.included || record.linkedInvoiceId) && Number.isFinite(record.amount)).forEach(record => {
    invoiceDedupKeys(record, firstPageText.get(record.id) || '').forEach(key => batch.invoiceKeys.add(key));
  });
}

function deletePage(id) {
  if (isLocked()) return;
  const index = state.units.findIndex(unit => unit.id === id);
  const unit = state.units[index];
  const record = state.records.find(record => record.id === unit?.recordId);
  if (!unit || !record) return;
  addDeletionHistory({ unit, record: { ...record, pages: [...(record.pages || [record.page])] }, index,
    previousId: state.units[index - 1]?.id, nextId: state.units[index + 1]?.id });
  state.units.splice(index, 1);
  if (state.units.some(item => item.recordId === record.id)) syncRecordPages(record);
  else state.records = state.records.filter(item => item !== record);
  reconcileFlightAmounts();
  rebuildInvoiceKeys();
  syncRecordsToUnits();
  render();
  const cards = el('invoiceBody').querySelectorAll('[data-unit-delete]');
  (cards[Math.min(index, cards.length - 1)] || el('undoPageDeleteButton')).focus({ preventScroll: true });
  toast('已删除此页，可在列表上方撤销；原始文件保持完整');
  tour?.advance('delete','undo');
}

function undoPageDelete() {
  if (isLocked() || !deletedPages.length) return;
  if (previewDirty) return toast('请先保存或重置核对修改，再撤销操作');
  if (['batch', 'replace'].includes(deletedPages.at(-1).kind)) return undoBatchDelete();
  const deletion = deletedPages[deletedPages.length - 1];
  if (hasMileageDuplicate(deletion.record)) return toast('本批已有相同行程截图，请先移除重复项再撤销');
  let record = state.records.find(record => record.id === deletion.record.id);
  if (!record && Number.isFinite(deletion.record.amount)) {
    const keys = invoiceDedupKeys(deletion.record, deletion.unit.text || '');
    if (keys.some(key => state.invoiceKeys.has(key))) return toast('本批已有相同发票，请先移除重复项再撤销');
  }
  deletedPages.pop();
  if (!record) {
    record = { ...deletion.record };
    state.records.push(record);
  }
  const nextIndex = state.units.findIndex(unit => unit.id === deletion.nextId);
  const previousIndex = state.units.findIndex(unit => unit.id === deletion.previousId);
  const index = nextIndex >= 0 ? nextIndex : previousIndex >= 0 ? previousIndex + 1 : Math.min(deletion.index, state.units.length);
  state.units.splice(index, 0, deletion.unit);
  syncRecordPages(record);
  reconcileFlightAmounts();
  rebuildInvoiceKeys();
  syncRecordsToUnits();
  render();
  el('invoiceBody').querySelector(`[data-unit-delete="${deletion.unit.id}"]`)?.focus({ preventScroll: true });
  toast('已恢复页面，并同步更新明细和合计');
  tour?.advance('undo','details');
}

async function renderUnitThumbnail(unit, canvas) {
  const fileItem = state.files.find(item => item.id === unit?.fileId);
  if (!fileItem?.pdfDoc || !canvas.isConnected) return;
  const key = `${unit.fileId}:${unit.page}`;
  if (!thumbnailCache.has(key)) {
    const job = thumbnailQueue.then(async () => {
      const page = await fileItem.pdfDoc.getPage(unit.page);
      const viewport = page.getViewport({ scale: 1 });
      const scale = Math.min(340 / viewport.width, 330 / viewport.height) * Math.min(2, window.devicePixelRatio || 1);
      const renderViewport = page.getViewport({ scale });
      const cached = document.createElement('canvas');
      cached.width = Math.ceil(renderViewport.width);
      cached.height = Math.ceil(renderViewport.height);
      await page.render({ canvasContext: cached.getContext('2d'), viewport: renderViewport }).promise;
      return cached;
    });
    thumbnailCache.set(key, job);
    thumbnailQueue = job.catch(() => {});
    job.catch(() => thumbnailCache.delete(key));
  }
  const cached = await thumbnailCache.get(key);
  if (!canvas.isConnected) return;
  canvas.width = cached.width;
  canvas.height = cached.height;
  canvas.getContext('2d').drawImage(cached, 0, 0);
  canvas.dataset.painted = '1';
}

let travelPlan=null;
el('travelClose').addEventListener('click',()=>el('travelDialog').close());
el('travelCancel').addEventListener('click',()=>el('travelDialog').close());
el('travelDialog').addEventListener('close',()=>{travelPlan=null;});
el('travelApply').addEventListener('click',applyTravelPlan);

function openTravelPlan(skips=[],ids=null){
  if(isLocked() || previewDirty || financeDirty)return;
  const rows=state.records.filter(r=>(!ids || ids.has(r.fileId)) && !isMileageRecord(r));
  const plan=matchTravel(rows,state.units);
  const {groups,loose,unmatched,redPairs,conflicts}=plan;
  const excluded=[...redPairs,...conflicts];
  const entries=[...groups.flatMap(g=>g.entries),...loose];
  if(!ids && !entries.length && !groups.length && !unmatched.length)return toast('没有可整理的未成组票据');
  if(!groups.length && !entries.some(e=>e.rows.length>1) && !skips.length && !unmatched.length)return toast('没有匹配到申请和相关附件');
  const matched=entries.filter(e=>e.rows.length>1);
  const date=d=>d?.slice(5)||'日期待核对';
  const labels=new Map(groups.map(({request,info},i)=>[request,(i+1)+' · '+(info.city||'申请')+' '+date(info.start)+' 至 '+date(info.end)]));
  const lines=es=>es.map(e=>{
    const first=e.rows[0], others=e.rows.slice(1);
    const references=e.requests.map(r=>groups.findIndex(g=>g.request===r)+1).join('、');
    const extra=excluded.filter(pair=>pair.primary===first).map(p=>p.secondary.amount<0?'原抬头红票':'同航班代订票');
    const flags=[...e.warnings,...extra].join(' · ');
    const segments=e.segments.map(s=>'<small class="travel-leg">'+escapeHtml(s.day.slice(5)+' '+s.time+' '+s.city+' · '+(s.ref?'申请 '+s.ref:'待核对')+(s.outside?' · 超出时段':''))+'<b>¥'+money.format(s.amount)+'</b></small>').join('');
    const names=e.rows.map(r=>r.source+' 第'+r.page+'页').join(' / ');
    return '<li title="'+escapeHtml(names)+'"><span>'+escapeHtml(e.days.map(date).join('、')||'待核对')+'</span><span>'+
      escapeHtml(first.seller || first.source)+(others.length?' ＋ '+others.length+' 份关联资料':'')+
      (e.requests.length>1?'<small>关联申请 '+references+'</small>':'')+
      (flags?'<em>'+escapeHtml(flags)+'</em>':'')+segments+'</span><b>¥'+money.format(first.amount)+'</b></li>';
  }).join('');
  const section=(title,es,open=false)=>'<details'+(open?' open':'')+'><summary>'+escapeHtml(title)+'<b>'+es.length+' 笔</b></summary><ul>'+lines(es)+'</ul></details>';
  const files=(title,names)=>names.length?'<details><summary>'+title+'<b>'+names.length+' 份</b></summary><ul>'+names.map(n=>'<li>'+escapeHtml(n)+'</li>').join('')+'</ul></details>':'';
  el('travelSummary').textContent=(ids?'本次导入 · ':'未成组 · ')+groups.length+' 份申请 · '+entries.length+' 笔费用 · 预计计入 ¥'+money.format(entries.reduce((n,e)=>n+Math.round(e.rows[0].amount*100),0)/100);
  const outside=rows.filter(r=>r.binding || (!r.included && r.status!=='attachment'));
  el('travelList').innerHTML=(excluded.length?'<p>确认后保留原件，另列 '+redPairs.length+' 张旧抬头红票和 '+conflicts.length+' 张疑似重复的代订票，不计入金额。请核对后确认。</p>':'')+
    groups.map(g=>{
      const shared=loose.filter(e=>e.requests.includes(g.request)).length;
      const label=labels.get(g.request)+(g.info.approved?'':' · 未确认通过')+(shared?' · 另关联 '+shared+' 笔':'');
      return section(label,g.entries);
    }).join('')+
    (loose.length?section(groups.length?'跨申请或待核对 · 每张票只计一次':'发票与相关附件',loose,true):'')+
    files('未能配对的附件',unmatched.map(r=>r.source))+
    files('已成组或未计入，保持原样',outside.map(r=>r.source))+
    files('未导入的表格、汇总件及其他格式',skips);
  el('travelApply').disabled=!matched.length&&!groups.some(g=>g.entries.length);
  travelPlan={...plan,labels};
  el('travelDialog').showModal();
  el('travelList').scrollTop=0;
}

function applyTravelPlan(){
  if(!travelPlan||isLocked())return;
  const {groups,loose,conflicts,redPairs,labels}=travelPlan;
  let number=Math.max(0,...state.records.map(r=>r.binding?.number||0));
  const order=[];
  function bind(rows,label){
    order.push(...rows);
    if(rows.length<2)return;
    const id=crypto.randomUUID();
    number++;
    rows.forEach((r,order)=>{r.binding={id,number,order};r.travelLabel=label;});
  }
  for(const {secondary} of [...conflicts,...redPairs]){
    secondary.included=false;
    secondary.status='review';
    secondary.reviewReason=secondary.amount<0?'关联旧抬头红票，已保留换开票，请复核。':'同航班同日同额，已计航空电子客票，请核对代订票。';
  }
  for(const g of groups){
    bind([g.request,...g.entries.flatMap(e=>e.rows)],labels.get(g.request));
  }
  for(const e of loose){
    const refs=e.requests.map(r=>groups.findIndex(g=>g.request===r)+1);
    bind(e.rows,(refs.length?'关联 '+refs.join('、')+' · ':'')+e.warnings.join(' · '));
  }
  for(const e of [...groups.flatMap(g=>g.entries),...loose]){
    const r=e.rows[0];
    if(e.segments.length){
      r.travelSegments=e.segments.map(s=>s.day+' '+s.time+' '+s.city+' · '+(s.ref?'申请 '+s.ref:'待核对')+' ¥'+money.format(s.amount)+(s.outside?'（超出申请时段）':''));
    }
    if(e.warnings.length){
      if(e.warnings.some(w=>/不一致|不在申请期|申请重叠/.test(w))){
        r.reviewReason=[r.reviewReason,...e.warnings].filter(Boolean).join(' · ');
        r.status='review';r.confirmed=false;
      }
      r.travelLabel=[r.travelLabel||'',...e.warnings.filter(w=>!r.travelLabel?.includes(w))].filter(Boolean).join(' · ');
    }
  }
  const rank=new Map(order.map((r,i)=>[r.id,i]));
  const first=state.units.findIndex(u=>rank.has(u.recordId));
  const moved=state.units.filter(u=>rank.has(u.recordId)).sort((a,b)=>rank.get(a.recordId)-rank.get(b.recordId));
  const rest=state.units.filter(u=>!rank.has(u.recordId));
  rest.splice(first,0,...moved);
  state.units=rest;
  selectedRecords.clear();selectionAnchor='';
  setOrderMode('manual');syncRecordsToUnits();
  el('travelDialog').close();
  render();
  toast('已按申请日期整理，跨申请票据单独保留');
}

function autoArrangeFiles(silent = false) {
  if (isLocked()) return;
  // Old paired drafts can contain the same page ID multiple times.
  const all = [...new Map(state.units.map(unit => [unit.id, unit])).values()];
  const bound = groupIndex(), counts = new Map();
  for (const u of all) counts.set(u.recordId,(counts.get(u.recordId)||0)+1);
  const original = all.filter(u=>!bound.has(u.recordId) && counts.get(u.recordId)===1);
  const groups = [];
  const flightTypes = ['flight-boarding', 'flight-invoice', 'flight-itinerary'];
  const flightRank = { 'flight-boarding': 0, 'flight-invoice': 1, 'flight-itinerary': 2 };
  const flightKeys = [...new Set(original.map(unit => unit.orderMeta?.key).filter(Boolean))];
  flightKeys.forEach(key => {
    const items = original.filter(unit => unit.orderMeta?.key === key && flightTypes.includes(unit.orderMeta?.type));
    if (new Set(items.map(unit => unit.orderMeta.type)).size >= 2) groups.push(items);
  });
  const unitAmount = unit => state.records.find(record => record.id === unit.recordId)?.amount;
  const knownPrefixes = ['CA','MU','CZ','HU','SC','MF','ZH','HO','FM','KN','JD','BK','GS','GJ','NS','EU','PN','TV','KY','QW','GX','AQ','LT','JR','RY','FU','UQ','DR','8L','9C','3U'];
  const pairedIds = new Set(groups.flat().map(unit => unit.id));
  const looseInvoices = original.filter(unit => unit.orderMeta?.type === 'flight-invoice' && !pairedIds.has(unit.id) &&
    !knownPrefixes.some(prefix => unit.orderMeta?.key?.startsWith(prefix)));
  looseInvoices.forEach(invoice => {
    const invoiceAmount = unitAmount(invoice);
    const amountMatches = groups.filter(group => group.some(unit => unit.orderMeta.type === 'flight-itinerary' && Number.isFinite(invoiceAmount) && unitAmount(unit) === invoiceAmount));
    const seller = state.records.find(record => record.id === invoice.recordId)?.seller || '';
    const prefix = flightPrefixFromSeller(seller);
    const airlineMatches = prefix ? groups.filter(group => group.some(unit => unit.orderMeta?.key?.startsWith(prefix))) : [];
    const target = amountMatches.length === 1 ? amountMatches[0]
      : airlineMatches.length === 1 ? airlineMatches[0]
      : (groups.length === 1 && !groups[0].some(unit => unit.orderMeta.type === 'flight-invoice') ? groups[0] : null);
    if (target) {
      const matchedKey = target.find(unit => unit.orderMeta?.key)?.orderMeta?.key || '';
      if (matchedKey) invoice.orderMeta.key = matchedKey;
      target.push(invoice);
    }
  });
  groups.forEach(group => group.sort((a, b) => flightRank[a.orderMeta.type] - flightRank[b.orderMeta.type]));
  const taxiInvoices = original.filter(unit => unit.orderMeta?.type === 'taxi-invoice');
  const availableTrips = original.filter(unit => unit.orderMeta?.type === 'taxi-itinerary');
  taxiInvoices.forEach(invoice => {
    const candidates = availableTrips.filter(trip => !trip.__paired).sort((a, b) => {
      const sameFileA = a.fileId === invoice.fileId ? 0 : 1;
      const sameFileB = b.fileId === invoice.fileId ? 0 : 1;
      return sameFileA - sameFileB || Math.abs(a.page - invoice.page) - Math.abs(b.page - invoice.page);
    });
    const trip = candidates[0];
    if (trip) {
      trip.__paired = true;
      groups.push([invoice, trip]);
    }
  });
  availableTrips.forEach(trip => delete trip.__paired);
  if (!groups.length) {
    if (!silent) toast('未从票面识别出可自动配对的凭证，可直接拖动排序');
    return;
  }

  const memberToGroup = new Map();
  groups.forEach((group, index) => group.forEach(unit => memberToGroup.set(unit.id, index)));
  const emitted = new Set();
  const arranged = [];
  all.forEach(unit => {
    const groupIndex = memberToGroup.get(unit.id);
    if (groupIndex == null) arranged.push(unit);
    else if (!emitted.has(groupIndex)) {
      arranged.push(...groups[groupIndex]);
      emitted.add(groupIndex);
    }
  });
  state.units = arranged;
  setOrderMode('paired');
  syncRecordsToUnits();
  if (!silent) {
    render();
    toast('已按票面内容完成凭证配对排序');
  }
}

function restoreImportOrder() {
  if (isLocked()) return;
  state.units.sort((a, b) => a.importOrder - b.importOrder);
  setOrderMode('import');
  syncRecordsToUnits();
  render();
  toast(boundRecords().size?'已恢复导入顺序，保留组内顺序':'已恢复文件导入顺序及原始页序');
}

function invoiceSortGroups() {
  const flightTypes = ['flight-boarding', 'flight-invoice', 'flight-itinerary'];
  const flightRank = { 'flight-boarding': 0, 'flight-invoice': 1, 'flight-itinerary': 2 };
  const groups = [], consumed = new Set();
  const records = new Map(state.records.map(record => [record.id, record]));
  // Index once. Only pair single-page records so a linked page cannot be consumed twice.
  const byRecord = new Map(), flights = new Map(), bound = groupIndex();
  for (const unit of state.units) {
    if (!byRecord.has(unit.recordId)) byRecord.set(unit.recordId, []);
    byRecord.get(unit.recordId).push(unit);
  }
  for (const unit of state.units) {
    const { key, type } = unit.orderMeta || {};
    if (bound.has(unit.recordId) || !key || !flightTypes.includes(type) || byRecord.get(unit.recordId).length > 1) continue;
    if (!flights.has(key)) flights.set(key, []);
    flights.get(key).push(unit);
  }
  state.units.forEach((unit, index) => {
    if (consumed.has(unit.id)) return;
    let members = byRecord.get(unit.recordId);
    const key = unit.orderMeta?.key;
    const manual = bound.get(unit.recordId);
    if (manual) {
      members = manual.members.flatMap(r=>byRecord.get(r.id)||[]);
    } else if (members.length === 1 && flights.has(key) && flightTypes.includes(unit.orderMeta?.type)) {
      members = flights.get(key);
    } else if (members.length === 1 && unit.orderMeta?.type === 'taxi-invoice') {
      const following = state.units[index + 1];
      if (following?.orderMeta?.type === 'taxi-itinerary' && !consumed.has(following.id)
          && !bound.has(following.recordId) && byRecord.get(following.recordId).length === 1) members = [unit, following];
    }
    members.forEach(candidate => consumed.add(candidate.id));
    if (members === flights.get(key)) members.sort((a, b) => flightRank[a.orderMeta.type] - flightRank[b.orderMeta.type]);
    const billable = members.map(member => records.get(member.recordId)).filter(record => record?.included);
    const relevant = billable.length ? billable : members.map(member => records.get(member.recordId)).filter(Boolean);
    const date = relevant.map(record => record.date).filter(Boolean).sort()[0] || '';
    const company = relevant.map(record => record.seller?.trim()).find(seller => seller && !/待核对|未识别|文件读取失败/.test(seller)) || '';
    const priced = [...new Map(relevant.filter(record => Number.isFinite(record.amount)).map(record => [record.id, record])).values()];
    const amount = priced.length ? priced.reduce((sum, record) => sum + Math.round(record.amount * 100), 0) / 100 : null;
    const type = relevant.length ? reviewTypeLabel(relevant[0]) : '';
    groups.push({ members, date, company, amount, type, index });
  });
  return groups;
}

function getSortDefinition(mode) {
  const modes = {
    date: { field: 'date', descending: false }, 'date-desc': { field: 'date', descending: true },
    company: { field: 'company', descending: false }, 'company-desc': { field: 'company', descending: true },
    amount: { field: 'amount', descending: false }, 'amount-desc': { field: 'amount', descending: true },
    type: { field: 'type', descending: false }
  };
  return modes[mode] || null;
}

function sortInvoiceGroups(field, descending = false, silent = false) {
  if (isLocked()) return;
  const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
  const secondary = getSortDefinition(secondarySort);
  const groups = invoiceSortGroups();
  const compareField = (a, b, key, reverse) => {
    const validA = key === 'amount' ? Number.isFinite(a[key]) : Boolean(a[key]);
    const validB = key === 'amount' ? Number.isFinite(b[key]) : Boolean(b[key]);
    if (!validA && !validB) return 0;
    if (!validA) return 1;
    if (!validB) return -1;
    const comparison = key === 'amount' ? a[key] - b[key] : collator.compare(a[key], b[key]);
    return comparison * (reverse ? -1 : 1);
  };
  groups.sort((a, b) => compareField(a, b, field, descending)
    || (secondary && secondary.field !== field ? compareField(a, b, secondary.field, secondary.descending) : 0)
    || a.index - b.index);
  state.units = groups.flatMap(group => group.members);
  setOrderMode(field + (descending ? '-desc' : ''));
  syncRecordsToUnits();
  if (!silent) { render(); toast('已按主排列和副排列更新顺序'); }
}

function sortByInvoiceDate(silent = false, descending = false) { sortInvoiceGroups('date', descending, silent); }
function sortByCompanyName(silent = false, descending = false) { sortInvoiceGroups('company', descending, silent); }
function sortByPrice(silent = false, descending = false) { sortInvoiceGroups('amount', descending, silent); }


function syncRecordsToUnits() {
  const rank = new Map();
  state.units.forEach((unit,index) => { if (!rank.has(unit.recordId)) rank.set(unit.recordId,index); });
  state.records.sort((a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  // Import order, undo and draft recovery may interleave manually bound records.
  const groups=boundRecords();
  if (!groups.size) return;
  const ordered=[], seen=new Set(), pages=new Map();
  for (const r of state.records) {
    const id=r.binding?.id;
    if (!groups.has(id)) ordered.push(r);
    else if (!seen.has(id)) { ordered.push(...groups.get(id)); seen.add(id); }
  }
  for (const u of state.units) {
    if(!pages.has(u.recordId)) pages.set(u.recordId,[]);
    pages.get(u.recordId).push(u);
  }
  const units=ordered.flatMap(r=>pages.get(r.id)||[]);
  if(units.length===state.units.length) {state.records=ordered;state.units=units;}

}

function flightPrefixFromSeller(seller) {
  const mapping = [
    [/山东航空/, 'SC'], [/南方航空/, 'CZ'], [/中国国航|国际航空/, 'CA'], [/东方航空/, 'MU'],
    [/海南航空/, 'HU'], [/厦门航空/, 'MF'], [/深圳航空/, 'ZH'], [/吉祥航空/, 'HO'], [/四川航空/, '3U']
  ];
  return mapping.find(([pattern]) => pattern.test(seller))?.[1] || '';
}

function openEdit(id, selectedPage = null) {
  const record = state.records.find(item => item.id === id);
  if (!record) return;
  const unit = state.units.find(item => item.recordId === id && (!selectedPage || item.page === selectedPage)) || state.units.find(item => item.recordId === id);
  if (unit) return openPreview(unit.id);
  el('editId').value = id;
  el('editDate').value = record.date;
  el('editCategory').value = ['交通','住宿','机票','保险','研发耗材','技术服务','办公设备','其他','附件'].includes(record.category) ? record.category : '其他';
  el('editSeller').value = record.seller;
  el('editBuyer').value = record.buyer || '';
  el('editBuyerTaxId').value = record.buyerTaxId || '';
  el('editNumber').value = record.number;
  el('editAmount').value = record.amount ?? '';
  el('editIncluded').value = String(record.included);
  el('editPreviewTitle').textContent = `${record.source}${record.page ? ` · 第 ${record.page} 页` : ''}`;
  el('editPreviewLoading').textContent = '正在生成票面…';
  el('editPreviewLoading').hidden = false;
  el('editStatusHint').textContent = record.reviewReason || (record.pages?.length > 1 ? `共 ${record.pages.length} 页，金额只计一次。` : '');
  const pageSelect = el('editPageSelect');
  pageSelect.innerHTML = (record.pages || [record.page]).map(page => `<option value="${page}">第 ${page} 页</option>`).join('');
  pageSelect.value = String(record.pages?.includes(selectedPage) ? selectedPage : record.page);
  pageSelect.hidden = !(record.pages?.length > 1);
  el('editDialog').showModal();
  editPreviewState.rotation = 0;
  resetTransform(editPreviewState, el('editPreviewCanvas'), el('editZoomReset'));
  requestAnimationFrame(() => renderRecordPreview(record));
}

function capturePreviewScope(id) {
  const recordId = state.units.find(unit => unit.id === id)?.recordId;
  const visibleIds = new Set((state.activeView === 'finance' ? financeVisibleRecords() : visibleInvoiceRecords()).map(record => record.id));
  previewRecordScope = visibleIds.has(recordId) && visibleIds.size < state.records.length ? visibleIds : null;
}

function previewUnits() {
  return previewRecordScope ? state.units.filter(unit => previewRecordScope.has(unit.recordId)) : state.units;
}

async function openPreview(id) {
  if (previewDirty) return toast('有未保存的核对内容，请先保存或重置修改');
  const unit = state.units.find(item => item.id === id);
  const record = state.records.find(item => item.id === unit?.recordId);
  const fileItem = state.files.find(item => item.id === unit?.fileId);
  if (!unit || !fileItem?.pdfDoc) return toast('当前票据暂时无法预览');
  if (!el('previewDialog').open) capturePreviewScope(id);

  previewState.unitId = unit.id;
  previewState.rotation = 0;
  updatePreviewNavigation();

  renderPreviewDetails(record, unit);
  if (!el('previewDialog').open) {
    el('previewCanvas').width = 1;
    el('previewCanvas').height = 1;
    el('previewDialog').showModal();
    el('closePreviewButton').focus({ preventScroll: true });
    tour?.advance('preview','rotate');
  }
  el('previewDetails').parentElement.scrollTop = 0;
  resetPreviewTransform();
  await renderCurrentPreview();
}

async function renderCurrentPreview() {
  const revision = ++previewRenderRevision;
  const unit = state.units.find(item => item.id === previewState.unitId);
  const fileItem = state.files.find(item => item.id === unit?.fileId);
  if (!unit || !fileItem?.pdfDoc || !el('previewDialog').open) return;
  const canvas = el('previewCanvas');
  const loading = el('previewLoading');
  const rotation = previewState.rotation;
  canvasTasks.get(canvas)?.task?.cancel();
  canvasTasks.delete(canvas);
  previewStage.classList.add('is-loading');
  previewStage.setAttribute('aria-busy', 'true');
  loading.hidden = false;
  loading.textContent = '正在生成预览…';
  await new Promise(resolve => requestAnimationFrame(resolve));
  if (revision !== previewRenderRevision) return;
  try {
    await renderPdfPageToCanvas(fileItem, unit.page, canvas, previewStage, loading, rotation);
  } catch (error) {
    if (revision !== previewRenderRevision) return;
    console.error(error);
    loading.textContent = '预览生成失败，请重新切换页面';
  } finally {
    if (revision === previewRenderRevision) {
      previewStage.classList.remove('is-loading');
      previewStage.setAttribute('aria-busy', 'false');
    }
  }
}

function stepPreview(direction) {
  const units = previewUnits();
  const currentIndex = units.findIndex(unit => unit.id === previewState.unitId);
  if (currentIndex < 0) return;
  const nextIndex = currentIndex + direction;
  if (nextIndex < 0 || nextIndex >= units.length) return;
  return openPreview(units[nextIndex].id);
}

function jumpPreviewPage() {
  const units = previewUnits();
  const value = el('previewPageInput').value.trim();
  const page = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(page) || page < 1 || page > units.length) {
    updatePreviewNavigation();
    return toast(`请输入 1–${units.length} 之间的整数页码`);
  }
  const unit = units[page - 1];
  if (unit.id === previewState.unitId) return;
  if (previewDirty) {
    updatePreviewNavigation();
    return toast('有未保存的核对内容，请先保存或重置修改');
  }
  return openPreview(unit.id);
}

function renderPreviewDetails(record, unit) {
  const hasAmount = Number.isFinite(record?.amount);
  const included = record?.included && hasAmount;
  const status = record?.status === 'review' ? '待核对' : record?.status === 'attachment' ? '附件' : record?.confirmed ? '已人工核对' : '已识别 · 尚未人工核对';
  el('previewDetails').innerHTML = `<div class="preview-amount"><span>票据金额（元）</span><strong>${hasAmount ? `¥${money.format(record.amount)}` : '未识别'}</strong><p>${included ? '计入本批合计' : '未计入本批合计'}${record?.pages?.length > 1 ? ' · 多页金额仅计一次' : ''}</p></div>
    <div class="preview-record-status ${record?.status === 'review' ? 'needs-review' : ''}"><span class="recognition-dot ${record?.status === 'review' ? 'is-red' : 'is-green'}" aria-hidden="true"></span><div><strong>${status}</strong><p>金额来源：${escapeHtml(record?.amountSource || (hasAmount ? '票面自动提取' : '尚未识别'))}</p></div></div>`;
  el('previewStatusHint').textContent = [record?.reviewReason,...(record?.travelSegments||[])].filter(Boolean).join('\n');
  el('previewDetailsTitle').textContent = unit.source;
  el('previewDetailsTitle').title = unit.source;
  el('previewPageHint').textContent = record?.pages?.length > 1 ? `原文件第 ${unit.page} 页 · 此发票保留 ${record.pages.length} 页，金额仅计一次` : `原文件第 ${unit.page} 页`;
  el('previewDate').value = record?.date || '';
  el('previewSeller').value = record?.seller || '';
  el('previewBuyer').value = record?.buyer || '';
  el('previewBuyerTaxId').value = record?.buyerTaxId || '';
  el('previewBuyerStatus').textContent = buyerReviewLabel(record || {});
  el('previewNumber').value = record?.number || '';
  el('previewAmount').value = record?.amount ?? '';
  el('previewCategory').value = record?.category || '其他';
  el('previewIncluded').value = String(Boolean(record?.included));
  el('previewForm').querySelectorAll('input, select').forEach(input => { input.disabled = isLocked(); input.removeAttribute('aria-invalid'); });
  const trip = record?.mileage;
  el('previewInvoiceFields').hidden = Boolean(trip);
  el('previewMileageFields').hidden = !trip;
  el('previewMileageConfirmation').hidden = trip?.kind !== 'planned';
  el('previewMileageChoiceField').hidden = trip?.kind !== 'planned' || !trip.estimates.length;
  el('previewReplacement').hidden = Boolean(trip);
  el('previewEditButton').textContent = '确认并保存';
  el('previewEditButton').disabled = !record || isLocked();
  el('previewReplaceButton').disabled = !record || isLocked();
  const lastAction = deletedPages.at(-1);
  el('previewUndoReplaceButton').hidden = lastAction?.kind !== 'replace' || lastAction.replacementId !== record?.id;
  el('previewUndoReplaceButton').disabled = isLocked();
  const units = previewUnits();
  const index = units.findIndex(item => item.id === unit.id);
  el('previewSaveNext').disabled = isLocked() || !units.slice(index + 1).some(item => item.recordId !== record?.id);
  el('previewSaveHint').textContent = isLocked() ? '正在处理…' : '';
  if (trip) {
    el('previewMileageKm').value = trip.metres ? String(trip.metres / 1000) : '';
    el('previewMileageVehicle').value = trip.vehicle;
    el('previewMileageAccepted').checked = record.confirmed;
    el('previewMileageChoices').innerHTML = '<option value="">选择候选或手动填写</option>' + trip.estimates.map(metres => `<option value="${metres / 1000}">${metres / 1000} 公里</option>`).join('');
    el('previewPageHint').textContent = trip.kind === 'planned' ? '因公驾车 · 路线规划' : '因公驾车 · 已完成行程';
    updateMileagePreview();
  }
  previewDirty = false;
}

function updateMileagePreview() {
  const unit = state.units.find(item => item.id === previewState.unitId);
  const record = state.records.find(item => item.id === unit?.recordId);
  if (!isMileageRecord(record)) return;
  const planned = record.mileage.kind === 'planned';
  const accepted = el('previewMileageAccepted').checked;
  const cents = mileageCents(parseKilometres(el('previewMileageKm').value), el('previewMileageVehicle').value);
  el('previewEditButton').textContent = planned && !accepted ? '保存为待核对' : '确认并保存';
  el('previewDetails').innerHTML = `<div class="preview-amount"><span>里程补贴</span><strong>${cents === null ? '待计算' : `¥${money.format(cents / 100)}`}</strong><p>${planned && !accepted ? '预计金额 · 核对并保存后计入' : previewDirty ? '保存后更新合计' : record.included ? '已计入本批合计' : '保存后计入合计'}</p></div>`;
  el('previewStatusHint').textContent = planned ? '对照原图选择一条路线，或填写核对后的里程。' : '里程或车型有误时，可在这里更正。';
}

function saveMileagePreview(record) {
  if (isLocked()) return false;
  const km = el('previewMileageKm');
  const metres = parseKilometres(km.value);
  const vehicle = el('previewMileageVehicle').value;
  const reviewed = record.mileage.kind !== 'planned' || el('previewMileageAccepted').checked;
  if ((km.value.trim() || reviewed) && metres === null) {
    el('previewStatusHint').textContent = '请输入大于 0 的里程，最多三位小数。';
    km.setAttribute('aria-invalid','true');
    km.focus();
    return false;
  }
  if (reviewed && mileageCents(metres, vehicle) === null) {
    el('previewStatusHint').textContent = '请选择车型后再确认。';
    el('previewMileageVehicle').focus();
    return false;
  }
  Object.assign(record, mileageFields({...record.mileage, metres, vehicle}, reviewed));
  return true;
}

function resetPreviewForm() {
  const unit = state.units.find(item => item.id === previewState.unitId);
  const record = state.records.find(item => item.id === unit?.recordId);
  if (record) renderPreviewDetails(record, unit);
}

function closePreview() {
  if (previewDirty) return toast('有未保存的核对内容，请先保存或重置修改');
  el('previewDialog').close();
}

function savePreview(next) {
  const unit = state.units.find(item => item.id === previewState.unitId);
  const record = state.records.find(item => item.id === unit?.recordId);
  if (isMileageRecord(record)) {
    if (!saveMileagePreview(record)) return;
  } else {
    const result = commitRecordChanges(record, readReviewValues('preview'));
    if (!result.ok) return showReviewError('preview', result);
  }
  previewDirty = false;
  render();
  renderPreviewDetails(record, unit);
  if (state.activeView==='finance') void hydrateApiVerification();
  if (next) {
    const units = previewUnits();
    const index = units.findIndex(item => item.id === unit.id);
    const nextUnit = units.slice(index + 1).find(item => item.recordId !== record.id);
    if (nextUnit) return openPreview(nextUnit.id);
  }
  if (tourDemo && tourPlan(routeParams.get('lesson')).key==='quick') {
    closePreview();
    return;
  }
  toast(isMileageRecord(record) && !record.included ? '已保存，核对前不计入补贴' : '已保存人工核对结果，合计已更新');
  tour?.advance('save','previewClose');
}

async function refitOpenPreview() {
  if(state.activeView==='finance')renderFinanceOriginal();
  if (!el('previewDialog').open) return;
  resetPreviewTransform();
  await renderCurrentPreview();
}

function updatePreviewNavigation() {
  const units = previewUnits();
  const index = units.findIndex(unit => unit.id === previewState.unitId);
  const prev = el('previewPrevButton');
  const next = el('previewNextButton');
  prev.disabled = index <= 0;
  next.disabled = index < 0 || index >= units.length - 1;
  prev.title = index > 0 ? `上一张（第 ${index} 张）` : '已经是第一张';
  next.title = index >= 0 && index < units.length - 1 ? `下一张（第 ${index + 2} 张）` : '已经是最后一张';
  el('previewPageInput').value = String(index + 1);
  el('previewPageInput').max = String(units.length);
  el('previewPageInput').disabled = !units.length;
  el('previewPageTotal').textContent = `/ ${units.length} 页`;
  el('previewScopeBadge').hidden = !previewRecordScope;
}

async function renderRecordPreview(record) {
  const fileItem = state.files.find(item => item.id === record.fileId);
  const loading = el('editPreviewLoading');
  const canvas = el('editPreviewCanvas');
  const pageNo = Number(el('editPageSelect').value) || record.page || 1;
  el('editPreviewTitle').textContent = `${record.source} · 第 ${pageNo} 页`;
  if (!fileItem?.pdfDoc) {
    canvas.width = 1;
    canvas.height = 1;
    loading.textContent = '当前明细没有可预览页面';
    loading.hidden = false;
    return;
  }
  try {
    await renderPdfPageToCanvas(fileItem, pageNo, canvas, el('editPreviewStage'), loading, editPreviewState.rotation);
  } catch (error) {
    console.error(error);
    loading.textContent = '票面生成失败，请关闭后重试';
  }
}

async function renderPdfPageToCanvas(fileItem, pageNo, canvas, stage, loading, rotation = 0) {
  const previous = canvasTasks.get(canvas);
  const request = { task: null };
  canvasTasks.set(canvas, request);
  previous?.task?.cancel();
  if (previous?.task) await previous.task.promise.catch(() => {});
  const page = await fileItem.pdfDoc.getPage(pageNo);
  if (canvasTasks.get(canvas) !== request) return;
  const finalRotation = (page.rotate + rotation) % 360;
  const unitViewport = page.getViewport({ scale: 1, rotation: finalRotation });
  const availableWidth = Math.max(1, stage.clientWidth - 32);
  const availableHeight = Math.max(1, stage.clientHeight - 32);
  const fitScale = Math.min(availableWidth / unitViewport.width, availableHeight / unitViewport.height);
  const renderScale = Math.max(1.5, fitScale * Math.min(2.2, window.devicePixelRatio || 1));
  const renderViewport = page.getViewport({ scale: renderScale, rotation: finalRotation });
  // Keep the current page visible until the replacement has finished rendering.
  const buffer = document.createElement('canvas');
  buffer.width = Math.ceil(renderViewport.width);
  buffer.height = Math.ceil(renderViewport.height);
  request.task = page.render({ canvasContext: buffer.getContext('2d'), viewport: renderViewport });
  try { await request.task.promise; } catch (error) {
    if (error.name === 'RenderingCancelledException' || canvasTasks.get(canvas) !== request) return;
    throw error;
  }
  if (canvasTasks.get(canvas) !== request) return;
  canvas.width = buffer.width;
  canvas.height = buffer.height;
  canvas.getContext('2d').drawImage(buffer, 0, 0);
  canvas.style.width = `${Math.round(unitViewport.width * fitScale)}px`;
  canvas.style.height = `${Math.round(unitViewport.height * fitScale)}px`;
  loading.hidden = true;
}

function setPreviewZoom(value) {
  setTransformZoom(previewState, value, el('previewCanvas'), el('zoomResetButton'));
}

function resetPreviewTransform() {
  resetTransform(previewState, el('previewCanvas'), el('zoomResetButton'));
}

async function rotateCurrentPreview() {
  const unit = state.units.find(item => item.id === previewState.unitId);
  const record = state.records.find(item => item.id === unit?.recordId);
  const fileItem = state.files.find(item => item.id === unit?.fileId);
  if (!unit || !record || !fileItem?.pdfDoc) return;
  previewState.rotation = (previewState.rotation + 270) % 360;
  resetPreviewTransform();
  tour?.advance('rotate','save');
  await renderCurrentPreview();
}

async function rotateEditPreview() {
  const record = state.records.find(item => item.id === el('editId').value);
  const fileItem = state.files.find(item => item.id === record?.fileId);
  if (!record || !fileItem?.pdfDoc) return;
  editPreviewState.rotation = (editPreviewState.rotation + 270) % 360;
  resetTransform(editPreviewState, el('editPreviewCanvas'), el('editZoomReset'));
  el('editPreviewLoading').hidden = false;
  await renderPdfPageToCanvas(fileItem, Number(el('editPageSelect').value) || record.page || 1, el('editPreviewCanvas'), el('editPreviewStage'), el('editPreviewLoading'), editPreviewState.rotation);
}

function applyPreviewTransform() {
  applyTransform(previewState, el('previewCanvas'), el('zoomResetButton'));
}

// Accumulate light gestures, pace continuous wheel input, and ignore decaying touchpad momentum.
function setupPreviewWheelNavigation(viewer) {
  let lastWheelTime = -Infinity;
  let lastTurnTime = -Infinity;
  let accumulated = 0;
  let direction = 0;
  let lastTurnMagnitude = 0;
  viewer.addEventListener('wheel', event => {
    if (event.ctrlKey || event.metaKey || event.target.closest('button, input, form')) return;
    event.preventDefault();
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || event.deltaY === 0) return;
    const now = performance.now();
    const nextDirection = Math.sign(event.deltaY);
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewer.clientHeight : 1);
    if (now - lastWheelTime > 160 || nextDirection !== direction) {
      accumulated = 0;
      lastTurnTime = -Infinity;
      lastTurnMagnitude = 0;
    }
    lastWheelTime = now;
    direction = nextDirection;
    if (previewDirty || previewState.dragging) { accumulated = 0; return; }
    if (now - lastTurnTime < 220 || (event.deltaMode === 0 && Math.abs(delta) < lastTurnMagnitude * .65)) {
      accumulated = 0;
      return;
    }
    accumulated += delta;
    if (Math.abs(accumulated) < 40) return;
    accumulated = 0;
    lastTurnTime = now;
    lastTurnMagnitude = Math.abs(delta);
    stepPreview(nextDirection);
  }, { passive: false });
  el('previewPageForm').addEventListener('wheel', event => event.preventDefault(), { passive: false });
}

function setupPanZoom(stage, canvas, transform, label, { wheelZoom = true } = {}) {
  const pointers = new Map();
  let pinchDistance = 0;
  let pinchZoom = 1;
  const distance = () => { const [a, b] = [...pointers.values()]; return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0; };
  stage.addEventListener('wheel', event => {
    if (!wheelZoom && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    if (event.deltaY === 0) return;
    setTransformZoom(transform, transform.zoom + (event.deltaY < 0 ? .14 : -.14), canvas, label);
  }, { passive: false });
  stage.addEventListener('dblclick', () => resetTransform(transform, canvas, label));
  stage.addEventListener('pointerdown', event => {
    if (event.button > 0) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 2) { pinchDistance = distance(); pinchZoom = transform.zoom; }
    transform.dragging = true;
    transform.startX = event.clientX;
    transform.startY = event.clientY;
    transform.originX = transform.x;
    transform.originY = transform.y;
    stage.classList.add('dragging');
    stage.setPointerCapture(event.pointerId);
  });
  stage.addEventListener('pointermove', event => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size >= 2 && pinchDistance > 0) {
      setTransformZoom(transform, pinchZoom * distance() / pinchDistance, canvas, label);
      return;
    }
    if (!transform.dragging) return;
    transform.x = transform.originX + event.clientX - transform.startX;
    transform.y = transform.originY + event.clientY - transform.startY;
    applyTransform(transform, canvas, label);
  });
  ['pointerup', 'pointercancel'].forEach(name => stage.addEventListener(name, event => {
    pointers.delete(event.pointerId);
    transform.dragging = pointers.size > 0;
    if (!transform.dragging) stage.classList.remove('dragging');
    const remaining = [...pointers.values()][0];
    if (remaining) { transform.startX = remaining.x; transform.startY = remaining.y; transform.originX = transform.x; transform.originY = transform.y; }
    pinchDistance = 0;
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
  }));
}

function setTransformZoom(transform, value, canvas, label) {
  transform.zoom = Math.min(4, Math.max(.5, value));
  applyTransform(transform, canvas, label);
}

function resetTransform(transform, canvas, label) {
  Object.assign(transform, { zoom: 1, x: 0, y: 0 });
  applyTransform(transform, canvas, label);
}

function applyTransform(transform, canvas, label) {
  canvas.style.transform = `translate(${transform.x}px, ${transform.y}px) scale(${transform.zoom})`;
  label.textContent = transform.zoom === 1 ? '适应页面' : `${Math.round(transform.zoom * 100)}%`;
}

function readReviewValues(prefix) {
  return { date: el(`${prefix}Date`).value, seller: el(`${prefix}Seller`).value.trim(), number: el(`${prefix}Number`).value.trim(), category: el(`${prefix}Category`).value,
    buyer: el(`${prefix}Buyer`).value.trim(), buyerTaxId: normalizeBuyer(el(`${prefix}BuyerTaxId`).value),
    amount: el(`${prefix}Amount`).value, included: el(`${prefix}Included`).value === 'true' };
}

function commitRecordChanges(record, values) {
  if (isLocked()) return { error: '正在处理批次，请稍后保存' };
  if (!record) return { error: '未找到当前票据' };
  if (values.included && values.category === '附件') return { error: '附件不能计入报销，请先调整票据类别', field: 'Category' };
  if (values.included && !hasExportablePage(record)) return { error: '此文件没有可导出票面，请重试读取或移除', field: 'Included' };
  const amount = String(values.amount).trim();
  if ((values.included || amount !== '') && (!/^-?\d+(?:\.\d{1,2})?$/.test(amount) || !Number.isSafeInteger(Math.round(Number(amount) * 100)))) return { error: '请输入有效金额，最多保留两位小数', field: 'Amount' };
  if (values.included && !isValidDate(values.date)) return { error: '请补充有效的开票日期', field: 'Date' };
  if (values.included && (!values.seller || /待核对|未识别/.test(values.seller))) return { error: '请补充票面上的销售方名称', field: 'Seller' };
  const next = { ...record, ...values, amount: amount === '' ? null : Number(amount) };
  if (next.amount != null && !Number.isFinite(next.amount)) return { error: '金额格式不正确', field: 'Amount' };
  if (next.included && hasInvoiceConflict(next)) return { error: '本批已有相同票号，请核对或仅作附件，避免重复计算', field: 'Number' };
  if (record.linkedInvoiceId) { next.linkOverride = true; next.linkedInvoiceId = ''; }
  const changedAmount = record.amount !== next.amount;
  if (next.buyer !== record.buyer || next.buyerTaxId !== record.buyerTaxId) { next.buyerSource = '人工修改'; next.buyerReviewedKey = ''; }
  Object.assign(record, next, { status: next.included ? 'ready' : 'attachment', confirmed: true, categorySource: '人工核对', reviewReason: '', amountSource: changedAmount ? '人工修改' : record.amountSource || '票面自动提取' });
  reconcileFlightAmounts();
  rebuildInvoiceKeys();
  return { ok: true };
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function showReviewError(prefix, result) {
  el(`${prefix}StatusHint`).textContent = result.error;
  if (result.field) {
    const field = el(`${prefix}${result.field}`);
    field.setAttribute('aria-invalid', 'true');
    field.focus();
  }
  toast(result.error);
}

function saveEdit(event) {
  event.preventDefault();
  const record = state.records.find(item => item.id === el('editId').value);
  const result = commitRecordChanges(record, readReviewValues('edit'));
  if (!result.ok) return showReviewError('edit', result);
  el('editDialog').close();
  if(state.activeView==='finance')void hydrateApiVerification();
  render();
  toast('已保存人工核对结果，合计已更新');
}

async function copyTotalAmount() {
  if(tourDemo)return toast('示例金额仅用于演练');
  const price = totalAmount(countedRecords()).toFixed(2);
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(price);
    else {
      const field = document.createElement('textarea');
      field.value = price;
      Object.assign(field.style, { position: 'fixed', left: '-9999px', top: '0' });
      field.setAttribute('readonly', ''); document.body.append(field); field.select();
      const copied = document.execCommand('copy'); field.remove();
      if (!copied) throw new Error('Clipboard unavailable');
    }
    const button = el('copyTotalButton'); button.classList.add('copied');
    clearTimeout(copyTotalAmount.timer); copyTotalAmount.timer = setTimeout(() => button.classList.remove('copied'), 1400);
    toast('已复制 ' + price);
  } catch { toast('复制失败，请检查剪贴板权限'); }
}

function financeRecords() { return state.records.filter(record => !isMileageRecord(record)); }

function ensureFinanceFields() {
  for (const record of financeRecords()) {
    if (!record.finance) record.finance = extractFinance(state.units.filter(unit => unit.recordId === record.id).map(unit => unit.text || '').join('\n'), record.amount);
  }
}

function openFinance() {
  if (isLocked()) return;
  if (previewDirty) return toast('请先保存或重置票面修改');
  ensureFinanceFields();
  const records = financeRecords();
  financeRecordId = records.some(record => record.id === financeRecordId) ? financeRecordId : records[0]?.id || '';
  el('financeFilter').value = 'all';
  el('financeFilter').dataset.applied = 'all';
  setFinanceView(true);
  void hydrateApiVerification();
  renderFinance(); loadFinanceForm();
  el('financeTitle').focus({preventScroll:true});
  tour?.advance('finance',el('financeNextButton').disabled?'financeFilter':'financeNext');
}

function closeFinance() {
  if (financeDirty || isLocked()) { showFinanceMessage('请先保存或重置修改，等待当前操作结束后返回'); return; }
  setFinanceView(false);
  el('financeButton').focus({preventScroll:true});
  tour?.advance('financeFilter','export');
  tour?.advance('financeBack','export');
}

function setFinanceView(show, navigate=true) {
  state.activeView=show?'finance':'review';
  el('financePage').hidden=!show;el('reviewView').hidden=show;
  document.body?.classList.toggle('finance-active',show);
  document.title=show?'财务审查 · 票据台':'票据台';
  if(navigate && !tourDemo && (window.location.hash==='#finance')!==show)window.history.pushState(null,'',show?'#finance':window.location.pathname+window.location.search);
  if(!show){financePreviewState.renderKey='';financeRenderRevision++;canvasTasks.get(el('financeCanvas'))?.task?.cancel();canvasTasks.delete(el('financeCanvas'));}
}

function syncFinanceRoute() {
  const show=window.location.hash==='#finance';
  if(show===(state.activeView==='finance'))return;
  if(financeDirty || previewDirty || isLocked() || ['moveDialog','previewDialog','editDialog','financeVerificationDialog','financeToolsDialog','financeApiDialog'].some(id=>el(id).open)){
    window.history.pushState(null,'',state.activeView==='finance'?'#finance':window.location.pathname+window.location.search);
    toast('请先保存或重置修改，关闭核对窗口并等待处理结束');return;
  }
  if(show)openFinance();else closeFinance();
}

function financeVisibleRecords(keepCurrent=true) {
  const filter=el('financeFilter').value;
  return financeRecords().filter(record=>{
    if(keepCurrent&&financeApiBusy&&record.id===financeRecordId)return true;
    const attachment=isFinanceAttachment(record);
    const result=verificationResult(record)?.result;
    if(filter==='attachments')return attachment;
    if(filter==='excluded')return !attachment && !record.included;
    if(filter==='missingAmount')return !attachment && !Number.isFinite(record.amount);
    if(filter==='unverified')return !attachment&&!result;
    if(filter==='verified')return result==='consistent';
    if(filter==='verification-issue')return !attachment&&result&&result!=='consistent';
    if(attachment)return filter==='all';
    return filter==='all'||(filter==='pending'?financeNeedsReview(record,hasExportablePage(record)):record.finance?.type===filter);
  });
}

function setFinancePane(pane) {
  el('financePage').dataset.pane=pane==='fields'?'fields':'original';
  document.querySelectorAll('[data-finance-pane]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.financePane===el('financePage').dataset.pane)));
  if(pane!=='fields')renderFinanceOriginal();
}

function resetFinanceTransform(){resetTransform(financePreviewState,el('financeCanvas'),el('financeZoomReset'));}

function handleFinanceShortcut(event) {
  if(state.activeView!=='finance'||event.defaultPrevented||event.isComposing||event.altKey||event.shiftKey||document.querySelector('dialog[open]'))return;
  if(event.ctrlKey||event.metaKey){
    if(event.key!=='Enter'&&event.key.toLowerCase()!=='s')return;
    event.preventDefault();
    if(event.repeat||isLocked()||el('financeForm').hidden||el('financeSaveButton').hidden)return;
    saveFinance(event.key==='Enter');
    return;
  }
  if(event.target?.closest?.('input, select, textarea, [contenteditable]'))return;
  const inList=Boolean(event.target?.closest?.('#financeList'));
  const direction=event.key==='ArrowLeft'||(inList&&event.key==='ArrowUp')?-1:
    event.key==='ArrowRight'||(inList&&event.key==='ArrowDown')?1:0;
  if(direction){event.preventDefault();stepFinance(direction);}
}

function revealCurrentFinanceRecord() {
  const current=el('financeList').querySelector('[data-finance-record][aria-pressed="true"]');
  if(el('financeList').contains?.(document.activeElement))current?.focus({preventScroll:true});
  current?.scrollIntoView({block:'nearest',inline:'nearest'});
}

function stepFinance(direction) {
  if(financeDirty||!canInspectFinance()){el('financeMessage').textContent='请先保存或重置修改，等待处理结束';return;}
  const records=financeVisibleRecords(),index=records.findIndex(record=>record.id===financeRecordId),next=records[index+direction];
  if(index<0||!next)return;
  financeRecordId=next.id;renderFinance();loadFinanceForm();
  revealCurrentFinanceRecord();
  tour?.advance('financeNext','financeFilter');
}

function inspectFinanceResult(id) {
  if(!id||financeDirty||!canInspectFinance()||!state.records.some(record=>record.id===id))return;
  if(!financeVisibleRecords().some(record=>record.id===id)){
    el('financeFilter').value='all';
    el('financeFilter').dataset.applied='all';
  }
  financeRecordId=id;
  renderFinance();
  loadFinanceForm();
  revealCurrentFinanceRecord();
  setFinancePane('fields');
  el('financeVerificationSection').scrollIntoView?.({block:'nearest'});
}

async function renderFinanceOriginal() {
  if(state.activeView!=='finance'||el('financeOriginal').hidden)return;
  const units=state.units.filter(unit=>unit.recordId===financeRecordId);
  if(!units.some(unit=>unit.id===financePreviewState.unitId)){
    financePreviewState.unitId=units[0]?.id||'';financePreviewState.rotation=0;resetFinanceTransform();
  }
  const pageOptions=units.map((unit,i)=>`<option value="${escapeHtml(unit.id)}">${i+1} / ${units.length} 页</option>`).join('');
  if (el('financePageSelect').dataset.options!==pageOptions) {
    el('financePageSelect').innerHTML=pageOptions;
    el('financePageSelect').dataset.options=pageOptions;
  }
  el('financePageSelect').value=financePreviewState.unitId;
  el('financePageSelect').hidden=units.length<2;
  el('financePageSelect').disabled=units.length<2;
  const unit=units.find(unit=>unit.id===financePreviewState.unitId),file=state.files.find(file=>file.id===unit?.fileId);
  const canvas=el('financeCanvas'),loading=el('financeLoading'),stage=el('financeStage');
  const key=[unit?.id,financePreviewState.rotation,stage.clientWidth,stage.clientHeight,window.devicePixelRatio].join('|');
  // Form saves and each incoming receipt can refresh the same preview repeatedly.
  if(file?.pdfDoc && key===financePreviewState.renderKey)return;
  financePreviewState.renderKey=file?.pdfDoc?key:'';
  const revision=++financeRenderRevision;
  canvasTasks.get(canvas)?.task?.cancel();canvasTasks.delete(canvas);
  // Keep the same page visible when resizing. Never show a previous invoice next to new fields.
  canvas.hidden=!unit || canvas.dataset.unit!==unit.id;
  loading.hidden=Boolean(file?.pdfDoc);
  el('financeOriginalLabel').textContent=unit?`第 ${state.records.findIndex(record=>record.id===financeRecordId)+1} 条 · 来源第 ${unit.page} 页`:'';
  if(!file?.pdfDoc){loading.textContent='未找到原始票面，请重新导入文件';el('financeStage').setAttribute('aria-busy','false');return;}
  loading.textContent='正在绘制原票…';
  stage.setAttribute('aria-busy','true');
  const delay=setTimeout(()=>{if(revision===financeRenderRevision&&canvas.hidden)loading.hidden=false;},180);
  try{
    await new Promise(resolve=>requestAnimationFrame(resolve));
    if(revision!==financeRenderRevision)return;
    await renderPdfPageToCanvas(file,unit.page,canvas,stage,loading,financePreviewState.rotation);
    if(revision===financeRenderRevision){canvas.dataset.unit=unit.id;canvas.hidden=false;}
  }catch(error){if(revision===financeRenderRevision){financePreviewState.renderKey='';canvas.hidden=true;loading.hidden=false;loading.textContent='原票预览失败，请切换页面重试';}}
  finally{clearTimeout(delay);if(revision===financeRenderRevision)stage.setAttribute('aria-busy','false');}
}

function renderFinance() {
  const records = financeRecords();
  const totals = financialTotals(records, hasExportablePage);
  const excluded = records.filter(record => !isFinanceAttachment(record) && !record.included).length;
  el('financeExcludedOption').textContent = '未计入报销（' + excluded + '）';
  el('financeCandidate').textContent = '¥'+money.format(totals.candidate/100);
  el('financeConfirmed').textContent = '¥'+money.format(totals.confirmed/100);
  el('financePending').textContent = totals.pending;
  const visible = financeVisibleRecords();
  el('financeForm').hidden=!visible.length;
  el('financeOriginal').hidden=!visible.length;
  el('financeEmptyState').hidden=Boolean(visible.length);
  el('financePaneTabs').hidden=!visible.length;
  el('financePage').classList.toggle('finance-no-records',!visible.length);
  el('financeEmptyState').textContent=state.records.length?'此分类没有票据，请选择其他分类。':'添加文件或按 Ctrl+V 粘贴票据，开始财务审查。';
  el('closeFinanceButton').disabled=isLocked();
  el('financeAddButton').disabled=isLocked();el('financeFilter').disabled=!canInspectFinance();
  el('financeExportButton').disabled=isLocked()||!records.length;
  el('financeApiToolsButton').hidden=!sharedEnabled();
  el('financeApiToolsButton').disabled=isLocked();
  if(el('financeToolsDialog').open)renderFinanceBatchPlan();
  if(visible.length&&!visible.some(record=>record.id===financeRecordId)&&!financeDirty){financeRecordId=visible[0].id;loadFinanceForm();}
  const index=visible.findIndex(record=>record.id===financeRecordId);
  el('financePrevButton').disabled=index<=0||!canInspectFinance();
  el('financeNextButton').disabled=index<0||index>=visible.length-1||!canInspectFinance();
  el('financeSaveNext').disabled=isLocked()||index<0||index>=visible.length-1;
  el('financeListCount').textContent = `显示 ${visible.length} / ${records.length} 条`;
  const list = el('financeList');
  const focusedId = document.activeElement?.dataset?.financeRecord;
  list.innerHTML = visible.map(record => {
    const f=record.finance || {};
    const attachment=isFinanceAttachment(record);
    const current = verificationActivity?.running && verificationActivity.current === apiIdentity(record);
    return `<button type="button" class="finance-row ${record.id === financeRecordId ? 'active' : ''}" data-finance-record="${escapeHtml(record.id)}" aria-pressed="${record.id === financeRecordId}" ${canInspectFinance()?'':'disabled'}><span class="finance-row-heading"><strong>第 ${state.records.indexOf(record)+1} 条 · ${escapeHtml(attachment?'辅助凭证':invoiceTypeLabels[f.type] || '票种待核对')}</strong><b>${attachment?'不计金额':Number.isFinite(record.amount)?`¥${money.format(record.amount)}`:'金额待核对'}</b></span><span>${escapeHtml(attachment?record.source:record.seller || '销售方待核对')}</span><span>${attachment?'行程、清单等附件 · 保留原件供比对':`税率 ${f.rates?.length?f.rates.join('% / ')+'%':f.exempt?'免税':'待核对'} · 票面税额 ${Number.isFinite(f.tax)?'¥'+money.format(f.tax):'未识别'}`}</span><span class="finance-row-status">${!attachment&&!record.included?'<span class="finance-excluded">未计入</span>':''}<span class="verification-badge" data-result="${current?'working':attachment?'attachment':verificationResult(record)?.result||'unchecked'}">${current?'查验中':escapeHtml(verificationLabel(record).replace('人工记录：',''))}</span></span></button>`;
  }).join('');
  if(focusedId) (Array.from(list.querySelectorAll('[data-finance-record]')).find(button=>button.dataset.financeRecord===focusedId)||list).focus({preventScroll:true});
}

function loadFinanceForm({preservePreview=false}={}) {
  const record=state.records.find(record=>record.id===financeRecordId);
  if (!record) return;
  const f=record.finance || {}, review=record.financeReview?.key===financeKey(record)?record.financeReview:null;
  if(financeFormRecordId!==record.id){
    financeFormRecordId=record.id;financeNoteOpen=false;
    el('financeFormScroll').scrollTop=0;
    el('financeFormScroll').querySelectorAll('details[open]').forEach(details=>{details.open=false;});
  }
  if(review?.note)financeNoteOpen=true;
  el('financeSource').textContent=record.source;
  el('financeType').value=f.type || 'unknown';
  el('financeRates').value=f.rates?.join(', ') || '';
  el('financeNet').value=f.net ?? '';
  el('financeTax').value=f.tax ?? '';
  el('financeCode').value=f.code||'';el('financeCheckCode').value=f.checkCode||'';
  el('financeDecision').value=review?.decision || 'pending';
  el('financeDeduct').value=review?.amount ?? '';
  el('financeNote').value=review?.note || '';
  updateFinanceDecisionFields();
  el('financeDeductionChecked').checked=false;
  el('financeExempt').checked=Boolean(f.exempt);
  el('financeEvidence').textContent=financeAssessment(record,hasExportablePage(record)).label;
  const fields=items=>items.map(([label,value])=>`<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`).join('');
  el('financeRecognized').innerHTML=fields([['价税合计',Number.isFinite(record.amount)?'¥'+money.format(record.amount):'未识别'],['购买方',record.buyer||'未识别'],['开票日期',record.date||'未识别']]);
  el('financeExtraFields').innerHTML=fields([['购买方税号',record.buyerTaxId||'未识别'],['销售方',record.seller||'未识别'],['发票号码',record.number||'未识别']]);
  el('financeTaxSummary').innerHTML=`<span>税率 <b>${f.rates?.length?f.rates.join('% / ')+'%':f.exempt?'免税':'待核对'}</b></span><span>票面税额 <b>${Number.isFinite(f.tax)?'¥'+money.format(f.tax):'未识别'}</b></span>`;
  const result=verificationResult(record),api=apiVerification(record),attachment=isFinanceAttachment(record);
  const plan=sharedEnabled()&&!attachment&&!result?planVerification(financeRecords(),[record]):null;
  const hasOtherResult=Boolean(plan?.counts.handled);
  const statusLabel=({'01':'正常','02':'作废','03':'红冲'})[api?.receipt?.invoiceStatus];
  const returnedType=api?.typeLabel;
  const manual=record.verification?.key===verificationKey(record)?record.verification:null;
  const resolvedManually=Boolean(api && result===manual);
  const showSupplement=Boolean(api && (api.result!=='consistent'||manual));
  const outcome=statusLabel==='作废'||statusLabel==='红冲'?'发票已'+statusLabel:api?.result==='inconsistent'?'票面字段不一致':verificationLabel(record).replace('人工记录：','');
  el('financeVerificationBadge').textContent=hasOtherResult?'同票已有查验记录':outcome;
  el('financeVerificationBadge').dataset.result=result?.result||'unchecked';
  el('financeVerificationSection').dataset.result=result?.result||'unchecked';
  const checkedAt=new Date(result?.checkedAt||'');
  el('financeVerificationTime').textContent=result?(result.source==='lemon'?(api?.receipt.shared?'柠檬云 · 共享查验':'柠檬云 · 个人查验'):'官网 · 人工登记')+(Number.isFinite(+checkedAt)?' · '+checkedAt.toLocaleString('zh-CN',{hour12:false}):''):'';
  el('financeManualResult').textContent=api&&manual&&!resolvedManually?verificationLabel({...record,apiReceipt:null})+' · 仍需复核原回执':'';
  el('financeRecordVerification').textContent=manual?'修改人工登记':api?'补登记官网结果':'登记官方结果';
  el('financeRecordVerification').hidden=Boolean(api&&!showSupplement);
  el('financeAttachmentNotice').hidden=!attachment;
  el('financeOriginalTitle').textContent=attachment?'凭证原件':'发票原件';
  el('financeSaveFooter').classList.toggle('message-only',attachment);
  el('financeInvoiceControls').hidden=attachment;
  el('financePreviewButton').textContent=record.included?'核对报销信息':'未计入 · 核对报销';
  el('financePreviewButton').classList.toggle('is-excluded', !record.included);
  el('financeVerificationSection').hidden=attachment;
  el('financeApiVerify').hidden=!plan?.jobs.length;
  const checking = verificationActivity?.running && verificationActivity.current === apiIdentity(record);
  el('financeApiVerify').textContent=checking?'查验中…':'查验此票';
  if (checking) {
    el('financeVerificationBadge').textContent='正在查验';
    el('financeVerificationBadge').dataset.result='working';
  }
  el('financeApiHint').textContent=result?'':hasOtherResult?'请查看本批同票的原有记录。':!sharedEnabled()?'':financeCacheState==='loading'?'正在读取本机查验记录…':financeCacheState==='error'?'本机记录读取失败，请从批量查验入口重新读取。':plan?.invalid.get(record)||'';
  if (plan?.jobs.length && wasUnsentShared(record.apiReceipt) && record.apiReceipt.identity===apiIdentity(record) && financeCacheState==='ready')
    el('financeApiHint').textContent='上次请求未发出，已返还共享额度。确认后才会提交。';
  el('financeApiResult').hidden=!api;
  let explanation = '';
  if (resolvedManually) explanation='已登记官网结果，保留原查验回执。';
  else if (api?.result==='inconsistent') explanation='请对照原票，暂不确认抵扣。';
  else if (api?.result==='retrieved') explanation='回执字段不完整，请在官网核对。';
  else if (api?.result==='notfound') explanation='请复核票面字段，查无此票不代表假票。';
  else if (api && api.result!=='consistent') explanation=api.receipt.message || '请到税务官网核对，本票不会重复提交。';
  else if (api?.receipt.shared) explanation='票号、日期与价税合计一致，抬头请对照原票。';
  el('financeApiResultMessage').textContent=explanation;
  const differences=api?.differences||[];
  el('financeApiDifferences').hidden=!differences.length;
  el('financeApiDifferences').innerHTML=differences.map(({label,local,remote})=>`<li><strong>${escapeHtml(label)}</strong> <span>本机：${escapeHtml(local??'未识别')}</span> <span>返回：${escapeHtml(remote)}</span></li>`).join('');
  const remote=api?.receipt?.fields||{};
  el('financeApiReturned').innerHTML=api?fields([['柠檬云结果',verificationLabel({...record,verification:null})],['查验时间',api.checkedAt?new Date(api.checkedAt).toLocaleString('zh-CN',{hour12:false}):'未返回'],['发票状态',statusLabel||'服务未返回'],['返回票种',returnedType||'未返回'],['返回票号',remote.number||'未返回'],['开票日期',remote.date||'未返回'],['返回价税合计',remote.gross||'未返回'],...(api.receipt.shared?[]:[['返回购买方',remote.buyer||'未返回'],['返回购买方税号',remote.buyerTaxId||'未返回'],['返回销售方',remote.seller||'未返回'],['不含税额 / 税额',`${remote.net||'未返回'} / ${remote.tax||'未返回'}`]]),...(api.receipt.message?[['服务说明',api.receipt.message]]:[])]):'';
  el('financeVerificationFields').innerHTML=fields(verificationFields(record));
  const checks=auditInvoices(state.records,hasExportablePage).find(item=>item.id===record.id)?.issues||[];
  el('financeChecks').innerHTML=checks.length?checks.map(issue=>`<li>${escapeHtml(issue)}</li>`).join(''):'<li>本地字段与金额预审未发现异常；不代表官方真伪查验。</li>';
  el('financeForm').querySelectorAll('input,select,textarea,button').forEach(input=>{input.disabled=isLocked();});
  el('financeApiVerify').disabled=isLocked()||financeCacheState!=='ready';
  el('financeRecordVerification').disabled=isLocked()||Boolean(api&&!showSupplement);
  el('financeSaveButton').hidden=attachment;el('financeResetButton').hidden=attachment;
  el('financeSaveNext').hidden=attachment;
  el('financeSaveNext').disabled=isLocked()||el('financeNextButton').disabled;
  const original=financeOriginalFile(record,state.units,state.files);
  el('financeDownloadOriginal').disabled=isLocked()||!original;
  el('financeSingleExportButton').disabled=isLocked()||!hasExportablePage(record);
  el('financePreviewButton').disabled = isLocked();
  el('financeOriginalHint').textContent=original?'保留导入时的原始字节，是否可导入官网以官方支持格式为准。':'当前票据来自合集、裁页、图片或缺失原件；请使用查验字段或另找独立电子原票。';
  el('financeMessage').textContent='';
  financeDirty=false;
  if(state.activeView==='finance'&&!preservePreview)renderFinanceOriginal();
}

function updateFinanceDecisionFields(){
  const deduct=el('financeDecision').value==='deduct';
  el('financeDeductField').hidden=!deduct;el('financeDeductionAck').hidden=!deduct;
  const showNote=financeNoteOpen||el('financeDecision').value==='no'||deduct||Boolean(el('financeNote').value);
  el('financeNoteField').hidden=!showNote;el('financeAddNote').hidden=showNote;
}

function saveFinance(advance=false) {
  if (isLocked()) return;
  const record=state.records.find(record=>record.id===financeRecordId);
  if (!record) return;
  if(isFinanceAttachment(record))return;
  const parseMoney=id=>{const value=String(el(id).value).trim();return value===''?null:/^-?\d+(?:\.\d{1,2})?$/.test(value)&&Number.isSafeInteger(Math.round(Number(value)*100))?Number(value):NaN;};
  const net=parseMoney('financeNet'),tax=parseMoney('financeTax'),amount=parseMoney('financeDeduct');
  const rates=el('financeRates').value.trim().replace(/%/g,'').split(/[,，、/\s]+/).filter(Boolean).map(Number);
  const fail=message=>{el('financeMessage').textContent=message;};
  if ([net,tax].some(Number.isNaN) || rates.some(rate=>!Number.isFinite(rate)||rate<0||rate>100)) return fail('请填写有效税率及金额，金额最多两位小数');
  const decision=el('financeDecision').value;
  const next={...record,finance:{...record.finance,type:el('financeType').value,rates:[...new Set(rates)],net,tax,code:el('financeCode').value.trim(),checkCode:el('financeCheckCode').value.trim(),exempt:el('financeExempt').checked,source:'财务人工核对'}};
  if (next.included && hasInvoiceConflict(next)) return fail('本批已有相同发票，请核对发票代码和票号，避免重复计算');
  const key=financeKey(next);
  const review={key,decision,amount:decision==='deduct'?amount:0,note:el('financeNote').value.trim(),useConfirmed:el('financeDeductionChecked').checked,savedAt:new Date().toISOString()};
  next.financeReview=review;
  if (decision==='deduct') {
    if (['inconsistent','notfound'].includes(verificationResult(record)?.result)) return fail('官方查验异常，请先逐票复核查验结果，不能确认抵扣');
    if (!el('financeDeductionChecked').checked) return fail('请先确认纳税人资格、用途及抵扣条件');
    if (!record.buyer || !buyerIsReviewed(record)) return fail('请先在抬头检查中单独确认购买方');
    if (!record.buyerTaxId) return fail('请先核对购买方税号，再确认抵扣');
    if (!record.confirmed) return fail('请先查看票面，核对金额和票号后保存');
    if (next.finance.restricted&&!review.note) return fail('此票涉及用途限制，请填写符合抵扣条件的用途及核定依据');
    if (!Number.isFinite(amount)||financeAssessment(next,hasExportablePage(record)).kind!=='confirmed') return fail('此票不满足抵扣确认条件，请核对票种、价税合计、用途及税额；普通发票不自动抵扣');
  }
  if(decision==='no' && !review.note) return fail('请填写不抵扣原因，便于后续复核');
  const visible=financeVisibleRecords();
  const currentIndex=visible.findIndex(item=>item.id===record.id);
  const nextId=currentIndex>=0?visible[currentIndex+1]?.id:null;
  const changed=verificationKey(record)!==verificationKey(next);
  record.finance=next.finance; record.financeReview=review;
  if (changed) rebuildInvoiceKeys();
  if(changed)record.verification=null;
  const moved=nextId&&(advance||!financeVisibleRecords().some(item=>item.id===record.id));
  if(moved)financeRecordId=nextId;
  financeDirty=false;scheduleDraftSave(); renderFinance(); loadFinanceForm();
  if(moved)revealCurrentFinanceRecord();
  if(changed)void hydrateApiVerification();
  showFinanceMessage(moved?'已保存上一张，正在核对下一张':'财务审查已保存');
}

function openVerificationPlan(id=''){
  if (isLocked() || !sharedEnabled()) return;
  if (financeDirty || previewDirty) return toast('请先保存或重置当前修改');
  verificationSingleId = id;
  quotaStatus = '';
  renderFinanceBatchPlan();
  el('financeToolsDialog').showModal();
  void hydrateApiVerification().then(refreshQuota);
}

async function refreshQuota() {
  const generation = ++quotaGeneration;
  if (!el('financeToolsDialog').open || !sharedEnabled() || !usingShared()) return;
  quotaStatus = '正在读取今日共享额度…';
  renderFinanceBatchPlan();
  let text;
  try {
    const {site,ip} = await sharedQuota();
    text = '今日剩余 · 当前 IP ' + ip + '/50 张 · 全站 ' + site + '/300 张';
    if (!site || !ip) text += '。新票请明天再查，已查过的可读取结果。';
  } catch { text = '暂时无法读取额度 · 每个 IP 每天 50 张，全站 300 张'; }
  if (generation !== quotaGeneration || !el('financeToolsDialog').open) return;
  quotaStatus = text;
  renderFinanceBatchPlan();
}

function renderFinanceBatchPlan(){
  const records = financeRecords(), single = Boolean(verificationSingleId);
  const selected = single ? records.filter(r=>r.id === verificationSingleId) : records;
  const {jobs,counts,invalid} = planVerification(records,selected);
  el('financeToolsTitle').textContent = single ? '确认查验此票' : '批量查验';
  el('financeScope').textContent = single ? selected[0]?.seller || selected[0]?.source || '' : '按整批顺序查验，包含当前筛选外的发票。';
  el('financeBatchInfo').hidden = single;
  el('financeSingleInfo').hidden = !single;
  el('financeSingleInfo').innerHTML = single && selected.length ? verificationFields(selected[0]).filter(([,value])=>!String(value).includes('未识别')).map(([k,v])=>'<div><dt>'+k+'</dt><dd>'+escapeHtml(v)+'</dd></div>').join('') : '';
  el('financeBatchReady').textContent=jobs.length;
  el('financeBatchSkips').innerHTML=Object.entries(financeSkipLabels).map(([key,label])=>'<div><dt>'+label+'</dt><dd>'+counts[key]+'</dd></div>').join('');
  el('financeBatchLast').textContent=financeBatchLast;
  el('financeBatchLast').hidden=single||!financeBatchLast;
  const shared=usingShared();
  el('financeChannelLabel').hidden=!financeApiConfigured;
  el('financeChannel').value=shared?'shared':'personal';
  el('financeQuota').hidden=!shared;
  el('financeQuota').textContent=quotaStatus;
  el('financeDisclosure').textContent=shared
    ? '确认后经 Cloudflare 向柠檬云提交票号、代码、日期、金额及校验码后六位。原件不上传，同票只查一次。'
    : '用个人额度直接向柠檬云提交票号、代码、日期、金额及校验码后六位。原件不上传。';
  el('financeApiConfigState').textContent=financeCacheState==='loading'?'正在读取本机查验记录…':financeCacheState==='error'?'读取本机记录失败。请关闭后重开批量查验。':!jobs.length?(single&&invalid.size?invalid.values().next().value:'没有可提交的新发票。'):'';
  el('financeApiBatch').disabled=isLocked()||financeCacheState!=='ready'||!sharedEnabled()||!jobs.length;
  el('financeApiBatch').textContent=jobs.length?'确认查验 '+jobs.length+' 张':'暂无可查发票';
  el('financeApiSettings').hidden=!window.invoiceDesktop?.configureVerification;
  el('financeApiSettings').disabled=isLocked()||financeCacheState==='loading';
}

function refreshFinanceVerificationUi(preservePreview=false){
  if(state.activeView!=='finance')return;
  const id=financeRecordId,message=el('financeMessage').textContent;
  renderFinance();
  if(!financeDirty&&financeRecordId===id){loadFinanceForm({preservePreview});el('financeMessage').textContent=message;}
}

async function hydrateApiVerification(){
  const desktop=window.invoiceDesktop;
  if(!sharedEnabled())return;
  const generation=++financeApiGeneration;
  financeCacheState='loading';refreshFinanceVerificationUi();
  try{
    const configured=desktop?.verificationConfigured ? await desktop.verificationConfigured() : false;
    const invoices=new Map();
    for(const r of state.records){
      const id=apiIdentity(r);
      if(id&&!isFinanceAttachment(r))invoices.set(id,{number:String(r.number),code:r.finance?.code||'',date:'',gross:'',net:'',checkCode:''});
    }
    const requests=[...invoices.values()], receipts=[];
    for(let offset=0;desktop?.cachedVerifications && offset<requests.length;offset+=2000){
      if(generation!==financeApiGeneration)return;
      receipts.push(...await desktop.cachedVerifications(requests.slice(offset,offset+2000)));
    }
    if(generation!==financeApiGeneration)return;
    financeApiConfigured=configured;
    const byIdentity=new Map(receipts.map(receipt=>[receipt.identity,receipt]));
    if (typeof localStorage !== 'undefined') {
      const pending=planVerification(financeRecords()).jobs.filter(job=>!byIdentity.has(job.identity));
      for (let n=0;n<pending.length;n+=32) {
        await Promise.all(pending.slice(n,n+32).map(async ({identity, request})=>{
          const receipt=await cachedShared(identity,request);
          if(receipt)byIdentity.set(identity,receipt);
        }));
        if(generation!==financeApiGeneration)return;
      }
    }
    let changed=false;
    for(const r of state.records){const receipt=byIdentity.get(apiIdentity(r));if(receipt&&!isFinanceAttachment(r)&&JSON.stringify(r.apiReceipt)!==JSON.stringify(receipt)){r.apiReceipt=receipt;changed=true;}}
    financeCacheState='ready';
    if(changed)scheduleDraftSave();
  }catch{
    if(generation!==financeApiGeneration)return;
    financeCacheState='error';
  }
  refreshFinanceVerificationUi();
}

function openApiConfiguration(){
  if(isLocked())return;
  el('financeApiKey').value='';el('financeApiConfigMessage').textContent='';el('financeApiDialog').showModal();
}

async function saveApiConfiguration(event){
  event.preventDefault();if(isLocked()||!window.invoiceDesktop?.configureVerification)return;
  const input=el('financeApiKey'),button=el('financeApiConfigSave');if(button.disabled)return;button.disabled=true;
  try{await window.invoiceDesktop.configureVerification(input.value.trim());input.value='';verificationChannel='personal';el('financeApiDialog').close();await hydrateApiVerification();}
  catch(error){el('financeApiConfigMessage').textContent=typeof error==='string'?error:'配置失败，请检查密钥或本机存储';}
  finally{button.disabled=false;}
}

let verificationNoticeTimer;
function dismissVerificationNotice(){
  if(verificationActivity?.running)return;
  clearTimeout(verificationNoticeTimer);
  verificationActivity=null;
  renderVerificationActivity();
}

async function runApiVerification(batch=false){
  if(isLocked()||financeDirty||previewDirty)return toast('请先保存或重置修改，等待当前处理结束');
  const desktop=window.invoiceDesktop, shared=usingShared();
  if(!sharedEnabled() || financeCacheState!=='ready' || (shared && !el('financeToolsDialog').open))return;
  if (!batch && verificationSingleId && verificationSingleId !== financeRecordId) return toast('当前票据已变化，请重新选择');
  const records=financeRecords();
  const selected=batch?records:records.filter(r=>r.id===financeRecordId);
  const {jobs,counts,invalid,skipped}=planVerification(records,selected);
  if(!jobs.length){if(batch)renderFinanceBatchPlan();else if(invalid.size)toast(invalid.values().next().value);return;}
  financeApiBusy=true;
  clearTimeout(verificationNoticeTimer);
  el('financeToolsDialog').close();
  el('financeProgress').hidden=true;
  el('financeImportActivity').hidden=true;
  const outcomes={consistent:0,issue:0,unknown:0,failed:0};
  verificationActivity={running:true,total:jobs.length,done:0,skipped,outcomes,current:'',stage:'',latest:'',latestId:'',stopped:false};
  render();
  let completed=0,stopped=false,lastError='',stopReason='';
  try{
    for(const {request,identity} of jobs){
      const target=state.records.find(r=>!isFinanceAttachment(r)&&apiIdentity(r)===identity);
      verificationActivity.current=identity;
      verificationActivity.stage='第 '+(completed+1)+' 张 · '+(target?.seller||target?.source||'正在提交');
      renderVerificationActivity();
      if(state.activeView==='finance')refreshFinanceVerificationUi(true);
      const receipt=shared?await checkShared(identity,request):await desktop.verifyInvoice(request);
      if(receipt?.identity!==identity)throw Error('返回票号身份不符');
      let outcome=['service_error','uncertain'].includes(receipt.status)?'failed':'unknown', hasIssue=false;
      for(const r of state.records)if(!isFinanceAttachment(r)&&apiIdentity(r)===identity){
        r.apiReceipt=receipt;
        const result=apiVerification(r)?.result;
        if(['inconsistent','notfound'].includes(result)){
          hasIssue=true;
          if(r.financeReview?.decision==='deduct')r.financeReview={...r.financeReview,decision:'pending',amount:0,useConfirmed:false};
        }else if(result==='consistent')outcome='consistent';
      }
      outcomes[hasIssue?'issue':outcome]++;
      completed++;
      verificationActivity.done=completed;
      verificationActivity.current='';
      verificationActivity.latestId=target?.id||'';
      verificationActivity.latest=target ? (target.seller||target.source||'发票')+' · '+verificationLabel(target).replace('人工记录：','') : '';
      verificationActivity.stage='正在整理查验结果';
      renderVerificationActivity();
      refreshFinanceVerificationUi(true);
      if(receipt.stopBatch){stopped=true;stopReason=receipt.message;break;}
    }
  }catch(error){stopped=true;lastError=typeof error==='string'?error:'查验中断，请检查配置或本机记录。';}
  finally{
    scheduleDraftSave();
    await hydrateApiVerification();
    financeApiBusy=false;
    Object.assign(verificationActivity,{running:false,stopped,current:'',stage:''});
    renderVerificationActivity();
    verificationNoticeTimer=setTimeout(dismissVerificationNotice,batchNoticeDuration);
    const summary='已返回 '+completed+' 张：一致 '+outcomes.consistent+'，需复核 '+outcomes.issue+'，待比对 '+outcomes.unknown+'，未完成 '+outcomes.failed+'。';
    const skipText=skipped?'跳过 '+skipped+' 条（'+Object.entries(financeSkipLabels).filter(([key])=>counts[key]).map(([key,label])=>label+' '+counts[key]).join('、')+'）。':'';
    const stopText=stopped && completed<jobs.length?'查验已停止，'+(jobs.length-completed)+' 张未取得结果。':'';
    if(batch)financeBatchLast=summary+skipText+stopText+(lastError||stopReason||'');
    verificationActivity.reason = lastError || stopReason;
    renderVerificationActivity();
    render();
    if(!batch && completed && verificationActivity.latestId)inspectFinanceResult(verificationActivity.latestId);
    toast(batch?financeBatchLast:lastError||verificationActivity.latest||summary+stopText);
    if(!batch&&lastError)showFinanceMessage(lastError);
  }
}

function verificationFields(r){
  const f=r.finance||{},amount=value=>Number.isFinite(value)?value.toFixed(2):'未识别';
  return [['发票号码',r.number||'未识别'],['发票代码',f.code||'数电票可无代码 / 未识别'],['开票日期',r.date||'未识别'],['价税合计',amount(r.amount)],['不含税金额',amount(f.net)],['校验码后六位',f.checkCode?.length>=6?f.checkCode.slice(-6):'未识别']];
}

async function openOfficialVerification(event){
  if(tourDemo){event.preventDefault();return toast('虚拟发票仅用于演练');}
  if(!window.invoiceDesktop)return;
  event.preventDefault();
  try{await window.invoiceDesktop.openOfficialVerification();}
  catch{el('financeMessage').textContent='浏览器打开失败，请访问 https://inv-veri.chinatax.gov.cn/';}
}

function openVerificationResult(){
  if(financeDirty||isLocked()){el('financeMessage').textContent='请先保存或重置财务修改，等待处理结束';return;}
  const r=state.records.find(record=>record.id===financeRecordId);if(!r)return;
  const api=apiVerification(r),manual=r.verification?.key===verificationKey(r)?r.verification:null;
  if(isFinanceAttachment(r)||(api?.result==='consistent'&&!manual))return;
  financeVerificationTarget={id:r.id,key:verificationKey(r)};
  el('financeResultIdentity').textContent=[r.number||'票号未识别',r.date||'日期未识别'].join(' · ');
  el('financeVerified').value=manual?.result||'unchecked';
  el('financeResultTitle').textContent=api?'补登记官方查验结果':'登记官方查验结果';
  el('financeResultReceipt').hidden=!api;
  el('financeResultMessage').textContent='';updateVerificationAck();
  el('financeVerificationDialog').showModal();
}

function updateVerificationAck(){el('financeOfficialAck').hidden=el('financeVerified').value==='unchecked';el('financeOfficialChecked').checked=false;}

function saveVerificationResult(){
  const target=financeVerificationTarget, r=state.records.find(record=>record.id===target?.id);
  const fail=message=>{el('financeResultMessage').textContent=message;};
  if(isLocked()||financeDirty||!r||r.id!==financeRecordId||verificationKey(r)!==target.key)return fail('当前票据已变化，请关闭后重新登记');
  const result=el('financeVerified').value;
  if(!['unchecked','consistent','inconsistent','notfound'].includes(result))return fail('请选择有效查验结果');
  if(result!=='unchecked'){
    if(!r.number||!isValidDate(r.date)||!hasExportablePage(r))return fail('请先核对发票号码、开票日期及原票');
    if(!el('financeOfficialChecked').checked)return fail('请先确认已在官方平台查询并对照原票');
  }
  r.verification=result==='unchecked'?null:{key:target.key,result,checkedAt:new Date().toISOString()};
  if(['inconsistent','notfound'].includes(result)&&r.financeReview?.decision==='deduct')r.financeReview={...r.financeReview,decision:'pending',amount:0,useConfirmed:false};
  el('financeVerificationDialog').close();financeVerificationTarget=null;
  scheduleDraftSave();renderFinance();loadFinanceForm();
  el('financeMessage').textContent=result==='unchecked'?'已清除人工登记':'已保存人工登记的官方结果';
  if(!financeVisibleRecords().length)toast(el('financeMessage').textContent);
}

async function copyVerificationFields() {
  if(tourDemo)return toast('虚拟查验信息仅用于演练');
  const r=state.records.find(record=>record.id===financeRecordId); if(!r)return;
  if(financeDirty||isLocked()){el('financeMessage').textContent='请先保存或重置修改，等待处理结束';return;}
  const text=verificationFields(r).map(([label,value])=>label+'：'+value).join('\n');
  try { await navigator.clipboard.writeText(text); el('financeMessage').textContent='已复制查验字段，请按官网要求填写'; }
  catch {el('financeMessage').textContent='复制失败，展开查验字段后可手动选中复制';}
}

function showFinanceMessage(message){
  if(!message)return;
  if(el('financeForm').hidden)toast(message);
  else el('financeMessage').textContent=message;
}

async function downloadFinanceOriginal(){
  if(isLocked()||financeDirty){el('financeMessage').textContent='请先保存或重置修改，等待处理结束';return;}
  const record=state.records.find(r=>r.id===financeRecordId),file=financeOriginalFile(record,state.units,state.files);
  if(!file){el('financeMessage').textContent='没有独立电子原票，请使用查验字段';return;}
  state.exporting=true;state.exportKind='finance-original';render();
  let message='';
  const kind=state.files.find(item=>item.id===record.fileId)?.kind;
  const name=file.name.toLowerCase().endsWith('.'+kind)?file.name:file.name+'.'+kind;
  try{const saved=await downloadBlob(file,name);if(saved!==false)message='已下载未改动原文件';}
  catch{message='原文件下载失败，请重试';}
  finally{state.exporting=false;state.exportKind='';render();showFinanceMessage(message);}
}

async function exportFinanceOriginal() {
  if(isLocked()||financeDirty){el('financeMessage').textContent='请先保存或重置修改，等待处理结束';return;}
  const record=state.records.find(record=>record.id===financeRecordId);
  const units=state.units.filter(unit=>unit.recordId===financeRecordId).map(unit=>({...unit}));
  if(!record||!units.length||!window.PDFLib){el('financeMessage').textContent='当前没有可导出的票面，请重新导入原票';return;}
  const sources=new Map(units.map(unit=>[unit.fileId,state.files.find(file=>file.id===unit.fileId)?.pdfBytes?.slice()]));
  if([...sources.values()].some(bytes=>!bytes)){el('financeMessage').textContent='原始票面未恢复，无法导出';return;}
  const filename=`${record.number||'待核对票据'}-票面副本.pdf`;
  state.exporting=true;state.exportKind='finance-original';render();
  try{
    const pdf=await window.PDFLib.PDFDocument.create(),docs=new Map();
    for(const unit of units){
      if(!docs.has(unit.fileId))docs.set(unit.fileId,await window.PDFLib.PDFDocument.load(sources.get(unit.fileId)));
      const [page]=await pdf.copyPages(docs.get(unit.fileId),[unit.page-1]);pdf.addPage(page);
    }
    const saved=await downloadBlob(new Blob([await pdf.save()],{type:'application/pdf'}),filename);
    if(saved!==false)el('financeMessage').textContent=`已导出当前票面 ${units.length} 页副本，仅供核对`;
  }catch{el('financeMessage').textContent='当前发票导出失败，请重试';}
  finally{state.exporting=false;state.exportKind='';const message=el('financeMessage').textContent;render();showFinanceMessage(message);}
}

async function exportFinanceWorkbook() {
  if(isLocked()||financeDirty) {el('financeMessage').textContent='请先保存或重置修改';return;}
  const header=['批次序号','开票日期','报销金额（元）','合并 PDF 页码','票种','票号','购买方','购买方税号','销售方','价税合计','不含税金额','税率/征收率','票面税额','专票候选税额','财务确认抵扣额','审查状态','查验结果','备注','来源文件','查验来源','查验时间','查验说明','返回发票状态'];
  const entries=buildExportIndex().entries.filter(({record}) => !isMileageRecord(record));
  const financeEntries=entries.map(({record:r,index,attachment,amount,pdfPages})=>{
    const f=r.finance||{},a=financeAssessment(r,hasExportablePage(r)),v=verificationResult(r),api=apiVerification(r);
    const manual=!attachment && r.verification?.key===verificationKey(r)?r.verification:null;
    const evidence=[
      api&&manual?`柠檬云：${verificationLabel({...r,verification:null})} ${api.checkedAt}`:'',
      api?.receipt.message,
      api?.differences.map(d=>`${d.label}：本机 ${d.local}，返回 ${d.remote}`).join('；'),
      api&&manual?`${verificationLabel({...r,apiReceipt:null})} ${manual.checkedAt||''}`:''
    ].filter(Boolean).join(' · ');
    return {attachment,row:[index+1,formatExportDate(r.date),amount,pdfPages,attachment?'辅助凭证':invoiceTypeLabels[f.type]||'待核对',r.number,r.buyer,r.buyerTaxId,r.seller,attachment?'':r.amount??'',attachment?'':f.net??'',attachment?'':f.rates?.length?f.rates.join('% / ')+'%':f.exempt?'免税':'',attachment?'':f.tax??'',a.candidate??'',attachment?'':a.confirmed,a.label,verificationLabel(r),r.financeReview?.key===financeKey(r)?r.financeReview.note:'',r.source,api&&manual?'柠檬云 API + 人工登记':api?'柠檬云 API':manual?'人工登记':'',v?.checkedAt||'',evidence,({'01':'正常','02':'作废','03':'红冲'})[api?.receipt.invoiceStatus]||'']};
  });
  const totals=financialTotals(financeRecords(),hasExportablePage);
  const totalRow=header.map(()=> '');
  totalRow[1]='报销合计';totalRow[2]=detailTotal(entries);
  totalRow[13]=(totals.candidate/100).toFixed(2);totalRow[14]=(totals.confirmed/100).toFixed(2);
  state.exporting=true;state.exportKind='finance';render();el('financeExportButton').disabled=true;
  try {
    const workbook = buildInvoiceWorkbook({header,entries:financeEntries,total:totalRow,title:'财务审查明细表',dateColumn:1,amountColumn:2,moneyColumns:[2,9,10,12,13,14],widths:[11,21,19,19,22,25,30,25,32,18,16,18,15,18,19,22,24,25,32,18,26,34,18]});
    if (await downloadBlob(workbook, projectPrefix+'财务审查-' + dateStamp() + '.xlsx') !== false) el('financeMessage').textContent='整批财务审查明细已导出';
  }
  catch {el('financeMessage').textContent='导出失败，请重试';}
  finally {state.exporting=false;state.exportKind='';const message=el('financeMessage').textContent;render();showFinanceMessage(message);}
}

async function retryRecordRecognition() {
  if (isLocked()||financeDirty||previewDirty) {el('financeMessage').textContent='请先保存或重置修改';return;}
  const record=state.records.find(record=>record.id===financeRecordId);
  const units=state.units.filter(unit=>unit.recordId===record?.id);
  if(!record||!units.length)return;
  const previousIdentity=apiIdentity(record);
  state.busy=true;render();loadFinanceForm();
  try {
    const texts=[];
    for(const unit of units){const file=state.files.find(file=>file.id===unit.fileId);if(!file?.pdfDoc)throw new Error('原始票面未恢复');texts.push(await ocrPage(await file.pdfDoc.getPage(unit.page),50,record.source));}
    const parsed=mergeMultiPageRecords(parsePages(texts.map(()=>''),record.source,record.fileId,[],[],texts));
    const next=parsed[0];
    if(parsed.length!==1||!next||!hasRecognizableSignal(texts.join('\n')))throw new Error('未能可靠识别，原记录已保留');
    if(record.number&&next.number&&record.number!==next.number)throw new Error('重识别票号与当前票号不一致，请人工核对');
    if(!record.confirmed){
      for(const field of ['date','number','buyer','buyerTaxId'])if(!record[field]&&next[field])record[field]=next[field];
      if(!record.seller||/待核对|未识别/.test(record.seller))record.seller=next.seller;
      if(!Number.isFinite(record.amount)&&Number.isFinite(next.amount)){record.amount=next.amount;record.included=next.included;record.amountSource='OCR 补充识别';}
    }
    if(record.finance?.source!=='财务人工核对') {
      const finance={...record.finance};
      for(const field of ['net','tax'])if(finance[field]==null&&next.finance?.[field]!=null)finance[field]=next.finance[field];
      if (!finance.code && next.finance?.code && record.number === next.number) finance.code = next.finance.code;
      if(!finance.type||['unknown','other'].includes(finance.type))finance.type=next.finance?.type || 'unknown';
      if(!finance.rates?.length)finance.rates=next.finance?.rates || [];
      for(const flag of ['transport','restricted','exempt'])finance[flag]=Boolean(finance[flag]||next.finance?.[flag]);
      record.finance=finance;
    }
    if(!record.confirmed){record.status='review';record.reviewReason=next.reviewReason || '已补充 OCR，请对照原票核对';}
    units.forEach((unit,i)=>{unit.text += '\n'+texts[i];});
    if(hasInvoiceConflict(record)){record.included=false;record.status='review';record.reviewReason='与本批其他票据重号，未计入金额';}
    rebuildInvoiceKeys();scheduleDraftSave();
  }catch(error){el('financeMessage').textContent=`重新识别未完成：${error.message}`;}
  finally{const message=el('financeMessage').textContent;await releaseOcrWorker();state.busy=false;if(apiIdentity(record)!==previousIdentity)void hydrateApiVerification();render();showFinanceMessage(message||'补充识别完成，请查看票面核对');}
}

function recoverBuyerFields(records, units) {
  for (const record of records) {
    // Preserve manual corrections (including intentionally empty values).
    if (record.buyerSource === '人工修改') continue;
    for (const unit of units.filter(unit => unit.recordId === record.id)) {
      const fields = extractBuyer(unit.text || '');
      if (!record.buyer && fields.name) { record.buyer = fields.name; record.buyerSource = '票面自动提取'; }
      if (!record.buyerTaxId && fields.taxId && normalizeBuyer(record.buyer) === normalizeBuyer(fields.name)) record.buyerTaxId = fields.taxId;
    }
  }
}

function buyerReviewKey(record) {
  return record.buyer ? `${normalizeBuyer(record.buyer)}|${normalizeBuyer(record.buyerTaxId)}` : '';
}

function buyerIsReviewed(record) {
  return Boolean(buyerReviewKey(record) && record.buyerReviewedKey === buyerReviewKey(record));
}

function buyerReviewLabel(record) {
  if (isFinanceAttachment(record) || !record.included) return '不计金额 · 抬头供参考';
  if (!record.buyer) return '购买方未识别 · 需单独核对';
  return buyerIsReviewed(record) ? '购买方已单独核对' : '购买方已识别 · 待单独核对';
}

function buyerCheckResult(record, expectedName = '', expectedTaxId = '') {
  const name = normalizeBuyer(record.buyer), taxId = normalizeBuyer(record.buyerTaxId);
  if (isFinanceAttachment(record)) return { kind: 'attachment', label: '附件 · 不计金额' };
  if (!record.included) return { kind: 'attachment', label: '未计入金额 · 请核对原票' };
  if (!name) return { kind: 'missing', label: '未识别 · 需单独核对' };
  if ((expectedName && name !== normalizeBuyer(expectedName)) || (expectedTaxId && taxId && taxId !== normalizeBuyer(expectedTaxId))) return { kind: 'mismatch', label: '与预期抬头不一致' };
  if (expectedTaxId && !taxId) return { kind: 'missing', label: '购买方税号未识别' };
  const reviewed = buyerIsReviewed(record);
  if (name === '个人' || name === '消费者') return { kind: 'personal', reviewed, label: reviewed ? '个人抬头 · 已单独核对' : '个人抬头 · 需单独核对' };
  return { kind: 'matched', reviewed, label: reviewed ? '购买方已单独核对' : expectedName || expectedTaxId ? '与预期一致 · 待单独核对' : '已识别 · 待单独核对' };
}

function groupBuyerChecks(records, expectedName = '', expectedTaxId = '') {
  const groups = new Map();
  records.forEach((record, index) => {
    const result = buyerCheckResult(record, expectedName, expectedTaxId);
    const section = result.kind === 'attachment' ? 'reference' : ['missing', 'personal', 'mismatch'].includes(result.kind) && !result.reviewed ? 'issues' : 'recognized';
    const key = JSON.stringify([section, normalizeBuyer(record.buyer), normalizeBuyer(record.buyerTaxId)]);
    if (!groups.has(key)) groups.set(key, { section, buyer: record.buyer || '购买方未识别', taxId: record.buyerTaxId || '', entries: [] });
    groups.get(key).entries.push({ record, result, position: index + 1 });
  });
  return [...groups.values()].map(group => ({ ...group, total: totalAmount(countedRecords(group.entries.map(entry => entry.record))) }));
}

function confirmBuyerRecord(id) {
  if (isLocked() || previewDirty || !buyerCheckState) return;
  const record = buyerCheckState.records.find(record => record.id === id);
  if (!record) return;
  const result = buyerCheckResult(record, el('expectedBuyer').value.trim(), el('expectedBuyerTaxId').value.trim());
  if (!['matched', 'personal'].includes(result.kind)) return;
  record.buyerReviewedKey = buyerReviewKey(record);
  if (buyerCheckState.workbookSnapshot) buyerCheckState.workbookSnapshot = buildDetailSnapshot();
  if (el('detailsDialog').open) refreshDetails();
  if (el('previewDialog').open) el('previewBuyerStatus').textContent = buyerReviewLabel(record);
  renderBuyerCheck();
  // Replacing a focused button must leave keyboard users at that invoice.
  el('buyerCheckList').querySelector(`[data-review-buyer="${record.id}"]`)?.focus({ preventScroll: true });
  scheduleDraftSave();
}

function openBuyerCheck(kind, selectedOnly = false, recordId = '', formats = null) {
  if (isLocked() || !state.records.length) return;
  if (previewDirty) return toast('请先保存或重置核对修改，再检查抬头');
  recoverBuyerFields(state.records, state.units);
  const records = recordId ? state.records.filter(record => record.id === recordId) : selectedOnly ? state.records.filter(record => selectedRecords.has(record.id)) : state.records;
  if (!records.length) return;
  buyerCheckState = { kind, selectedOnly, records:records.filter(record => !isMileageRecord(record)), formats, workbookSnapshot: kind === 'xlsx' || formats?.excel ? buildDetailSnapshot() : null };
  el('buyerCheckTitle').textContent = kind === 'check' ? '发票抬头检查' : '导出前 · 检查发票抬头';
  const exportButton = el('confirmBuyerExportButton');
  exportButton.hidden = kind === 'check';
  exportButton.textContent = tourDemo ? '完成演练' : kind === 'batch' ? '确认并导出' : kind === 'xlsx' ? '确认并导出 Excel' : selectedOnly ? '确认并导出选中 PDF' : '确认并导出整批 PDF';
  renderBuyerCheck();
  el('buyerCheckDialog').showModal();
  el('buyerCheckList').scrollTop = 0;
}

function renderBuyerCheck() {
  if (!buyerCheckState) return;
  const expectedName = el('expectedBuyer').value.trim(), expectedTaxId = el('expectedBuyerTaxId').value.trim();
  const groups = groupBuyerChecks(buyerCheckState.records, expectedName, expectedTaxId);
  const results = groups.flatMap(group => group.entries);
  const counted = results.filter(({ result }) => result.kind !== 'attachment');
  const pending = counted.filter(({ result }) => !result.reviewed);
  const names = new Set(counted.map(({ record }) => normalizeBuyer(record.buyer)).filter(Boolean));
  const taxIds = new Set(counted.map(({ record }) => normalizeBuyer(record.buyerTaxId)).filter(Boolean));
  el('buyerCheckSummary').textContent = `${buyerCheckState.records.length} 条票据 · ${names.size} 种抬头 · ${counted.length - pending.length} 条已单独核对 · ${pending.length} 条待核对`;
  el('buyerCheckNotice').textContent = names.size > 1 || taxIds.size > 1
    ? `已按购买方及税号分类；${pending.length ? '请分别核对报销归属。' : '本次抬头均已单独核对。'}`
    : pending.length ? '已识别的购买方仍需单独确认，请对照原票核对。' : counted.length ? '本次购买方均已单独核对。' : !buyerCheckState.records.length ? '本次没有需要检查抬头的发票。' : '本次仅含附件或未计金额项目，抬头供参考。';
  el('buyerCheckNotice').classList.toggle('has-issues', pending.length > 0 || names.size > 1 || taxIds.size > 1);
  const sectionNames = { issues: '需单独核对', recognized: '已识别购买方', reference: '附件及未计金额' };
  el('buyerCheckList').innerHTML = ['issues', 'recognized', 'reference'].map(section => {
    const sectionGroups = groups.filter(group => group.section === section);
    if (!sectionGroups.length) return '';
    const count = sectionGroups.reduce((sum, group) => sum + group.entries.length, 0);
    return `<section class="buyer-check-section ${section}" aria-label="${sectionNames[section]}"><h3>${sectionNames[section]}<span>${count} 条</span></h3>${sectionGroups.map(group => `<section class="buyer-check-group"><header class="buyer-group-head"><strong>${escapeHtml(group.buyer)}</strong><p>税号：${escapeHtml(group.taxId || '未识别 / 票面未提供')}</p><span>${group.entries.length} 条票据 · 计入合计 ¥${money.format(group.total)}</span></header>${group.entries.map(({ record, result, position }) => `<article class="buyer-check-item ${result.kind} ${result.reviewed ? 'buyer-reviewed' : ''}"><div class="buyer-check-item-head"><span>本次第 ${position} 条</span><span class="buyer-check-status">${escapeHtml(result.label)}</span></div><p class="buyer-check-source">${escapeHtml(record.source)}</p><div class="buyer-check-item-foot"><span>${Number.isFinite(record.amount) ? `¥${money.format(record.amount)}` : '金额未识别'}</span><div class="buyer-row-actions"><button class="secondary-button" type="button" data-review-buyer="${escapeHtml(record.id)}">查看票面 / 修改</button>${['matched', 'personal'].includes(result.kind) && !result.reviewed ? `<button class="primary-button" type="button" data-confirm-buyer="${escapeHtml(record.id)}">确认此抬头</button>` : ''}</div></div></article>`).join('')}</section>`).join('')}</section>`;
  }).join('');
}

function buildPdfExportPlan(recordIds = null) {
  const units = state.units.filter(unit => !recordIds || recordIds.has(unit.recordId)).map(unit => ({ ...unit }));
  const sources = new Map(state.files.map(file => [file.id, file.pdfBytes]));
  const valid = units.every(unit => sources.get(unit.fileId) && Number.isInteger(unit.page) && unit.page >= 1);
  return { units, sources, valid };
}

function formatMergedPdfPages(pages) {
  if (!pages?.length) return '';
  const ranges = [];
  let first = pages[0], last = first;
  for (const page of pages.slice(1)) {
    if (page === last + 1) { last = page; continue; }
    ranges.push(first === last ? first : first + '–' + last);
    first = last = page;
  }
  ranges.push(first === last ? first : first + '–' + last);
  return '第 ' + ranges.join('、') + ' 页';
}

function buildExportIndex() {
  const {units,valid} = buildPdfExportPlan();
  const pagesByRecord = new Map();
  if (valid) units.forEach((unit,index) => {
    if (!pagesByRecord.has(unit.recordId)) pagesByRecord.set(unit.recordId, []);
    pagesByRecord.get(unit.recordId).push(index + 1);
  });
  const includedIds = new Set(countedRecords().map(record => record.id));
  return {
    validPdf: valid && units.length > 0,
    entries: state.records.map((record,index) => {
      const included = includedIds.has(record.id);
      return {record,index,included,attachment:isFinanceAttachment(record),amount:included?record.amount.toFixed(2):'',countedAmount:included?record.amount:0,pdfPages:formatMergedPdfPages(pagesByRecord.get(record.id))};
    })
  };
}

function formatExportDate(date) {
  return isValidDate(date) ? date : '';
}

function buildDetailSnapshot() {
  const {entries,validPdf} = buildExportIndex();
  return {validPdf,header:detailColumns.map(([,label])=>label),entries:entries.map(({record,index,included,attachment,amount,pdfPages,countedAmount})=>({
    attachment,countedAmount,ticketType:isMileageRecord(record) ? '因公驾车' : attachment ? '附件' : invoiceTypeLabels[record.finance?.type] || '票种待核对',
    mileageNote:isMileageRecord(record) ? `${record.mileage.kind === 'planned' ? '路线规划' : '已完成行程'} · ${mileageDescription(record)}` : '',
    row:[index+1, formatExportDate(record.date), amount, pdfPages, record.category, record.seller||'', record.number||'', included?'是':'否', !isMileageRecord(record)&&Number.isFinite(record.amount)?record.amount.toFixed(2):'', record.source, attachment?'附件':record.status==='ready'?record.confirmed?'已人工核对':'已识别':'待核对', record.buyer||'', record.buyerTaxId||'', isMileageRecord(record) ? '—' : attachment?'附件 · 不计金额':buyerReviewLabel(record)]
  }))};
}

function groupedExportRows(header, entries, totalRow) {
  const invoices = entries.filter(entry => !entry.attachment);
  const attachments = entries.filter(entry => entry.attachment);
  const rows = [header, ...invoices.map(entry => entry.row)];
  if (attachments.length) {
    rows.push(header.map((_,i) => i === 0 ? '附件（不计报销）' : ''), ...attachments.map(entry => entry.row));
  }
  rows.push(totalRow);
  return rows;
}

function detailTotal(entries) {
  return totalAmount(entries.map(entry => ({ amount: entry.countedAmount }))).toFixed(2);
}

function detailRows(snapshot, selection = null) {
  const entries = snapshot.entries.filter((_, index) => !selection || selection.has(index));
  const totalRow = snapshot.header.map(() => '');
  totalRow[detailAmountIndex - 1] = '报销合计';
  totalRow[detailAmountIndex] = detailTotal(entries);
  return groupedExportRows(snapshot.header, entries, totalRow);
}

function buildInvoiceWorkbook({header,entries,total,title,dateColumn,amountColumn,moneyColumns,widths}) {
  const rows = entries.filter(entry => !entry.attachment).map(entry => entry.row);
  const attachments = entries.filter(entry => entry.attachment).map(entry => entry.row);
  return makeWorkbook({title,headers:header,rows,attachments,total,dateColumn,amountColumn,moneyColumns,widths});
}

function reimbursementTable(entries) {
  const header = ['序号','部门/项目','一级科目','二级科目','票据类型','发票/收据金额','发票/收据开具时间','实际报销金额','备注','合并 PDF 页码','发票号码或凭证号'];
  const submissionEntries = entries.map(({row,attachment,ticketType,mileageNote}) => {
    const [position,date,amount,pdfPages,category,,number,included,faceAmount,source,status] = row;
    const note = attachment ? source : [mileageNote || category, status === '待核对' ? status : '', included === '否' ? '未计入报销' : ''].filter(Boolean).join(' · ');
    return {attachment,row:[position,projectName,'','',ticketType,faceAmount,date,amount,note,pdfPages,number]};
  });
  const total = ['', '合计','','','','','',detailTotal(entries)];
  return {header,entries:submissionEntries,total,title:'费用报销明细表',dateColumn:6,amountColumn:7,moneyColumns:[5,7],widths:[7,projectName?24:15,13,21,23,17,23,18,36,19,25]};
}

function openBatchExport() {
  if (isLocked() || !state.records.length) return;
  if (previewDirty) return toast('请先保存或重置核对修改');
  const plan = buildPdfExportPlan();
  el('batchPdf').disabled = !window.PDFLib || !plan.valid || !plan.units.length;
  el('batchPdf').checked = !el('batchPdf').disabled;
  el('batchExcel').checked = true;
  updateBatchExport();
  el('batchExportDialog').showModal();
  tour?.advance('export',tourPlan(routeParams.get('lesson')).key==='quick'?'confirm':'formats');
}

function updateBatchExport() {
  const pdf = el('batchPdf').checked && !el('batchPdf').disabled;
  const excel = el('batchExcel').checked;
  el('batchExportContinue').disabled = !pdf && !excel;
  const desktop = window.invoiceDesktop || (tourDemo && routeParams.get('platform') === 'desktop');
  el('batchExportHint').textContent = pdf && excel
    ? desktop ? '将依次打开 PDF 和 Excel 的保存窗口。' : '将下载一个 ZIP，内含独立的 PDF 和 Excel。'
    : pdf ? '将直接导出合并 PDF。' : excel ? '将直接导出 Excel 明细。' : '请选择至少一种格式。';
  const unavailable = state.records.filter(record => !hasExportablePage(record)).length;
  const missing = financeRecords().filter(record => !isFinanceAttachment(record) && !Number.isFinite(record.amount)).length;
  const excluded = financeRecords().filter(record => !isFinanceAttachment(record) && !record.included && Number.isFinite(record.amount));
  if (excluded.length) el('batchExportHint').textContent += ' 另有 ' + excluded.length + ' 条已有金额但未计入报销。';
  if (pdf && unavailable) el('batchExportHint').textContent += ' 有 ' + unavailable + ' 条缺少原件，无法合入 PDF。';
  if (missing) el('batchExportHint').textContent += ' 有 ' + missing + ' 条缺少金额，未计入合计。';
}

async function exportBatch(formats, workbookSnapshot) {
  if (isLocked() || previewDirty || (!formats.pdf && !formats.excel)) return;
  const plan = formats.pdf ? buildPdfExportPlan() : null;
  if (plan && (!window.PDFLib || !plan.valid || !plan.units.length)) return toast('没有可合并的 PDF 页面，请检查票据');
  const included = countedRecords();
  const stamp = dateTimeStamp();
  const pdfName = projectPrefix+stamp+'-'+included.length+'张-'+totalAmount(included).toFixed(2)+'元-合并发票.pdf';
  const excelName = projectPrefix+'报销明细-'+stamp+'.xlsx';
  state.exporting = true;
  state.exportKind = 'batch';
  render();
  const saved = [], unfinished = [];
  try {
    const excel = formats.excel ? buildInvoiceWorkbook(reimbursementTable((workbookSnapshot || buildDetailSnapshot()).entries)) : null;
    const pdf = plan ? await createMergedPdf(plan) : null;
    if (pdf && excel && !window.invoiceDesktop) {
      const archive = zip({[pdfName]:pdf,[excelName]:new Uint8Array(await excel.arrayBuffer())},'application/zip');
      if (await downloadBlob(archive,projectPrefix+stamp+'-报销资料.zip') !== false) saved.push('PDF 和 Excel');
    } else {
      for (const [blob,name,label] of [[pdf && new Blob([pdf],{type:'application/pdf'}),pdfName,'PDF'],[excel,excelName,'Excel']]) {
        if (!blob) continue;
        try {
          if (await downloadBlob(blob,name) === false) unfinished.push(label);
          else saved.push(label);
        } catch (error) { console.error(error); unfinished.push(label); }
      }
    }
    toast((saved.length?'已导出 '+saved.join('、'):'未保存文件')+(unfinished.length?' · 未保存 '+unfinished.join('、'):''));
  } catch (error) {
    console.error(error);
    toast('生成报销资料失败，请检查票据后重试');
  } finally {
    state.exporting = false;
    state.exportKind = '';
    render();
  }
}

function openDetails() {
  if (isLocked() || !state.records.length) return;
  if (previewDirty) return toast('请先保存或重置核对修改，再查看明细');
  recoverBuyerFields(state.records, state.units);
  detailSelection.clear();
  detailsSubmissionView=false;
  refreshDetails();
  el('detailsDialog').showModal();
  tour?.advance('details','submission');
}

function refreshDetails() {
  detailSnapshot = buildDetailSnapshot();
  const {entries} = detailSnapshot;
  const attachmentCount = entries.filter(entry => entry.attachment).length;
  const total = detailTotal(entries);
  el('detailsSummary').textContent = (entries.length - attachmentCount) + ' 条票据 · ' + attachmentCount + ' 条附件 · 报销合计 ¥' + money.format(Number(total));
  const renderGroup = (isAttachment, heading) => {
    const rows = entries.map((entry,index) => ({entry,index})).filter(({entry}) => entry.attachment === isAttachment);
    if (!rows.length) return '';
    const groupHeader = '<tr class="detail-group"><th scope="rowgroup" colspan="' + (detailColumns.length + 1) + '">' + heading + ' <span>' + rows.length + ' 条</span></th></tr>';
    return groupHeader + rows.map(({entry,index}) => '<tr><td class="detail-check"><label><input type="checkbox" data-detail-index="' + index + '" aria-label="选择批次第 ' + (index + 1) + ' 条明细" ' + (detailSelection.has(index) ? 'checked' : '') + '></label></td>' + entry.row.map((value,column) => '<td class="detail-' + detailColumns[column][0] + '">' + escapeHtml(value === '' ? '—' : value) + '</td>').join('') + '</tr>').join('');
  };
  el('detailsTableBody').innerHTML = renderGroup(false,'票据明细');
  el('detailsAttachments').innerHTML = renderGroup(true,'附件 · 不计报销');
  el('detailsTotal').textContent = total;
  el('detailsCopyStatus').textContent = '';
  updateDetailSelection();
  setDetailsView(detailsSubmissionView);
}

function setDetailsView(submission) {
  detailsSubmissionView=submission;
  if(submission)tour?.advance('submission','detailsClose');
  el('detailsTable').hidden=submission;
  el('detailsSubmissionTable').hidden=!submission;
  el('detailsReviewView').setAttribute('aria-pressed',String(!submission));
  el('detailsSubmissionView').setAttribute('aria-pressed',String(submission));
  el('detailsCopySelectedButton').hidden=submission;
  el('detailsCopyAllButton').hidden=submission;
  el('detailsCopyStatus').hidden=submission;
  el('detailsHint').textContent=(submission?'单张 Excel 明细表 · 部门及科目留待填写。':'勾选或复制整批识别明细。')+(detailSnapshot?.validPdf?' 页码对应整批 PDF。':' 当前无可核对的整批 PDF 页码。');
  if(!submission||!detailSnapshot)return;
  const {header,entries,total,title}=reimbursementTable(detailSnapshot.entries);
  const row=(values)=>'<tr>'+header.map((_,i)=>'<td>'+escapeHtml(values[i])+'</td>').join('')+'</tr>';
  const invoices=entries.filter(entry=>!entry.attachment);
  const attachments=entries.filter(entry=>entry.attachment);
  el('detailsSubmissionTable').innerHTML='<caption>'+escapeHtml(title)+' <span>单位：元</span></caption><thead><tr>'+header.map(label=>'<th scope="col">'+escapeHtml(label)+'</th>').join('')+'</tr></thead><tbody>'+invoices.map(entry=>row(entry.row)).join('')+'<tr class="detail-submission-total">'+header.map((_,i)=>'<td>'+escapeHtml(total[i])+'</td>').join('')+'</tr></tbody>'+(attachments.length?'<tbody><tr class="detail-group"><th scope="rowgroup" colspan="'+header.length+'">附件（不计报销）</th></tr>'+attachments.map(entry=>row(entry.row)).join('')+'</tbody>':'');
}

function updateDetailSelection() {
  const count = detailSelection.size, size = detailSnapshot?.entries.length || 0;
  el('detailsSelectAll').checked = size > 0 && count === size;
  el('detailsSelectAll').indeterminate = count > 0 && count < size;
  el('detailsCopySelectedButton').disabled = !count;
  el('detailsCopySelectedButton').textContent = count ? `复制选中（${count}）` : '复制选中';
  el('detailsCopyStatus').textContent = count ? '已选 ' + count + ' 条 · 报销合计 ¥' + detailTotal(detailSnapshot.entries.filter((_, index) => detailSelection.has(index))) : '';
}

async function copyDetails(selectedOnly) {
  if(tourDemo)return toast('示例明细仅用于演练');
  if (!detailSnapshot || (selectedOnly && !detailSelection.size)) return;
  const count = selectedOnly ? detailSelection.size : detailSnapshot.entries.length;
  const rows = detailRows(detailSnapshot, selectedOnly ? detailSelection : null);
  // TSV can be pasted into a spreadsheet; embedded tabs/newlines stay within one cell.
  const text = rows.map(row => row.map(value => String(value ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\r\n');
  try {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
    } catch {
      const field = document.createElement('textarea');
      field.value = text;
      field.setAttribute('readonly', '');
      Object.assign(field.style, { position: 'fixed', opacity: '0', width: '1px', height: '1px' });
      el('detailsDialog').append(field);
      try { field.select(); if (!document.execCommand('copy')) throw new Error('Copy failed'); }
      finally { field.remove(); }
    }
    el('detailsCopyStatus').textContent = '已复制 ' + count + ' 条明细，可粘贴到 Excel 或文档';
  } catch {
    el('detailsCopyStatus').textContent = '复制未成功，可直接选中表格文字复制，或导出 Excel';
  }
}

async function exportDetailsWorkbook(snapshot = null) {
  if (isLocked()) return toast('正在处理批次，请稍后导出');
  if (previewDirty) return toast('请先保存或重置核对修改，再导出明细');
  const {entries} = snapshot || buildDetailSnapshot();
  state.exporting = true;
  state.exportKind = 'xlsx';
  el('detailsDownloadButton').disabled = true;
  el('detailsDownloadButton').textContent = '正在保存…';
  render();
  try {
    const workbook = buildInvoiceWorkbook(reimbursementTable(entries));
    const saved = await downloadBlob(workbook, projectPrefix+'报销明细-' + dateStamp() + '.xlsx');
    if (saved !== false) { toast('明细已导出'); el('detailsCopyStatus').textContent = '整批明细已导出'; }
  } catch (error) { console.error(error); toast('明细保存失败，请重试'); el('detailsCopyStatus').textContent = '明细保存失败，请重试'; }
  finally { state.exporting = false; state.exportKind = ''; el('detailsDownloadButton').disabled = false; el('detailsDownloadButton').textContent = '导出报销资料'; render(); }
}

async function mergePdfs(selectedOnly = false) {
  if (isLocked() || !window.PDFLib || !state.units.length) return;
  if (previewDirty) return toast('请先保存或重置核对修改，再导出 PDF');
  const records = selectedOnly ? state.records.filter(record => selectedRecords.has(record.id)) : state.records;
  const recordIds = new Set(records.map(record => record.id));
  // Filter the export order, never the order in which cards were selected.
  const plan = buildPdfExportPlan(selectedOnly ? recordIds : null);
  if (!plan.units.length) return;
  const coveredIds = new Set(plan.units.map(unit => unit.recordId));
  if (selectedOnly && records.some(record => !coveredIds.has(record.id))) return toast('选中票据中有项目没有可导出票面，请重试读取或取消选择');
  if (!plan.valid) return toast('有页面无法导出，请重试读取或移除异常文件');
  const snapshot = { ...plan, included: countedRecords(records).map(record => ({ ...record })), recordCount: records.length };
  state.exporting = true;
  state.exportKind = 'pdf';
  render();
  try {
    const bytes = await createMergedPdf(snapshot);
    const included = snapshot.included;
    const total = totalAmount(included);
    const filename = selectedOnly
      ? `${dateTimeStamp()}-${snapshot.recordCount}条-${total.toFixed(2)}元-选中票据合并.pdf`
      : `${dateTimeStamp()}-${included.length}张-${total.toFixed(2)}元-合并发票.pdf`;
    const saved = await downloadBlob(new Blob([bytes], { type: 'application/pdf' }), projectPrefix+filename);
    if (saved !== false) toast(selectedOnly ? `已按当前顺序合并 ${snapshot.recordCount} 条选中票据，共 ${snapshot.units.length} 页` : `已导出 ${snapshot.units.length} 个页面`);
  } catch (error) {
    console.error(error);
    toast('合并失败，请检查 PDF 是否加密');
  } finally {
    state.exporting = false;
    state.exportKind = '';
    render();
  }
}

async function createMergedPdf(plan) {
  const merged = await window.PDFLib.PDFDocument.create();
  const sources = new Map();
  for (const unit of plan.units) {
    if (!sources.has(unit.fileId)) sources.set(unit.fileId,await window.PDFLib.PDFDocument.load(plan.sources.get(unit.fileId)));
    const [page] = await merged.copyPages(sources.get(unit.fileId),[unit.page-1]);
    merged.addPage(page);
  }
  return merged.save();
}

function clearAll() {
  if (isLocked()) return;
  if(projectName && !window.confirm('清空「'+projectName+'」内的全部票据？清空后无法撤销，其他项目和原始文件不变。'))return;
  clearLocalDraft();
  resetBatch();
  render();
  if(tourDemo)tour.start();
  toast(projectName?'已清空当前项目':'已清空当前批次');
}

function resetBatch() {
  financeDirty=false;financeRecordId='';if(state.activeView==='finance')setFinanceView(false);
  el('buyerCheckDialog').close();
  el('detailsDialog').close();
  previewDirty = false;
  el('previewDialog').close();
  el('editDialog').close();
  previewState.unitId = '';
  previewRecordScope = null;
  replacementTargetId = '';
  el('replacementInput').value = '';
  el('previewReplacementInput').value = '';
  selectedRecords.clear(); selectionAnchor = '';
  detailSelection.clear(); detailSnapshot=null; buyerCheckState=null;
  verificationActivity=null; financeBatchLast='';financeFormRecordId='';
  financeApiGeneration++;financeRenderRevision++;previewRenderRevision++;
  secondarySort='none';
  reviewFilter = 'all';
  reviewType = '';
  el('reviewSearch').value = '';
  deletedPages.length = 0;
  dismissDeleteNotice();
  dismissImportNotice();
  void releaseOcrWorker();
  releasePdfDocuments(state.files);
  state.files = [];
  state.records = [];
  state.units = [];
  state.skippedPages = 0;
  state.duplicatePages = 0;
  state.invoiceKeys.clear();
  thumbnailCache.clear();
  setOrderMode('import');
  fileInput.value = '';
  state.activeView = 'review';
}

function captureDraft() {
  return {
    version: 1, savedAt: Date.now(), activeView: state.activeView, orderMode, secondarySort, layoutMode, viewScale, cardScaleVersion: 2,
    files: state.files.map(({ pdfDoc, file, pdfBytes, ...metadata }) => ({ ...metadata, file, fileName: file.name, fileType: file.type, lastModified: file.lastModified,
      pdfBytes: metadata.kind === 'pdf' ? undefined : pdfBytes })),
    records: state.records.map(record => ({ ...record, pages: record.pages ? [...record.pages] : undefined })),
    units: state.units.map(unit => ({ ...unit, orderMeta: unit.orderMeta ? { ...unit.orderMeta } : undefined })),
    deletedPages: deletedPages.map(cloneDeletionHistory),
    duplicatePages: state.duplicatePages, skippedPages: state.skippedPages
  };
}

function setDraftStatus(text) {
  const failed = /失败|不可用/.test(text);
  el('storageWarning').hidden = !failed;
  el('storageWarning').textContent = failed ? text : '';
}

function scheduleDraftSave() {
  if(tourDemo)return;
  draftDirty = true;
  draftRevision += 1;
  setDraftStatus('本地草稿待保存…');
  clearTimeout(draftTimer);
  draftTimer = setTimeout(flushDraftSave, 650);
}

async function flushDraftSave() {
  if (isLocked() || tourDemo || !state.files.length) return;
  const revision = draftRevision;
  const snapshot = captureDraft();
  setDraftStatus('正在保存本地草稿…');
  draftWrites = draftWrites.catch(() => {}).then(() => saveDraft(snapshot));
  try {
    await draftWrites;
    if (revision === draftRevision) {
      draftDirty = false;
      setDraftStatus('');
    }
  } catch (error) {
    if (revision === draftRevision) setDraftStatus(error?.code === 'DRAFT_CONFLICT' ? '草稿保存失败：其他窗口已更新批次。请先导出本页修改，再刷新页面。' : '本地保存失败，请及时导出；刷新可能丢失修改');
  }
}

function clearLocalDraft() {
  if(tourDemo)return;
  clearTimeout(draftTimer);
  draftRevision += 1;
  const revision = draftRevision;
  draftDirty = true;
  draftWrites = draftWrites.catch(() => {}).then(() => deleteDraft());
  draftWrites.then(() => {
    if (revision === draftRevision) { draftDirty = false; setDraftStatus('本地草稿已清空'); }
  }).catch(error => { if (revision === draftRevision) setDraftStatus(error?.code === 'DRAFT_CONFLICT' ? '草稿清除失败：其他窗口已更新批次，本页未覆盖它。' : '草稿清除失败，请检查浏览器本地存储'); });
}

function syncProjectTitle() {
  if(typeof getProjects!=='function')return;
  const {items,active}=getProjects();
  projectName=items.find(row=>row.id===active)?.name || '';
  projectPrefix=exportPrefix(projectName);
  const suffix=projectName?' · '+projectName:'';
  el('financeTitle').textContent='财务审查'+suffix;
  el('financeTitle').title=el('financeTitle').textContent;
  el('batchExportTitle').textContent='导出报销资料'+suffix;
}

async function performProjectAction(action) {
  if(isLocked() || previewDirty || financeDirty || tourDemo)throw Error('请先保存修改，并等待当前操作结束');
  clearTimeout(draftTimer);
  state.restoring=true;
  try {
    // Do not switch away from edits until IndexedDB has confirmed their commit.
    try { await draftWrites; }
    catch (error) {
      if(error.code==='DRAFT_CONFLICT' || !state.files.length || !draftDirty)throw error;
    }
    if(draftDirty){
      if(!state.files.length)throw Error('本批尚未保存，请重试');
      draftWrites=saveDraft(captureDraft());
      await draftWrites;
      draftDirty=false;
    }
    const source=action.selection?.length ? captureDraft() : undefined;
    const result=await changeProject({...action,source});
    syncProjectTitle();
    if(result.switched) {
      resetBatch();
      await restoreLocalDraft(result);
      el('financeMessage').textContent='';
      el('reviewTypeSelect').value='';
    }
    return result;
  } finally {
    state.restoring=false;
    render(false);
    if(draftDirty && state.files.length)scheduleDraftSave();
  }
}

async function restoreLocalDraft(switched) {
  state.restoring = true;
  setDraftStatus('正在检查本地草稿…');
  render();
  try {
    const draft = switched ? switched.draft : await withTimeout(loadDraft(), 6000, '读取本地草稿超时');
    syncProjectTitle();
    if (!draft?.files?.length || draft.version !== 1) { setDraftStatus('票据与修改将自动保存到本机浏览器'); return; }
    layoutMode = draft.layoutMode === 'list' ? 'list' : 'grid';
    if (preferredViewScale === null && draft.cardScaleVersion === 2 && Number.isInteger(draft.viewScale) && draft.viewScale >= 60 && draft.viewScale <= 160) {
      applyViewScale(draft.viewScale);
    }
    state.records = draft.records || [];
    state.records.forEach(migrateVerification);
    state.units = draft.units || [];
    if (boundRecords().size) syncRecordsToUnits();
    recoverCategories(state.records, state.units);
    recoverBuyerFields(state.records, state.units);
    state.duplicatePages = draft.duplicatePages || 0;
    state.skippedPages = draft.skippedPages || 0;
    deletedPages.push(...(draft.deletedPages || []));
    for (const stored of draft.files) {
      const file = new File([stored.file], stored.fileName || stored.file.name || '恢复票据.pdf', { type: stored.fileType || stored.file.type, lastModified: stored.lastModified });
      const item = { ...stored, file };
      state.files.push(item);
      // Deleted pages also need their source PDF so undo continues to work after refresh.
      if (!state.units.some(unit => unit.fileId === item.id) && !deletedPages.some(deletion => deletionUsesFile(deletion, item.id))) continue;
      try {
        const bytes = stored.pdfBytes ? new Uint8Array(stored.pdfBytes) : new Uint8Array(await file.arrayBuffer());
        item.pdfDoc = await openLocalPdf(bytes, '恢复票面超时');
        item.pdfBytes = bytes;
      } catch {
        item.status = '草稿票面恢复失败 · 可重试读取';
        state.units = state.units.filter(unit => unit.fileId !== item.id);
        state.records.filter(record => record.fileId === item.id).forEach(record => Object.assign(record, { included: false, confirmed: false, status: 'review', page: 0, pages: [], reviewReason: '原文件未能恢复，请重试读取；此项目未计入金额。' }));
        for (let index = deletedPages.length - 1; index >= 0; index--) {
          const deletion = deletedPages[index];
          if (deletion.kind === 'replace') {
            // Keep the replacement if its old source cannot be restored; never undo into missing pages.
            if (deletion.records.some(entry => entry.record.fileId === item.id)) deletedPages.splice(index, 1);
          } else if (deletion.kind === 'batch') {
            deletion.entries = deletion.entries.filter(entry => entry.unit.fileId !== item.id);
            deletion.records.filter(entry => entry.record.fileId === item.id).forEach(entry => Object.assign(entry.record, { included: false, confirmed: false, status: 'review', page: 0, pages: [], reviewReason: '原文件未能恢复，请重试读取。' }));
          } else if (deletion.unit.fileId === item.id) deletedPages.splice(index, 1);
        }
      }
    }
    state.records.filter(record => record.included && !hasExportablePage(record)).forEach(record => Object.assign(record, { included: false, confirmed: false, status: 'review', reviewReason: '未找到对应票面，请重新导入或移除。' }));
    reconcileFlightAmounts();
    rebuildInvoiceKeys();
    secondarySort = getSortDefinition(draft.secondarySort) ? draft.secondarySort : 'none';
    setOrderMode(draft.orderMode || (draft.orderLabel?.includes('日期') ? 'date' : draft.orderLabel?.includes('配对') ? 'paired' : 'import'));
    state.activeView = 'review';
    if(!switched)toast(projectName?'已打开「'+projectName+'」':'已恢复上次批次');
    if(switched?.added && !state.files.some(f=>f.status?.includes('恢复失败')))scheduleDraftSave();
  } catch {
    setDraftStatus('本地草稿不可用；本次操作请及时导出');
  } finally {
    state.restoring = false;
    render(false);
  }
}

function setProgress(show, value, label) {
  if(importActivity?.running){
    importActivity.stage=label;
    renderImportActivity();
    return;
  }
  if(show)importActivity=null;
  renderImportActivity();
  el('financeProgress').hidden=!show;
  el('financeProgress').textContent=`${label} · ${Math.min(100,value)}%`;
  el('recognitionProgress').setAttribute('aria-valuenow', String(Math.min(100, Math.max(0, value))));
  el('progressWrap').hidden = !show;
  el('progressBar').style.transform = `scaleX(${Math.min(100, value) / 100})`;
  el('progressValue').textContent = `${Math.min(100, value)}%`;
  el('progressText').textContent = label;
}

function renderActivity(prefix, activity, title, summary, canOpen) {
  const panel = el(prefix+'Activity');
  panel.hidden = !activity;
  panel.classList.toggle('activity-complete', Boolean(activity && !activity.running));
  if(!activity)return;
  el(prefix+'Heading').textContent=title;
  const pages = activity.running && activity.pageTotal > 1 && activity.done < activity.total;
  const detail = pages ? activity.pageDone+' / '+activity.pageTotal+' 页' : '';
  el(prefix+'Count').textContent = pages && activity.total === 1 ? detail : activity.done+' / '+activity.total;
  const meter=el(prefix+'Meter');
  const part = pages ? activity.pageDone / activity.pageTotal : 0;
  meter.max = activity.total;
  meter.value = Math.min(activity.total, activity.done + part);
  meter.setAttribute('aria-valuetext', pages ? detail : activity.done+' 项已处理，共 '+activity.total+' 项');
  const stage=el(prefix+'Stage');
  stage.hidden=!activity.running;
  stage.textContent=activity.stage;
  const status=el(prefix+'Summary');
  if(status.textContent!==summary)status.textContent=summary;
  const latest=el(prefix+'Latest');
  latest.hidden=!activity.latest||!canOpen;
  latest.title=activity.latest;
  latest.setAttribute('aria-label','查看最近结果：'+activity.latest);
  const latestText=el(prefix+'LatestText');
  latestText.textContent=activity.latest?'最近完成 · '+activity.latest:'';
  latestText.hidden=!activity.latest;
  el(prefix+'Dismiss').hidden=activity.running;
}

function dismissImportNotice() {
  if (importActivity?.running) return;
  clearTimeout(importNoticeTimer);
  importActivity = null;
  renderImportActivity();
}

function renderImportActivity() {
  const a=importActivity;
  const title=a?.running ? (a.pageTotal > 1 && a.total === 1 ? '正在识别票面' : '正在识别文件') : '识别结束';
  const summary=a ? ['已识别 '+a.recognized+' 条','待核对 '+a.review+' 条',a.attachments?'附件 '+a.attachments+' 条':'',a.duplicates?'去重 '+a.duplicates+' 张':'',a.failed?'读取失败 '+a.failed+' 个':''].filter(Boolean).join(' · ') : '';
  const description = a?.running && a.pageTotal > 1 ? '完成整份文件后合并同票并计入合计' : summary;
  renderActivity('recognition',a,title,description,a&&state.units.some(unit=>unit.fileId===a.latestId));
  renderActivity('financeImport',a,title,description,a&&financeRecords().some(record=>record.fileId===a.latestId));
  if(a){el('progressWrap').hidden=true;el('financeProgress').hidden=true;}
}

function renderVerificationActivity() {
  const a=verificationActivity;
  const title=a?.running?'正在查验发票':a?.stopped?'查验已停止':'查验结束';
  const summary=a ? ['一致 '+a.outcomes.consistent+' 张','需复核 '+a.outcomes.issue+' 张',a.outcomes.unknown?'待比对 '+a.outcomes.unknown+' 张':'',a.outcomes.failed?'未完成 '+a.outcomes.failed+' 张':'',a.skipped?'跳过 '+a.skipped+' 条':'',a.stopped&&a.done<a.total?'未返回 '+(a.total-a.done)+' 张':''].filter(Boolean).join(' · ') : '';
  const issues = a && !a.running && (a.outcomes.issue + a.outcomes.unknown + (a.outcomes.failed || 0) > 0);
  el('verificationIssues').hidden=!issues;
  renderActivity('verification',a,title,a?.reason ? a.reason+' · '+summary : summary, Boolean(a?.latestId)&&!issues);
}

function escapeHtml(value) { return String(value ?? '').replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c])); }
function formatBytes(bytes) { return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`; }
function dateStamp() { const d = new Date(); return `${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}`; }
function dateTimeStamp() { const d = new Date(); return `${dateStamp()}-${String(d.getHours()).padStart(2,'0')}${String(d.getMinutes()).padStart(2,'0')}${String(d.getSeconds()).padStart(2,'0')}`; }
async function downloadBlob(blob, name) { if(tourDemo)return false; if (window.invoiceDesktop) return window.invoiceDesktop.save(blob, name); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
function toast(message) {
  // The native dialog is in the top layer, above the page's toast regardless of z-index.
  if (el('previewDialog').open) el('previewStatusHint').textContent = message;
  const node = el('toast'); node.textContent = message;
  const close = document.createElement('button'); close.type = 'button'; close.className = 'toast-close'; close.textContent = '×'; close.setAttribute('aria-label', '关闭提示');
  close.addEventListener('click', () => { node.classList.remove('show'); clearTimeout(toast.timer); });
  node.append(close); node.classList.add('show'); clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove('show'), 2600);
}

async function prepareDesktopUpdate() {
  if(el('tourWorkspace').open)throw new Error('请先退出操作引导');
  if (isLocked() || previewDirty || financeDirty || ['previewDialog','editDialog','buyerCheckDialog','detailsDialog','batchExportDialog','moveDialog','financeVerificationDialog','financeApiDialog','financeToolsDialog','featureGuideDialog','feedbackDialog','projectsDialog','tourWorkspace'].some(id => el(id).open)) {
    throw new Error('请先保存修改、关闭核对窗口，并等待识别或导出结束');
  }
  state.updating = true;
  clearTimeout(draftTimer);
  render();
  const unlock = () => { state.updating = false; render(); };
  try {
    await draftWrites;
    if (state.files.length && !tourDemo) {
      draftWrites = saveDraft(captureDraft());
      await draftWrites;
      draftDirty = false;
    } else if (draftDirty) throw new Error('草稿尚未保存，请稍后重试');
    return unlock;
  } catch {
    unlock();
    throw new Error('本地草稿未能保存，请先导出票据，再尝试更新');
  }
}
window.invoicePrepareUpdate = prepareDesktopUpdate;

// Bootstrap after listeners are ready. A pending restore locks batch mutations.
if(!tourDemo) mountProjects({
  getProjects:()=>{
    const index=getProjects(),stats=projectStats(state);
    const current=index.items.find(item=>item.id===index.active);
    if(current)current.stats=stats;
    else index.inbox=stats;
    return index;
  },
  run:performProjectAction,
  sourceIds:selected=>state.records.filter(record=>!selected || selectedRecords.has(record.id)).map(record=>record.id),
  locked:isLocked,notify:toast,openExport:openBatchExport
});
if(tourDemo){
  document.body.classList.add('tour-demo');
  el('landingTitle').textContent='用虚拟发票练习';
  document.querySelector('.landing-drop-copy').textContent='演练使用两张虚拟发票和一份行程附件';
  dropZone.textContent='加载虚拟发票';
  dropZone.setAttribute('aria-label',dropZone.textContent);
  const plan = tourPlan(routeParams.get('lesson'));
  tour = createTour({
    prepare:{target:()=>null,title:'准备虚拟票据',message:'正在加载两张发票和一份行程附件。',pass:()=>loadTourExamples(),passLabel:'重新加载'},
    import:{target:()=>dropZone,title:'先体验一次报销',message:'用两张虚拟发票和一份附件练习报销。',action:'点击「加载虚拟发票」'},
    preview:{target:()=>document.querySelector('[data-unit-preview]'),title:'对照原件找出识别偏差',message:'打开票面后，左侧看原件，右侧看识别出的金额、日期和购买方。',action:'点击发票缩略图'},
    rotate:{target:()=>el('rotatePreviewButton'),title:'看清方向不正的票面',message:'旋转只改变预览方向，不会改动原文件。滚轮可放大查看小字。',action:'点击「左转 90°」'},
    save:{target:()=>el('previewEditButton'),title:'核对报销金额',message:'比较原件与右侧金额。保存后，本批报销合计会同步更新。',action:'核对后点「确认并保存」'},
    previewClose:{target:()=>el('closePreviewButton'),title:'核对结果已保存',message:'返回列表就能看到这张发票的核对状态，其他票据仍可继续处理。',action:'点击右上角的 ×'},
    sort:{target:()=>el('sortModeSelect'),title:'决定 PDF 的页序',message:'点「移动」输入编号，或多选后绑定成组。按日期、金额和类型排序会保留组内顺序。',action:'选择排序方式，或保留原顺序',pass:()=>tour.advance('sort','delete'),passLabel:'保持导入顺序'},
    delete:{target:()=>document.querySelector('[data-unit-delete]'),title:'移除多余的一页',message:'只删除当前页，保留同一文件的其他页。整张发票有误时可以用「替换」。',action:'点击缩略图右上角的 ×',pass:()=>tour.advance('delete','details')},
    undo:{target:()=>el('undoPageDeleteButton'),title:'恢复刚刚删除的票面',message:'撤销后，票面回到原位置，报销合计也会恢复。',action:'点击「撤销删除」或按 Ctrl+Z'},
    details:{target:()=>el('exportButton'),title:'查看报销明细',message:'一张发票对应一条明细。附件会单独列出，不计入报销合计。',action:'点击「查看明细」'},
    submission:{target:()=>el('detailsSubmissionView'),title:'检查提交给财务的表格',message:'核对视图可以选行复制。切换到提交版，可提前看到 Excel 的列顺序和 PDF 页码。',action:'点击「提交版预览」'},
    detailsClose:{target:()=>el('closeDetailsButton'),title:'按页码找到发票',message:'核对开票日期、报销金额和页码。表格和原件可以逐项对照。',action:'点击右上角的 × 返回列表'},
    finance:{target:()=>el('financeButton'),title:'检查票种与税额',message:'进入财务审查后，可对照原件查看专票、普票和附件，逐张处理。',action:'点击「财务审查」'},
    financeNext:{target:()=>el('financeNextButton'),title:'对照原件连续审查',message:'核对右侧金额和税额。实际审查中，修改后可保存并转到下一张。',action:'点击「下一张」查看另一份凭证'},
    financeFilter:{target:()=>el('financeFilter'),title:'只看需要处理的票据',message:'筛选能快速找出专票或待核对项。批量查验仍会检查整批可查发票。',action:'选择票种或状态',pass:()=>tour.advance('financeFilter','financeBack')},
    financeBack:{target:()=>el('closeFinanceButton'),title:'审查后继续整理',message:'返回时保留这批票据。财务 Excel 和报销明细可分别导出。',action:'点击「票据整理」'},
    export:{target:()=>el('mergeButton'),title:'生成整批报销资料',message:'合并 PDF 保留原件和附件，Excel 明细列出金额和对应页码。',action:'点击「导出报销资料」'},
    formats:{target:()=>el('batchFormats'),title:'选择需要的文件',message:'可以单独导出一份文件。两项都选时，网页版下载 ZIP，桌面版分别保存。',action:'勾选格式，或保留两项',pass:()=>tour.advance('formats','confirm'),passLabel:'保留当前选择'},
    confirm:{target:()=>el('batchExportContinue'),title:'导出前检查抬头',message:'选好 PDF 或 Excel 后，系统会按购买方和税号分组，便于发现开错抬头的发票。',action:'点击「继续核对」'},
    delivery:{target:()=>el('confirmBuyerExportButton'),title:'确认费用归属',message:'核对各组购买方，尤其留意待核对的票据。演练不会下载文件。',action:'点击「完成演练」'},
    done:{target:()=>null,title:plan.title+'已完成',message:'退出后会清除练习票据。',pass:()=>tour.finishFrom('done'),passLabel:'返回原页面'}
  },plan,toMenu=>{
    if(window.parent===window)window.location.replace(window.location.pathname);
    else window.parent.postMessage(toMenu ? {type:'invoice-tour:menu',topic:plan.key} : 'invoice-tour:finish',window.location.origin);
  },previous=>{
    // Back only operates inside the isolated sample document.
    if(previous==='import') return window.location.reload();
    const preview = ['rotate','save','previewClose'].includes(previous);
    const details = ['submission','detailsClose'].includes(previous);
    const finance = ['financeNext','financeFilter','financeBack'].includes(previous);
    const formats = ['formats','confirm'].includes(previous);
    if(el('buyerCheckDialog').open) el('buyerCheckDialog').close();
    if(el('previewDialog').open && !preview) {resetPreviewForm(); closePreview();}
    if(el('detailsDialog').open && !details) el('detailsDialog').close();
    if(el('batchExportDialog').open && !formats) el('batchExportDialog').close();
    if(state.activeView==='finance' && !finance) closeFinance();
    if(previous==='delete' && deletedPages.length) undoPageDelete();
    if(preview && !el('previewDialog').open) void openPreview(state.units[0].id);
    if(details) {
      if(!el('detailsDialog').open) openDetails();
      setDetailsView(previous==='detailsClose');
    }
    if(finance) {
      if(previous==='financeNext')financeRecordId=financeRecords()[0]?.id;
      openFinance();
    }
    if(formats && !el('batchExportDialog').open) openBatchExport();
  });
}
applyViewScale(viewScale, false);
render();
if(tourDemo) {
  tour.start();
  if (window.parent!==window) window.parent.postMessage('invoice-tour:ready',window.location.origin);
  if (tourPlan(routeParams.get('lesson')).steps[0] !== 'import') void loadTourExamples();
} else restoreLocalDraft().then(()=>{
  syncFinanceRoute();
  if(!tourSeen() && !state.files.length && !document.querySelector('dialog[open]')) showGuide(el('startTourButton'),'quick',true);
});
