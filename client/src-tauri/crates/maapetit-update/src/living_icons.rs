//! 「扫描背包」的可选图标资源包：放在仓库里，不随程序安装，用户点了才下载。
use std::path::Path;
use std::sync::LazyLock;
use std::time::Duration;

use log::warn;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::download::{build_http_client, detect_system_proxy_for_url};
use super::update_mirrors::{collect_custom_bases, CONFIG};

/// 智能体从这里读（`next/l2/cooking_resources.py` 的 `LIVING_PACK`）。
const INSTALLED: &str = "cache/resource-packs/living-icons.npz";
const FOLDER: &str = "build/resource-packs";
const MAX_BYTES: u64 = 16 * 1024 * 1024;

/// 和资源包一起由 `scripts/build_living_atlas.py` 写出。
#[derive(Deserialize)]
struct Pack {
    file: String,
    bytes: u64,
    sha256: String,
}

static PACK: LazyLock<Pack> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../../../build/resource-packs/living-icons.json"))
        .expect("invalid icon pack description")
});

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LivingIconPack {
    Missing,
    /// 装着的不是这个版本的包。
    Outdated,
    Current,
}

pub fn living_icon_pack_bytes() -> u64 {
    PACK.bytes
}

fn is_current(bytes: &[u8], pack: &Pack) -> bool {
    bytes.len() as u64 == pack.bytes && format!("{:x}", Sha256::digest(bytes)) == pack.sha256
}

pub fn living_icon_pack(data_dir: &Path) -> LivingIconPack {
    pack_state(data_dir, &PACK)
}

fn pack_state(data_dir: &Path, pack: &Pack) -> LivingIconPack {
    match std::fs::read(data_dir.join(INSTALLED)) {
        Ok(bytes) if is_current(&bytes, pack) => LivingIconPack::Current,
        Ok(_) => LivingIconPack::Outdated,
        Err(_) => LivingIconPack::Missing,
    }
}

/// 先取这个版本发布时的文件，开发版没有对应的标签时取主分支的；用户自己设的镜像排在后面，
/// 设了「只用自定义镜像」就只走镜像。
fn sources(pack: &Pack, custom_mirrors: &[String], mirrors_only: bool) -> Vec<String> {
    let official: Vec<String> = [concat!("v", env!("CARGO_PKG_VERSION")), "main"]
        .iter()
        .map(|branch| {
            format!(
                "https://raw.githubusercontent.com/{}/{branch}/{FOLDER}/{}",
                CONFIG.repository, pack.file
            )
        })
        .collect();
    let mirrored: Vec<String> = collect_custom_bases(Some(custom_mirrors))
        .iter()
        .flat_map(|base| official.iter().map(move |url| format!("{base}/{url}")))
        .collect();
    if mirrors_only && !mirrored.is_empty() {
        return mirrored;
    }
    official.into_iter().chain(mirrored).collect()
}

async fn fetch(url: &str, proxy: Option<&str>) -> Result<Vec<u8>, String> {
    let client = build_http_client(
        proxy,
        Duration::from_secs(10),
        Duration::from_secs(120),
        Some(Duration::from_secs(20)),
    )?;
    let mut response = client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| error.without_url().to_string())?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| error.without_url().to_string())?
    {
        if (bytes.len() + chunk.len()) as u64 > MAX_BYTES {
            return Err("文件过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

/// 下载并装上资源包。内容必须和这个版本记录的 SHA-256 一致，镜像给的也一样。
pub async fn install_living_icon_pack(
    data_dir: &Path,
    proxy_url: Option<String>,
    custom_mirrors: &[String],
    mirrors_only: bool,
) -> Result<(), String> {
    install(data_dir, &PACK, sources(&PACK, custom_mirrors, mirrors_only), proxy_url).await
}

async fn install(
    data_dir: &Path,
    pack: &Pack,
    sources: Vec<String>,
    proxy_url: Option<String>,
) -> Result<(), String> {
    let mut errors = Vec::new();
    for url in sources {
        let proxy = proxy_url
            .clone()
            .filter(|proxy| !proxy.trim().is_empty())
            .or_else(|| detect_system_proxy_for_url(&url));
        match fetch(&url, proxy.as_deref()).await {
            Ok(bytes) if is_current(&bytes, pack) => {
                let path = data_dir.join(INSTALLED);
                return tokio::task::spawn_blocking(move || {
                    if let Some(folder) = path.parent() {
                        std::fs::create_dir_all(folder)?;
                    }
                    maapetit_storage::write_atomic(&path, bytes)
                })
                .await
                .map_err(|error| error.to_string())?
                .map_err(|error| format!("保存图标资源包失败: {error}"));
            }
            Ok(_) => errors.push("内容和这个版本的资源包不一致".to_string()),
            Err(error) => errors.push(error),
        }
        warn!("[图标资源包] 线路失败: {}", errors[errors.len() - 1]);
    }
    errors.dedup();
    Err(format!("图标资源包下载失败: {}", errors.join("; ")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    fn pack_of(bytes: &[u8]) -> Pack {
        Pack {
            file: "living-icons.npz".into(),
            bytes: bytes.len() as u64,
            sha256: format!("{:x}", Sha256::digest(bytes)),
        }
    }

    /// 每个请求按顺序拿到一个回答。
    fn serve(answers: Vec<(&'static str, &'static [u8])>) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for (status, body) in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let _ = stream.read(&mut [0; 4096]).unwrap();
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                stream.write_all(head.as_bytes()).unwrap();
                stream.write_all(body).unwrap();
            }
        });
        format!("http://{address}/pack")
    }

    #[test]
    fn the_description_names_a_file_of_this_repository() {
        assert_eq!(PACK.sha256.len(), 64);
        assert!(PACK.bytes < MAX_BYTES);
        let mirrors = ["https://mirror.example/".to_string(), "http://plain.example".to_string()];
        let urls = sources(&PACK, &mirrors, false);
        let official = format!(
            "https://raw.githubusercontent.com/{}/v{}/build/resource-packs/living-icons.npz",
            CONFIG.repository,
            env!("CARGO_PKG_VERSION")
        );
        assert_eq!(urls.len(), 4);
        assert_eq!(urls[0], official);
        assert!(urls[1].contains("/main/"));
        assert_eq!(urls[2], format!("https://mirror.example/{official}"));
        assert_eq!(sources(&PACK, &mirrors, true), urls[2..]);
        assert_eq!(sources(&PACK, &[], true), urls[..2]);
    }

    #[tokio::test]
    async fn only_the_right_file_is_installed() {
        let dir = tempfile::tempdir().unwrap();
        let pack = pack_of(b"icons");
        assert_eq!(pack_state(dir.path(), &pack), LivingIconPack::Missing);
        let url = serve(vec![("404 Not Found", b""), ("200 OK", b"other"), ("200 OK", b"icons")]);
        install(dir.path(), &pack, vec![url.clone(), url.clone(), url], None).await.unwrap();
        assert_eq!(pack_state(dir.path(), &pack), LivingIconPack::Current);
        assert_eq!(pack_state(dir.path(), &pack_of(b"newer")), LivingIconPack::Outdated);
    }

    #[tokio::test]
    async fn a_failed_download_leaves_the_installed_pack_alone() {
        let dir = tempfile::tempdir().unwrap();
        let old = pack_of(b"old");
        install(dir.path(), &old, vec![serve(vec![("200 OK", b"old")])], None).await.unwrap();
        let url = serve(vec![("200 OK", b"broken")]);
        let error = install(dir.path(), &pack_of(b"icons"), vec![url], None).await.unwrap_err();
        assert!(error.contains("不一致"), "{error}");
        assert_eq!(pack_state(dir.path(), &old), LivingIconPack::Current);
    }
}
