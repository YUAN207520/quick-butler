fn main() {
    // GNU windres 无法打开包含中文的路径。源项目目录名是中文，
    // 因此构建时把图标复制到纯 ASCII 的 OUT_DIR（由 .cargo/config.toml
    // 重定向到 D:/uidq3834/targets/...），再把窗口图标指向该副本。
    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR");
    let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR");
    let src_icon = std::path::Path::new(&manifest_dir)
        .join("icons")
        .join("icon.ico");
    let dst_icon = std::path::Path::new(&out_dir).join("app-icon.ico");

    if out_dir.is_ascii() && src_icon.exists() && std::fs::copy(&src_icon, &dst_icon).is_ok() {
        let windows = tauri_build::WindowsAttributes::new().window_icon_path(&dst_icon);
        let attributes = tauri_build::Attributes::new().windows_attributes(windows);
        tauri_build::try_build(attributes).expect("failed to run tauri-build");
    } else {
        tauri_build::build();
    }
}