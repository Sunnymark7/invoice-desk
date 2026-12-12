mod delta;
use std::sync::{atomic::{AtomicBool, Ordering}, Mutex};
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct Updates {
    pending: Mutex<Option<Update>>,
    busy: AtomicBool,
}
struct Busy<'a>(&'a AtomicBool);
impl Drop for Busy<'_> { fn drop(&mut self) { self.0.store(false, Ordering::Release); } }
impl Updates {
    fn acquire(&self) -> Result<Busy<'_>, String> {
        self.busy.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| Busy(&self.busy)).map_err(|_| "正在检查或安装更新，请稍候".into())
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo { current_version: String, version: String, notes: String }
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress { downloaded: u64, total: Option<u64>, phase: &'static str }

fn trusted_package(url: &str) -> bool {
    url.starts_with("https://github.com/Sunnymark7/invoice-desk/releases/download/")
        && url.ends_with(".exe") && !url.contains(['?', '#'])
}

#[tauri::command]
pub async fn check_update(app: AppHandle, state: State<'_, Updates>) -> Result<Option<UpdateInfo>, String> {
    let _guard = state.acquire()?;
    *state.pending.lock().map_err(|_| "更新状态不可用")? = None;
    let update = app.updater_builder().timeout(std::time::Duration::from_secs(20))
        .build().map_err(|_| "更新配置不可用")?.check().await
        .map_err(|_| "暂时无法获取更新，通道可能尚未发布或网络不可用，请稍后重试")?;
    if let Some(ref update) = update {
        if !trusted_package(update.download_url.as_str()) { return Err("更新包来源不受信任".into()); }
    }
    let info = update.as_ref().map(|u| UpdateInfo { current_version: u.current_version.clone(), version: u.version.clone(), notes: u.body.clone().unwrap_or_default() });
    *state.pending.lock().map_err(|_| "更新状态不可用")? = update;
    Ok(info)
}

#[tauri::command]
pub async fn install_update(state: State<'_, Updates>, version: String, on_progress: Channel<Progress>) -> Result<(), String> {
    let _guard = state.acquire()?;
    let update = state.pending.lock().map_err(|_| "更新状态不可用")?.clone().ok_or("请先检查更新")?;
    if update.version != version { return Err("更新版本已变化，请重新检查".into()); }
    let mut downloaded = 0;
    let bytes = if let Some(bytes) = delta::try_download(&update, &on_progress).await {
        downloaded = bytes.len() as u64;
        bytes
    } else {
        let _ = on_progress.send(Progress { downloaded: 0, total: None, phase: "full" });
        update.download(|size, total| {
            downloaded += size as u64;
            let _ = on_progress.send(Progress { downloaded, total, phase: "downloading" });
        }, || {}).await.map_err(|_| "下载或签名校验失败，原版本已保留，可重试")?
    };
    let _ = on_progress.send(Progress { downloaded, total: Some(downloaded), phase: "installing" });
    update.install(bytes).map_err(|_| "安装未完成，原版本或恢复副本已保留，请重试")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_own_https_installer_is_allowed() {
        assert!(trusted_package("https://github.com/Sunnymark7/invoice-desk/releases/download/v0.3.0/setup.exe"));
        for url in ["http://github.com/Sunnymark7/invoice-desk/releases/download/v1/a.exe", "https://github.com/evil/invoice-desk/releases/download/v1/a.exe", "https://github.com/Sunnymark7/invoice-desk/releases/download/v1/a.exe?x", "https://github.com/Sunnymark7/invoice-desk/releases/download/v1/a.zip"] { assert!(!trusted_package(url)); }
    }
    #[test]
    fn update_operations_cannot_overlap_and_unlock_after_failure() {
        let state = Updates::default();
        let guard = state.acquire().unwrap(); assert!(state.acquire().is_err()); drop(guard); assert!(state.acquire().is_ok());
    }
}
