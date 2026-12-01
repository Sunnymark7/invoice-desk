import {mileageCents, parseKilometres} from './mileage.js?v=20261201-v048';
import {createMileageScanner} from './mileage-scan.js?v=20261201-v048';

const displayKm = metres => new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 3}).format(metres / 1000);
const price = cents => '¥' + (cents / 100).toFixed(2);
const imageFile = file => /\.(jpe?g|png|webp)$/i.test(file.name) || /^image\/(jpeg|png|webp)$/.test(file.type);

export function mountMileage(el) {
  const dialog = el('mileageDialog'), input = el('mileageFiles'), status = el('mileageStatus');
  const records = [], seen = new Set();
  const scanner = createMileageScanner();
  let busy = false, previewUrl = '';

  for (const id of ['mileageHome', 'mileageBatch']) el(id).addEventListener('click', () => dialog.showModal());
  el('mileageClose').addEventListener('click', () => dialog.close());
  el('mileageAdd').addEventListener('click', () => input.click());
  input.addEventListener('change', () => { void addFiles([...input.files]); input.value = ''; });
  el('mileagePreviewClose').addEventListener('click', () => el('mileagePreview').close());
  el('mileagePreview').addEventListener('close', () => {
    el('mileageImage').removeAttribute('src');
    URL.revokeObjectURL(previewUrl);
    previewUrl = '';
  });
  el('mileageBatchVehicle').addEventListener('change', event => {
    for (const row of records) if (row.kind !== 'planned') row.vehicle.value = event.target.value;
    total();
  });

  function total() {
    let cents = 0, metres = 0, unpriced = 0;
    for (const row of records) {
      if (row.kind === 'planned') continue;
      const amount = mileageCents(row.metres, row.vehicle.value);
      row.amount.textContent = amount === null ? '—' : price(amount);
      metres += row.metres ?? 0;
      cents += amount ?? 0;
      if (row.metres && amount === null) unpriced++;
    }
    el('mileageDistance').textContent = displayKm(metres) + ' 公里';
    el('mileageTotal').textContent = price(cents);
    el('mileageUnpriced').hidden = !unpriced;
    el('mileageUnpriced').textContent = unpriced ? `${unpriced} 条行程待选车型` : '';
  }

  function addRow(file, result) {
    const tr = el('mileageRows').insertRow();
    tr.innerHTML = `<td><strong></strong><small></small></td><td><input type="text" inputmode="decimal" maxlength="9"></td>
      <td><select><option value="">请选择</option><option value="fuel">油车</option><option value="electric">电车</option></select></td><td class="mileage-amount">—</td><td><button class="secondary-button" type="button">看原图</button></td>`;
    const [name, note, km, vehicle, amount, preview] = tr.querySelectorAll('strong, small, input, select, .mileage-amount, button');
    name.textContent = file.name;
    note.textContent = result.kind === 'actual' ? '已识别' : result.kind === 'planned' ? '路线规划 · 不计补贴' : '待核对 · 可填写里程';
    tr.dataset.state = result.kind;
    km.setAttribute('aria-label', `${file.name} 导航里程（公里）`);
    vehicle.setAttribute('aria-label', `${file.name} 车型`);
    preview.setAttribute('aria-label', `查看 ${file.name} 原图`);

    const row = {...result, vehicle, amount};
    if (row.kind === 'planned') {
      km.replaceWith('—');
      vehicle.replaceWith('—');
    } else {
      km.value = row.metres ? String(row.metres / 1000) : '';
      vehicle.value = el('mileageBatchVehicle').value;
      km.addEventListener('input', () => {
        row.metres = parseKilometres(km.value);
        const invalid = Boolean(km.value.trim()) && row.metres === null;
        km.setAttribute('aria-invalid', String(invalid));
        note.textContent = invalid ? '请输入有效里程，最多三位小数' : row.metres === null ? '待核对 · 可填写里程' : '已手工录入';
        tr.dataset.state = row.metres === null ? 'review' : 'actual';
        total();
      });
      vehicle.addEventListener('change', () => { total(); });
    }
    preview.addEventListener('click', () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(file);
      el('mileageImage').src = previewUrl;
      el('mileagePreview').showModal();
      el('mileageImage').parentElement.scrollTop = 0;
    });
    records.push(row);
    el('mileageEmpty').hidden = true;
    el('mileageTable').hidden = false;
    total();
  }

  async function addFiles(incoming) {
    if (!dialog.open || el('mileagePreview').open) return;
    if (busy) { status.textContent = '正在识别，请稍后添加'; return; }
    const files = [...incoming].filter(file => imageFile(file) && file.size <= 30 * 1024 * 1024);
    const skipped = incoming.length - files.length;
    if (!files.length) { status.textContent = '请选择 30 MB 以内的 JPG、PNG 或 WebP 图片'; return; }
    busy = true;
    el('mileageAdd').disabled = true;
    el('mileageProgress').hidden = false;
    el('mileageMeter').max = files.length;
    const counts = {actual: 0, planned: 0, review: 0};
    let duplicates = 0;
    try {
      for (const [index, file] of files.entries()) {
        el('mileageMeter').value = index;
        status.textContent = `正在识别 ${index + 1} / ${files.length} · ${file.name}`;
        let result = {kind: 'review', metres: null};
        try {
          if (crypto.subtle) {
            const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())).join(',');
            if (seen.has(hash)) { duplicates++; continue; }
            seen.add(hash);
          }
          result = await scanner.scan(file);
        } catch { /* Keep unreadable images available for manual review. */ }
        addRow(file, result);
        counts[result.kind]++;
      }
      status.textContent = [`已识别 ${counts.actual} 张`, `路线规划 ${counts.planned} 张`, `待核对 ${counts.review} 张`, duplicates ? `重复 ${duplicates} 张` : '', skipped ? `跳过 ${skipped} 张` : ''].filter(Boolean).join(' · ');
    } finally {
      scanner.release();
      el('mileageProgress').hidden = true;
      el('mileageAdd').disabled = false;
      busy = false;
    }
  }

  return {addFiles};
}
