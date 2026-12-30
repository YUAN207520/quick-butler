# 安全策略

快捷管家是一个本地优先的 Windows 桌面工具（Tauri 2 + React）。
本文件说明我们如何对待安全问题，以及如何向维护者报告漏洞。

## 报告漏洞

**请勿通过公开 Issue 披露安全漏洞。** 使用 GitHub 的私密漏洞报告：

<https://github.com/YUAN207520/quick-butler/security/advisories/new>

报告请尽量包含：

- 受影响版本（应用「关于」对话框里的版本号）
- 复现步骤或概念验证
- 影响范围与可能的利用方式
- 如有修复建议一并说明

我们会在收到报告后 72 小时内确认，并在修复发布后公开致谢（如您愿意）。

## 支持范围

仅最新发布的稳定版接收安全修复。旧版本请升级至
[Releases](https://github.com/YUAN207520/quick-butler/releases/latest) 中的最新版本。

## 安全设计要点

- **URL 白名单**：只放行 `http` / `https` / `mailto` / `tel`，经 `url` crate
  严格解析；`file://`、`ftp://` 与脚本协议一律拒绝，含控制字符的串直接拒绝。
- **受限 IPC**：前端只能调用白名单内的 Tauri 命令，权限声明见
  `src-tauri/capabilities/default.json`；无法在前端任意执行 shell。
- **CSP**：生产构建使用 Tauri 注入的 nonce/hash 白名单，不含 `unsafe-inline`；
  禁止 `object` / `frame` / `form-action`，仅允许连接 Tauri IPC 与 GitHub API。
- **路径校验**：目录 / 文件 / 程序在启动前检查存在性；`write_text_to` /
  `read_text_from` 拒绝系统目录与越权路径，文件读取强制大小上限。
- **配置写入**：临时文件 + fsync + rename 原子写，覆盖前保留上一份为
  `shortcuts.json.bak`（last-known-good）。
- **更新校验**：更新包用 minisign 签名校验，只接受本项目发布的安装包。
- **依赖供应链**：CI 运行 `cargo-deny`（漏洞 / 许可证 / 来源白名单）、
  RUSTSEC 审计（每周定时）与 CodeQL 扫描；GitHub Actions 全部钉死 commit SHA；
  Release 产物带 SHA256SUMS、CycloneDX SBOM 与 SLSA 构建来源证明（attestation）。
- **日志与诊断**：运行日志写入 `%LOCALAPPDATA%\com.ptv1.quickbutler\logs\`，
  轮转保留最近 5 个文件；「关于」对话框的「诊断日志」可直达。

## 已知限制

这是本地单用户桌面工具，威胁模型假设**攻击者不拥有当前用户会话的
文件系统写权限**（拥有该权限即可直接改配置或替换程序，已超出本应用的
防护范围）。在此前提下仍有以下残余风险：

- **校验与使用之间的路径竞争（TOCTOU）**：`write_text_to` / `read_text_from`
  的路径校验已与读写放在同一阻塞线程内紧邻执行，窗口压到微秒级，但无法
  在句柄级彻底消除（Rust 的 std 文件 API 不提供基于目录句柄的文件打开）。
  若同机恶意进程持续以 junction / 符号链接替换用户选中的导出/导入路径，
  理论上有机会使校验通过旧路径、读写落到链接目标上。影响限于用户主动
  发起导入/导出操作的那一次磁盘读写。
- **`probe_target` 超时后仍在后台运行的线程**：网络盘 IO 无法被中断，
  5 秒超时只是让调用方不再等待；配额在该线程最终退出时才归还，最多
  同时占用 4 个，不会无限增长。
- **日志只含摘要、不做脱敏**：日志可能包含用户点击的路径与按钮名。
  请勿将包含敏感路径的日志公开上传。
- **更新检查依赖 api.github.com**：不联网时静默跳过，不影响使用；
  但发现新版本的能力也随之不可用。
- **`save_config` 的备份轮转以合理 JSON 为准**：损坏的主文件不会覆盖
  last-known-good 备份，但其本身也不是恢复来源——恢复依赖 `shortcuts.json.bak`
  与 localStorage 热备份，两者都不可用时回退默认配置。

## 依赖与构建

- 仅从 crates.io 拉取 Rust 依赖；`Cargo.lock` 与 `package-lock.json` 均纳入版本控制。
- 依赖更新由 Dependabot 每周提 PR，经完整 CI 门禁后合入。