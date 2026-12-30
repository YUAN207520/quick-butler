//! 应用内更新：通过 GitHub API 检查更新并返回可安装的 Update 资源。

use tauri::{Manager, Runtime};

/// 更新仓库坐标，与前端 `REPO` 保持一致。
const UPDATE_REPO: &str = "YUAN207520/quick-butler";

/// GitHub release 资产的内容地址。
///
/// 传 `Accept: application/octet-stream` 会 302 到 CDN；对 API 的一次请求
/// 会计入速率限制，但 CDN 传输不计。
fn release_asset_api_url(asset_id: u64) -> String {
    format!("https://api.github.com/repos/{UPDATE_REPO}/releases/assets/{asset_id}")
}

/// 通过 GitHub API 检查更新，返回可安装的 `Update` 资源。
///
/// 为什么不用插件自带的 `plugin:updater|check`：它的端点是
/// `github.com/.../releases/latest/download/latest.json`。github.com 在部分
/// 网络下会被 DNS 解析到响应很慢的 IP，TCP 握手要等系统 SYN 重传（实测约
/// 21 秒）才落到下一个地址，而插件的 JS 命令不暴露连接超时配置。
///
/// 这里改由本命令执行同一套检查：
/// - 清单从 `api.github.com` 的资产端点取（实测稳定，且 302 后内容由 CDN 提供）；
/// - `configure_client` 把单地址连接时间压到 5 秒——hyper-util 会将该值
///   均分给每个解析出的地址，坏 IP 最多占 5 秒就换下一个，而不是干等 21 秒；
/// - 下载地址改写为同一资产端点，避开 github.com 的下载入口。
///
/// 签名校验不变：清单里的 minisign 签名仍由插件在下载后校验。
#[tauri::command]
pub(crate) async fn check_update_native<R: Runtime>(
    webview: tauri::Webview<R>,
    manifest_asset_id: u64,
    installer_asset_id: u64,
) -> Result<Option<serde_json::Value>, String> {
    use tauri_plugin_updater::UpdaterExt;

    let endpoint = release_asset_api_url(manifest_asset_id);
    let updater = webview
        .updater_builder()
        .endpoints(vec![
            tauri::Url::parse(&endpoint).map_err(|e| e.to_string())?
        ])
        .map_err(|e| e.to_string())?
        .header("Accept", "application/octet-stream")
        .map_err(|e| e.to_string())?
        // 检查只取几百字节的清单；连接问题由 connect_timeout 兜住，
        // 这里只是防止服务端长时间不响应
        .timeout(std::time::Duration::from_secs(30))
        .configure_client(|client| client.connect_timeout(std::time::Duration::from_secs(5)))
        .build()
        .map_err(|e| e.to_string())?;

    let Some(mut update) = updater.check().await.map_err(|e| e.to_string())? else {
        // 远端版本不比当前新，不是错误
        return Ok(None);
    };

    // 下载同样走 api 资产端点（302 到 CDN），不经过 github.com
    update.download_url =
        tauri::Url::parse(&release_asset_api_url(installer_asset_id)).map_err(|e| e.to_string())?;

    let meta = serde_json::json!({
        "currentVersion": update.current_version,
        "version": update.version,
        "date": update.date.as_ref().map(|d| d.to_string()),
        "body": update.body,
        "rawJson": update.raw_json,
    });
    let rid = webview.resources_table().add(update);
    let mut payload = meta;
    payload["rid"] = serde_json::json!(rid);
    Ok(Some(payload))
}
