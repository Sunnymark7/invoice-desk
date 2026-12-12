use super::Progress;
use flate2::read::ZlibDecoder;
use sha2::{Digest, Sha256};
use std::{io::Read, time::Duration};
use tauri::ipc::Channel;
use tauri_plugin_updater::Update;

const MAX_EXE: usize = 128 * 1024 * 1024;
const MAX_PATCH: usize = 64 * 1024 * 1024;

// Decode one bounded command at a time. No paths or commands from the patch
// can reach the file system. Only the signed, reconstructed installer is used.
fn reconstruct(base: &[u8], patch: &[u8]) -> Option<Vec<u8>> {
    let mut decoder = ZlibDecoder::new(patch);
    let mut header = [0u8; 8];
    decoder.read_exact(&mut header).ok()?;
    if &header[..4] != b"IDP1" {
        return None;
    }
    let size = u32::from_le_bytes(header[4..].try_into().ok()?) as usize;
    if !(1..=MAX_EXE).contains(&size) {
        return None;
    }
    let mut out = Vec::with_capacity(size);
    for _ in 0..131072 {
        decoder.read_exact(&mut header).ok()?;
        let offset = u32::from_le_bytes(header[..4].try_into().ok()?);
        let len = u32::from_le_bytes(header[4..].try_into().ok()?) as usize;
        let pos = out.len();
        if len == 0 || len > size - pos {
            return None;
        }
        if offset == u32::MAX {
            out.resize(pos + len, 0);
            decoder.read_exact(&mut out[pos..]).ok()?;
        } else {
            let start = offset as usize;
            out.extend_from_slice(base.get(start..start.checked_add(len)?)?);
        }
        if out.len() == size {
            if decoder.read(&mut [0]).ok()? != 0 || decoder.total_in() != patch.len() as u64 {
                return None;
            }
            return Some(out);
        }
    }
    None
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(super) async fn try_download(update: &Update, progress: &Channel<Progress>) -> Option<Vec<u8>> {
    let meta = update
        .raw_json
        .get("deltas")?
        .get(&update.current_version)?;
    let size = usize::try_from(meta.get("size")?.as_u64()?).ok()?;
    if !(1..=MAX_PATCH).contains(&size) {
        return None;
    }
    let path = std::env::current_exe().ok()?;
    if path.metadata().ok()?.len() > MAX_EXE as u64 {
        return None;
    }
    let base = std::fs::read(path).ok()?;
    if digest(&base) != meta.get("baseSha256")?.as_str()? {
        return None;
    }
    // Derive the URL only from the already checked package and running version.
    let url = format!(
        "{}.from-{}.delta",
        update.download_url, update.current_version
    );
    let mut response = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(60))
        .build()
        .ok()?
        .get(url)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    let mut patch = Vec::with_capacity(size);
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > size - patch.len() {
            return None;
        }
        patch.extend_from_slice(&chunk);
        let _ = progress.send(Progress {
            downloaded: patch.len() as u64,
            total: Some(size as u64),
            phase: "delta",
        });
    }
    if patch.len() != size || digest(&patch) != meta.get("sha256")?.as_str()? {
        return None;
    }
    let _ = progress.send(Progress {
        downloaded: size as u64,
        total: Some(size as u64),
        phase: "rebuilding",
    });
    let bytes = reconstruct(&base, &patch)?;
    update.verify(&bytes).ok()?;
    Some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::ZlibEncoder, Compression};
    use std::io::Write;
    fn compressed(data: &[u8]) -> Vec<u8> {
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(data).unwrap();
        encoder.finish().unwrap()
    }

    #[test]
    fn validates_commands_and_boundaries() {
        let data = b"IDP1\x05\0\0\0\x01\0\0\0\x03\0\0\0\xff\xff\xff\xff\x02\0\0\0ef";
        let patch = compressed(data);
        assert_eq!(reconstruct(b"abcd", &patch).unwrap(), b"bcdef");
        assert!(reconstruct(b"abc", &patch).is_none());
        assert!(reconstruct(b"abcd", &compressed(&data[..25])).is_none());
        for (pos, value) in [(0, 0), (4, 0), (4, 4), (7, 255), (12, 0), (20, 3)] {
            let mut damaged = data.to_vec();
            damaged[pos] = value;
            assert!(reconstruct(b"abcd", &compressed(&damaged)).is_none());
        }
    }

    #[test]
    #[ignore = "requires locally built release artifacts"]
    fn release_round_trip() {
        let base = std::fs::read(std::env::var("DELTA_BASE").unwrap()).unwrap();
        let patch = std::fs::read(std::env::var("DELTA_PATCH").unwrap()).unwrap();
        let installer = std::fs::read(std::env::var("DELTA_TARGET").unwrap()).unwrap();
        assert!(reconstruct(&base, &patch).unwrap() == installer);
    }
}
