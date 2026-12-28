//! Desktop-only Lemon API adapter. The durable claim is written before sending;
//! an ambiguous network outcome is never retried automatically or on reimport.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

const ENDPOINT: &str = "https://openapi.nmy.cn/api/v1/skill/national-invoice-check";
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Invoice {
    pub number: String,
    pub code: String,
    pub date: String,
    pub gross: String,
    pub net: String,
    pub check_code: String,
}
impl Invoice {
    fn identity(&self) -> Result<String, String> {
        let n = self.number.trim();
        let c = self.code.trim();
        if !digits(n)
            || !(n.len() == 20 || (n.len() == 8 && digits(c) && [10, 12].contains(&c.len())))
        {
            return Err("请核对发票号码；8 位票号还需要 10 或 12 位发票代码".into());
        }
        Ok(if n.len() == 20 {
            format!("digital:{n}")
        } else {
            format!("paper:{c}:{n}")
        })
    }
    fn validate(&self) -> Result<(), String> {
        self.identity()?;
        if !valid_date(&self.date) {
            return Err("请核对开票日期".into());
        }
        if money(&self.gross).is_none() || (!self.net.is_empty() && money(&self.net).is_none()) {
            return Err("请核对价税合计和不含税金额，最多两位小数".into());
        }
        if !self.check_code.is_empty()
            && (!digits(&self.check_code)
                || self.check_code.len() < 6
                || self.check_code.len() > 20)
        {
            return Err("请核对校验码，至少六位数字".into());
        }
        Ok(())
    }
    fn payload(&self) -> Value {
        let check = &self.check_code;
        json!({"fpdm":self.code.trim(),"fphm":self.number.trim(),"kprq":self.date,
            "jshj":self.gross,"bhsje":self.net,"jym":if check.len()>6 {&check[check.len()-6..]} else {check},"bswjlx":[]})
    }
}
fn digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}
fn valid_date(s: &str) -> bool {
    let p: Vec<_> = s.split('-').collect();
    if p.len() != 3
        || p[0].len() != 4
        || p[1].len() != 2
        || p[2].len() != 2
        || !p.iter().all(|v| digits(v))
    {
        return false;
    }
    let y = p[0].parse::<u32>().unwrap_or(0);
    let m = p[1].parse::<usize>().unwrap_or(0);
    let d = p[2].parse::<u32>().unwrap_or(0);
    let days = [
        0,
        31,
        if y % 400 == 0 || (y % 4 == 0 && y % 100 != 0) {
            29
        } else {
            28
        },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    (1900..=2199).contains(&y) && m > 0 && m < 13 && d > 0 && d <= days[m.min(12)]
}
fn money(s: &str) -> Option<i64> {
    let text = s.strip_prefix('-').unwrap_or(s);
    let p: Vec<_> = text.split('.').collect();
    if p.is_empty()
        || p.len() > 2
        || !digits(p[0])
        || p[0].len() > 12
        || (p.len() == 2 && (!digits(p[1]) || p[1].len() > 2))
    {
        return None;
    }
    let n = p[0].parse::<i64>().ok()? * 100
        + if p.len() == 2 {
            p[1].parse::<i64>().ok()? * if p[1].len() == 1 { 10 } else { 1 }
        } else {
            0
        };
    Some(if s.starts_with('-') { -n } else { n })
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub identity: String,
    pub status: String,
    #[serde(default)]
    pub reason: String,
    pub message: String,
    pub checked_at: u64,
    pub fields: Value,
    pub invoice_status: String,
    pub invoice_type: String,
    pub stop_batch: bool,
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|p| p.join("lemon"))
        .map_err(|_| "无法定位本机查验目录".into())
}
fn stem(root: &Path, identity: &str) -> PathBuf {
    root.join("receipts-v1")
        .join(format!("{:x}", Sha256::digest(identity.as_bytes())))
}
fn uncertain(identity: &str) -> Receipt {
    Receipt {
        identity: identity.into(),
        status: "uncertain".into(),
        reason: "interrupted".into(),
        message:
            "已有提交记录，结果尚未确认；为避免重复调用，不再提交。可到服务商后台或税务官网核对。"
                .into(),
        checked_at: now(),
        fields: json!({}),
        invoice_status: String::new(),
        invoice_type: String::new(),
        stop_batch: true,
    }
}
fn cached(root: &Path, identity: &str) -> Result<Option<Receipt>, String> {
    let path = stem(root, identity).with_extension("result");
    if path.exists() {
        let bytes = fs::read(path).map_err(|_| "查验缓存读取失败，未发起请求")?;
        let plain = unprotect(&bytes)?;
        let result: Receipt =
            serde_json::from_slice(&plain).map_err(|_| "查验缓存损坏，未发起请求")?;
        if result.identity != identity {
            return Err("查验缓存身份不一致，未发起请求".into());
        }
        return Ok(Some(result));
    }
    let sent = stem(root, identity).with_extension("sent");
    if sent.exists() {
        let mut receipt = uncertain(identity);
        if let Ok(time) = fs::read_to_string(sent) {
            if let Ok(time) = time.parse::<u64>() {
                receipt.checked_at = time;
            }
        }
        Ok(Some(receipt))
    } else {
        Ok(None)
    }
}
fn claim(root: &Path, identity: &str) -> Result<bool, String> {
    let path = stem(root, identity).with_extension("sent");
    fs::create_dir_all(path.parent().unwrap()).map_err(|_| "无法保存查验记录，请求未发送")?;
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(mut f) => {
            f.write_all(now().to_string().as_bytes())
                .and_then(|_| f.sync_all())
                .map_err(|_| "查验记录写入失败，请求未发送")?;
            Ok(true)
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(_) => Err("无法保存查验记录，请求未发送".into()),
    }
}
fn persist(root: &Path, receipt: &Receipt) -> Result<(), String> {
    let path = stem(root, &receipt.identity).with_extension("result");
    let encrypted = protect(&serde_json::to_vec(receipt).map_err(|_| "查验记录编码失败")?)?;
    atomic_write(&path, &encrypted)
}
fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    fs::create_dir_all(path.parent().unwrap()).map_err(|_| "无法保存本机查验数据")?;
    let temp = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut file = OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(&temp)
        .map_err(|_| "本机查验数据写入失败")?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "本机查验数据写入失败")?;
    drop(file);
    // MoveFileEx atomically replaces an existing key file on Windows.
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let a: Vec<u16> = temp.as_os_str().encode_wide().chain(Some(0)).collect();
        let b: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        unsafe {
            if MoveFileExW(a.as_ptr(), b.as_ptr(), 0x1 | 0x8) == 0 {
                return Err("本机查验数据提交失败".into());
            }
        }
    }
    #[cfg(not(windows))]
    fs::rename(temp, path).map_err(|_| "本机查验数据提交失败")?;
    Ok(())
}
#[cfg(windows)]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn MoveFileExW(a: *const u16, b: *const u16, flags: u32) -> i32;
    fn LocalFree(p: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
}
#[cfg(windows)]
#[repr(C)]
struct DataBlob {
    size: u32,
    data: *mut u8,
}
#[cfg(windows)]
#[link(name = "crypt32")]
unsafe extern "system" {
    fn CryptProtectData(
        input: *const DataBlob,
        description: *const u16,
        entropy: *const DataBlob,
        reserved: *mut std::ffi::c_void,
        prompt: *mut std::ffi::c_void,
        flags: u32,
        output: *mut DataBlob,
    ) -> i32;
    fn CryptUnprotectData(
        input: *const DataBlob,
        description: *mut *mut u16,
        entropy: *const DataBlob,
        reserved: *mut std::ffi::c_void,
        prompt: *mut std::ffi::c_void,
        flags: u32,
        output: *mut DataBlob,
    ) -> i32;
}
#[cfg(windows)]
fn crypt(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>, String> {
    let input = DataBlob {
        size: bytes.len() as u32,
        data: bytes.as_ptr() as *mut u8,
    };
    let mut output = DataBlob {
        size: 0,
        data: std::ptr::null_mut(),
    };
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                1,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                1,
                &mut output,
            )
        };
        if ok == 0 {
            return Err("无法访问当前 Windows 用户的加密查验数据".into());
        }
        let result = std::slice::from_raw_parts(output.data, output.size as usize).to_vec();
        LocalFree(output.data as _);
        Ok(result)
    }
}
fn protect(b: &[u8]) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    {
        crypt(b, true)
    }
    #[cfg(not(windows))]
    {
        let _ = b;
        Err("查验功能仅支持 Windows 桌面端".into())
    }
}
fn unprotect(b: &[u8]) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    {
        crypt(b, false)
    }
    #[cfg(not(windows))]
    {
        let _ = b;
        Err("查验功能仅支持 Windows 桌面端".into())
    }
}

#[tauri::command]
pub fn verification_configured(app: AppHandle) -> Result<bool, String> {
    Ok(root(&app)?.join("credential.dpapi").exists())
}
#[tauri::command]
pub fn configure_verification(app: AppHandle, key: String) -> Result<(), String> {
    if !key.starts_with("nmy_")
        || key.len() < 20
        || key.len() > 160
        || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err("API Key 格式不正确".into());
    }
    atomic_write(
        &root(&app)?.join("credential.dpapi"),
        &protect(key.as_bytes())?,
    )
}
#[tauri::command]
pub fn cached_verifications(
    app: AppHandle,
    invoices: Vec<Invoice>,
) -> Result<Vec<Receipt>, String> {
    if invoices.len() > 2000 {
        return Err("每次最多读取 2000 张查验记录".into());
    }
    let dir = root(&app)?;
    invoices
        .iter()
        .filter_map(|i| i.identity().ok())
        .map(|id| cached(&dir, &id))
        .collect::<Result<Vec<_>, _>>()
        .map(|v| v.into_iter().flatten().collect())
}
fn value_text(value: &Value, name: &str) -> String {
    let v = value.get(name).or_else(|| {
        value.as_object().and_then(|m| {
            m.iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(name))
                .map(|(_, v)| v)
        })
    });
    match v {
        Some(Value::String(s)) => s.chars().take(300).collect(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}
fn transport_failure(identity: &str, reason: &str) -> Receipt {
    let mut r = uncertain(identity);
    r.reason = reason.into();
    r.message = match reason {
        "timeout" => "等待柠檬云回执超时，无法确认是否已受理。请到税务官网核对。",
        "network" => "与柠檬云的连接中断，无法确认是否已受理。请到税务官网核对。",
        _ => "无法解析柠檬云回执，请到税务官网核对。",
    }
    .into();
    r
}

fn parse_response(identity: &str, status: u16, body: &Value) -> Receipt {
    let mut r = uncertain(identity);
    r.reason.clear();
    let code = body.get("code").and_then(Value::as_i64);
    if !(200..300).contains(&status) || code != Some(0) {
        let msg = value_text(body, "message");
        // A transport or service error cannot be used as evidence against an invoice.
        let (reason, explanation) = if (300..400).contains(&status) {
            ("redirect", "已阻止查验地址跳转，请到税务官网核对。")
        } else if status == 401 || msg.to_ascii_lowercase().contains("api key") {
            ("credential", "密钥无效或已失效，请在柠檬云检查 API Key。")
        } else if status == 403 || msg.contains("无权") || msg.contains("权限") {
            (
                "permission",
                "请在柠檬云为此 API Key 绑定发票查验权限，无需重新登录税务局。",
            )
        } else if status == 429
            || msg.contains("频繁")
            || msg.contains("额度")
            || msg.contains("限流")
        {
            (
                "limit",
                "服务限流或额度不足，已停止本批后续提交。请在柠檬云核对用量。",
            )
        } else if status >= 500 {
            ("provider", "柠檬云暂时无法处理请求，请到税务官网核对。")
        } else if msg.contains("查无此票") {
            r.status = "notfound".into();
            r.stop_batch = false;
            r.message = "查无此票，请核对票面字段和数据更新时间。".into();
            return r;
        } else if msg.contains("不一致") {
            r.status = "inconsistent".into();
            r.stop_batch = false;
            r.message = "查验信息不一致，请对照原票复核。".into();
            return r;
        } else {
            (
                "rejected",
                "柠檬云未受理请求，请核对票面字段并到税务官网查验。",
            )
        };
        r.status = "service_error".into();
        r.reason = reason.into();
        r.message = explanation.into();
        return r;
    }
    let data = &body["data"];
    let fields = &data["fppmxx"];
    if !fields.is_object() {
        r.status = "service_error".into();
        r.reason = "no_invoice".into();
        r.message = "柠檬云未返回有效票面数据，请到税务官网核对。".into();
        return r;
    }
    r.status = "retrieved".into();
    r.stop_batch = false;
    r.message = "已取得柠檬云查验数据，请对照原票和返回字段。".into();
    r.fields = json!({"number":value_text(fields,"fphm"),"code":value_text(fields,"fpdm"),"date":value_text(fields,"kprq"),"gross":value_text(fields,"jshj"),"net":value_text(fields,"hjje"),"tax":value_text(fields,"hjse"),"buyer":value_text(fields,"gmfmc"),"buyerTaxId":value_text(fields,"gmfnsrsbh"),"seller":value_text(fields,"xsfmc")});
    r.invoice_status = value_text(data, "fpztDm");
    r.invoice_type = value_text(data, "fppzDm");
    r
}
#[tauri::command]
pub async fn verify_invoice(app: AppHandle, invoice: Invoice) -> Result<Receipt, String> {
    let identity = invoice.identity()?;
    let dir = root(&app)?;
    if let Some(r) = cached(&dir, &identity)? {
        return Ok(r);
    }
    invoice.validate()?;
    let encrypted =
        fs::read(dir.join("credential.dpapi")).map_err(|_| "请先配置本机查验 API Key")?;
    let secret = unprotect(&encrypted)?;
    let key = String::from_utf8(secret).map_err(|_| "密钥读取失败")?;
    verify_once(&dir, invoice, &key, ENDPOINT).await
}
async fn verify_once(
    dir: &Path,
    invoice: Invoice,
    key: &str,
    endpoint: &str,
) -> Result<Receipt, String> {
    let identity = invoice.identity()?;
    if let Some(r) = cached(dir, &identity)? {
        return Ok(r);
    }
    invoice.validate()?;
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = reqwest::Client::builder()
        .retry(reqwest::retry::never())
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(25))
        .build()
        .map_err(|_| "网络初始化失败，请求未发送")?;
    let mut auth = reqwest::header::HeaderValue::from_str(&format!(
        "apikey={key}; capabilityCode=invoice_check"
    ))
    .map_err(|_| "密钥格式无效")?;
    auth.set_sensitive(true);
    if !claim(dir, &identity)? {
        return Ok(cached(dir, &identity)?.unwrap_or_else(|| uncertain(&identity)));
    }
    // One send only: never retry timeouts, 429, errors, or unknown responses.
    let result = client
        .post(endpoint)
        .header(reqwest::header::AUTHORIZATION, auth)
        .json(&invoice.payload())
        .send()
        .await;
    let receipt = match result {
        Ok(response) => {
            let status = response.status().as_u16();
            if response.content_length().unwrap_or(0) > 2 * 1024 * 1024 {
                transport_failure(&identity, "invalid_response")
            } else {
                match response.json::<Value>().await {
                    Ok(body) => parse_response(&identity, status, &body),
                    Err(_) if !(200..300).contains(&status) => {
                        parse_response(&identity, status, &Value::Null)
                    }
                    Err(e) if e.is_timeout() => transport_failure(&identity, "timeout"),
                    Err(_) => transport_failure(&identity, "invalid_response"),
                }
            }
        }
        Err(e) if e.is_timeout() => transport_failure(&identity, "timeout"),
        Err(_) => transport_failure(&identity, "network"),
    };
    persist(dir, &receipt)?;
    Ok(receipt)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn invoice() -> Invoice {
        Invoice {
            number: "12345678901234567890".into(),
            code: "".into(),
            date: "2026-11-29".into(),
            gross: "113.00".into(),
            net: "100.00".into(),
            check_code: "12345678901234567890".into(),
        }
    }
    #[test]
    fn failures_are_distinct_and_old_receipts_still_load() {
        let mut old = serde_json::to_value(uncertain("test")).unwrap();
        old.as_object_mut().unwrap().remove("reason");
        assert_eq!(serde_json::from_value::<Receipt>(old).unwrap().reason, "");
        for (status, reason) in [
            (302, "redirect"),
            (401, "credential"),
            (403, "permission"),
            (429, "limit"),
            (503, "provider"),
        ] {
            let receipt = parse_response("test", status, &json!({"message":"不一致"}));
            assert!(receipt.stop_batch);
            assert_eq!(receipt.status, "service_error");
            assert_eq!(receipt.reason, reason);
        }
        assert_eq!(transport_failure("test", "timeout").status, "uncertain");
    }
    #[test]
    fn identity_survives_renames_and_field_corrections() {
        let a = invoice();
        let mut b = a.clone();
        b.date = "2026-11-28".into();
        b.gross = "114".into();
        b.code = "1234567890".into();
        assert_eq!(a.identity(), b.identity());
        b.number = "12345678".into();
        assert_ne!(a.identity(), b.identity());
        b.code = "".into();
        assert!(b.identity().is_err());
    }
    #[test]
    fn validates_dates_money_and_payload() {
        let mut i = invoice();
        assert!(i.validate().is_ok());
        assert_eq!(i.payload()["jym"], "567890");
        assert_eq!(i.payload()["bhsje"], "100.00");
        i.date = "2026-02-29".into();
        assert!(i.validate().is_err());
        assert!(money("12.345").is_none());
        assert!(money("NaN").is_none());
        assert_eq!(money("-0.01"), Some(-1));
    }
    #[test]
    fn durable_claim_prevents_resubmission_and_uncertain_is_cached() {
        let root = std::env::temp_dir().join(format!(
            "invoice-once-test-{}-{}",
            std::process::id(),
            now()
        ));
        let id = invoice().identity().unwrap();
        assert!(claim(&root, &id).unwrap());
        assert!(!claim(&root, &id).unwrap());
        assert_eq!(cached(&root, &id).unwrap().unwrap().status, "uncertain");
        let mut r = uncertain(&id);
        r.status = "notfound".into();
        persist(&root, &r).unwrap();
        assert_eq!(cached(&root, &id).unwrap().unwrap().status, "notfound");
        let bytes = fs::read(stem(&root, &id).with_extension("result")).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains(&id));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn success_requires_typed_envelope_and_invoice_object() {
        let id = "digital:1";
        assert_eq!(
            parse_response(
                id,
                200,
                &json!({"code":0,"data":{"fppmxx":{"fphm":"1","jshj":"113.00"},"fpztDm":"02"}})
            )
            .invoice_status,
            "02"
        );
        assert_eq!(
            parse_response(id, 200, &json!({"code":0})).status,
            "service_error"
        );
        assert_eq!(
            parse_response(id, 403, &json!({"code":1,"message":"无权调用该能力"})).stop_batch,
            true
        );
        assert_eq!(
            parse_response(id, 200, &json!({"code":1,"message":"查无此票"})).status,
            "notfound"
        );
    }
    #[test]
    fn mock_http_receives_exact_contract_once_then_reuses_encrypted_receipt() {
        use std::io::Read;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(3)))
                .unwrap();
            let mut bytes = Vec::new();
            loop {
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                bytes.extend_from_slice(&buf[..n]);
                if let Some(split) = bytes.windows(4).position(|b| b == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&bytes[..split]);
                    let size = headers
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .and_then(|s| s.trim().parse::<usize>().ok())
                        })
                        .unwrap();
                    if bytes.len() >= split + 4 + size {
                        break;
                    }
                }
            }
            let request = String::from_utf8(bytes).unwrap();
            assert!(request.contains("apikey=nmy_test_placeholder; capabilityCode=invoice_check"));
            let payload: Value =
                serde_json::from_str(request.split("\r\n\r\n").nth(1).unwrap()).unwrap();
            assert_eq!(payload["jym"], "567890");
            assert_eq!(payload["kprq"], "2026-11-29");
            assert_eq!(payload["bswjlx"], json!([]));
            let body=json!({"code":0,"data":{"fppmxx":{"fphm":"12345678901234567890","jshj":"113.00"},"fpztDm":"01"}}).to_string();
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).unwrap();
        });
        let root = std::env::temp_dir().join(format!(
            "invoice-http-test-{}-{}",
            std::process::id(),
            now()
        ));
        tauri::async_runtime::block_on(async {
            let a = verify_once(&root, invoice(), "nmy_test_placeholder", &endpoint)
                .await
                .unwrap();
            assert_eq!(a.status, "retrieved");
            let mut i = invoice();
            i.gross = "115.00".into();
            let b = verify_once(&root, i, "nmy_test_placeholder", "http://127.0.0.1:1/")
                .await
                .unwrap();
            assert_eq!(a.checked_at, b.checked_at);
            assert_eq!(a.fields, b.fields);
        });
        server.join().unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}
