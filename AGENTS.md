# Local development policy

- Work directly in this checkout and make local Git commits at completed milestones.
- On 2026-11-01 the user explicitly authorized publishing this project to Sunnymark7/invoice-desk main and GitHub Pages. On 2026-11-28 the user additionally authorized uploading Releases, updating main, and adding version tags for the Windows application and signed updater channel. Other remotes and Sites publication remain outside scope. Never upload private invoices, signing private keys or local drafts.
- Keep the local pre-push guard enabled, scoped to the authorized repository, main branch and version tags.
- Keep invoice recognition, manual review, page order, totals, draft recovery, and export consistent.
- Verify web behavior and packaged Tauri behavior separately. Never treat compilation as proof that the desktop UI or native save dialog works.
- Do not commit private invoices, generated exports, dependency directories, or build products.

- On 2026-11-01 the user allowed local invoice-recognition regression checks and subsequently explicitly requested final UI overlap/spacing verification and redeployment. Run relevant local recognition, invoice-integrity and browser UI checks; never upload private source files. Tauri runtime verification remains separate. Local compilation, packaging and Git commits are authorized.
