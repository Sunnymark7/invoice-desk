// Read only the files supplied by a paste event; ordinary text stays in its field.
export function clipboardFiles(data) {
  const files = [...(data?.files || [])];
  if (!files.length) for (const item of data?.items || []) {
    if (item.kind === 'file') { const file=item.getAsFile(); if(file) files.push(file); }
  }
  return files.filter(file => /\.(pdf|ofd|jpe?g|png|webp)$/i.test(file.name || '') || /^(application\/pdf|image\/(png|jpeg|webp))$/i.test(file.type || ''));
}

export function isTextPasteTarget(target) {
  return Boolean(target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]'));
}
