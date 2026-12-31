# 架构说明

本文面向想读懂或修改代码的开发者，给出模块划分、数据流与关键决策。
（README 面向用户，本文面向维护者。）

## 总览

```
┌────────────────────── 前端（React 19 + TypeScript + Zustand）─────────────────────┐
│  AppShell ── Titlebar / Banner / Toolbar / GroupPanel(ShortcutTile) / Drawer      │
│      │            │                                                              │
│      │         closeGuard.ts  ← 关闭前 flush 待保存配置（含 Alt+F4 / 系统关闭）      │
│      │                                                                           │
│  store/configStore.ts ── persist.ts ── ipc.ts（invoke 封装）                       │
│      │                      │                                                     │
│  types/config.ts（zod schema）  localStorage 热备份 / 上一份 corrupt 留档             │
└──────────────────────────────────┬───────────────────────────────────────────────┘
                                   │ Tauri IPC（capability 白名单）
┌──────────────────────────────────┴──── Tauri 后端（Rust）─────────────────────────┐
│  src-tauri/src/lib.rs（组装：插件注册、invoke_handler、窗口事件）                 │
│   ├─ 配置：config_io.rs    load_config / save_config / .bak 轮转 / 备份           │
│   ├─ 启动：launch.rs       open_target / probe_target（并发配额 + 5s 超时）       │
│   ├─ 文件：config_io.rs    write_text_to / read_text_from（路径校验 + 上限）      │
│   ├─ 自启：autostart.rs    get_autostart / set_autostart（HKCU Run）              │
│   ├─ 更新：updater.rs      check_update_native（GitHub API + 连接超时）           │
│   ├─ 日志：logging.rs      tauri-plugin-log / log_frontend_error / open_log_dir   │
│   └─ 窗口：window_state.rs 窗口几何持久化、关闭前 flush 协作、单实例              │
└───────────────────────────────────────────────────────────────────────────────────┘
```

## 目录结构

```
src/
  components/        界面组件（顶层抽屉/对话框/网格单元各自成文件）
  hooks/             useFocusTrap / useButtonDrag
  lib/               无界面逻辑：persist（磁盘/缓存收敛）、ipc（命令封装）、
                     normalize（配置收敛）、args（参数校验）、update（更新流程）、
                     closeGuard（关闭守卫）、escStack（Escape 归属栈）、defaults
  store/configStore.ts  唯一全局 store（Zustand + immer），含防抖保存链
  types/config.ts    zod schema 与长度上限常量（与 Rust 侧对齐）
  __tests__/         vitest 测试（node 环境为主，DOM 测试文件顶部声明 jsdom）

src-tauri/
  src/lib.rs        模块组装：插件注册、invoke_handler、窗口事件与启动流程
  src/launch.rs     启动链路：open_target / probe_target、参数与路径校验、URL scheme 白名单
  src/config_io.rs  配置读写：load/save、原子写、.bak 轮转、导入导出路径校验
  src/window_state.rs 窗口几何持久化与跨屏回退
  src/autostart.rs  HKCU Run 读写（winreg）
  src/updater.rs    更新检查（api.github.com 资产端点）
  src/logging.rs    日志插件、panic hook、前端错误转发
                    各模块的单元测试与代码同文件（#[cfg(test)] mod tests）
  tauri.conf.json    窗口 / CSP / updater / bundle 配置
  capabilities/default.json  前端可调用权限白名单
  deny.toml          cargo-deny 依赖审计策略

e2e/
  tauri.e2e.conf.json  E2E 覆盖配置（独立 identifier + 隔离数据目录 + CDP 调试端口）
  build.mjs            构建 E2E 二进制到独立 target-e2e 目录，不覆盖正式产物
  smoke.mjs            冒烟脚本：CDP 连接真实窗口，验证渲染/新增按钮/落盘/关闭

scripts/             gen-icon.mjs / gen-icons.mjs / version.mjs（三处版本号同步）
.github/workflows/   ci.yml（前端 + Rust + 供应链 + E2E） / security.yml（CodeQL + RUSTSEC）
                     release.yml（构建、签名、清单、SBOM、attestation）
```

## 关键数据流

### 配置保存链

1. UI 修改 → `configStore` 同步写 localStorage 热备份（带单调时间戳 `savedAt`）并
   调度 400ms 防抖保存。
2. 防抖到期 → `save_config` IPC → Rust `write_config_with_backup`：当前文件是
   合法 JSON 时先 `fs::copy` 为 `shortcuts.json.bak`，再原子写（临时文件 + fsync +
   rename）。主文件损坏（非合法 JSON）时跳过轮转，避免坏文件覆盖 last-known-good
   备份；前端在「从备份恢复」的回写路径另传 `skipBackup: true` 强制跳过。
3. 失败 → 进入错误态并显示重试入口；成功 → 清除待保存标记。

### 启动加载收敛（`persist.ts:loadConfig`）

优先级与兜底顺序：

1. `load_config` 读取 `%APPDATA%\com.ptv1.quickbutler\shortcuts.json`；
2. 主文件缺失或解析/校验失败时，读 `load_config_backup`（上一份有效配置），
   回写主文件修复；损坏原文另存 localStorage `quick-butler:corrupt-config`；
3. 与 localStorage 热备份比较 `savedAt` 取较新者（磁盘缺 `savedAt` 时以磁盘为准）；
4. `normalizeConfig` 收敛（超容量、重复 id、旧署名迁移），有改写即落盘；
5. IPC 读取失败时一律不回写，避免覆盖未知状态的用户数据。

### 关闭守卫（`closeGuard.ts`）

- Tauri 的 `onCloseRequested` 在存在 JS 监听时由 Rust 侧 `prevent_close()`；
- 处理器内先 `preventDefault()`，`flushPendingSave()` 失败弹确认框，
  用户坚持关闭才 `window.destroy()`；
- 标题栏关闭按钮、Alt+F4、任务栏关闭、系统关机共用同一守卫；
- 依赖 capability `core:window:allow-destroy`。

### 启动与探测（`open_target` / `probe_target`）

- URL 经 `url::Url::parse` 严格解析后限 http(s)/mailto/tel；
- 路径类先展开 `~` / `%VAR%`，再经 `spawn_blocking` 检查存在性；
- `probe_target` 用 `compare_exchange_weak` 抢 4 个并发探测名额，
  探测线程 5 秒超时返回（断开的网络盘不会无限占住线程池）；
- 程序类只允许可执行映像后缀，防止 `.bat`/`.lnk` 等被直接拉起。

### 更新（`check_update_native` + `src/lib/update.ts`）

- 原生通道：清单与安装包都走 `api.github.com` 资产端点（避开 github.com 慢 IP），
  连接超时 5 秒；minisign 签名校验由 `tauri-plugin-updater` 执行；
- 回退通道：查询 Releases 列表接口比对版本，给浏览器下载入口；
- 预发布版本一律不提示。

### 日志（可观测性）

- `tauri-plugin-log`：级别 Info，单文件 1MB，`KeepSome(5)` 轮转，本地时区；
- 目标：stdout + 日志目录（`%LOCALAPPDATA%\com.ptv1.quickbutler\logs\quick-butler.log`）；
- Rust panic hook 写 `crash.log`；前端 `error` / `unhandledrejection`
  经 `log_frontend_error` 转发（截断 2000 字符）；
- 「关于 → 诊断日志」调 `open_log_dir` 打开日志目录。

## 安全边界

- **CSP**（`tauri.conf.json`）：`default-src 'self'; script-src 'self'; style-src 'self';
  object-src 'none'; base-uri 'self'; form-action 'none'; frame-src 'none';
  manifest-src 'none'; worker-src 'self'; connect-src 'self' ipc: http://ipc.localhost
  https://api.github.com; img-src 'self' data:; font-src 'self' data:`。
  生产构建由 Tauri 自动为内联脚本/样式追加 nonce/hash，无需 `unsafe-inline`。
- **Capability**（`capabilities/default.json`）：只放开窗口控制、文件对话框与 updater。
- **IPC 参数校验**：Rust 侧对所有入参二次校验（长度上限、路径白名单、URL 解析），
  不信任前端。
- 详见 [SECURITY.md](SECURITY.md)。

## 测试与质量门禁

| 门禁 | 命令 | 说明 |
|---|---|---|
| 类型 | `npm run typecheck` | `tsc --noEmit` |
| Lint | `npm run lint` | eslint |
| 格式 | `npm run format:check` | prettier |
| 前端测试 | `npm run test:coverage` | vitest + v8 覆盖率阈值（80/70/70/80） |
| 版本一致 | `npm run version:check` | 三处版本号一致 |
| Rust | `cargo fmt --check` / `cargo clippy --all-targets -- -D warnings` / `cargo test` | 55 个单元测试 |
| E2E | `npm run e2e:build` + `npm run e2e` | 真实窗口冒烟（WebView2 CDP + puppeteer-core） |
| 供应链 | `cargo deny check` / `cargo audit` / CodeQL | CI 与每周定时 |

## 常见修改指引

- **加一个 Tauri 命令**：在 `src-tauri/src/` 对应模块写 `#[tauri::command]` 并在
  `lib.rs` 的 `invoke_handler!` 中按模块路径注册（如 `launch::open_target`）；
  前端在 `src/lib/ipc.ts` 封装；涉及新权限先在 capability 声明。
- **改配置字段**：`types/config.ts` 的 zod schema + `normalize.ts` 收敛 +
  `MAX_*` 常量；同步 Rust 侧对应上限（如 `MAX_TARGET_LEN`）。
- **改版本号**：`node scripts/version.mjs 1.2.3`，不要手改三处。
- **改 CSP**：改 `src-tauri/tauri.conf.json`，并在开发环境实测 IPC 与更新检查可用；
  任何放宽都请更新 SECURITY.md 的说明。