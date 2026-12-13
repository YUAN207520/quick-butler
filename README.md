# 快捷管家 · 超级快捷键合集

一键打开网页、本地路径与电脑应用的粉白主题快捷启动面板。

基于 **Tauri 2 + React 19 + TypeScript + Vite** 构建，安装包仅约 **1.5 MB**，
运行时复用系统 WebView2，内存占用远低于 Electron。

[**⬇ 下载最新版本**](https://github.com/YUAN207520/quick-butler/releases/latest) ·
[功能](#功能) ·
[安装](#安装使用) ·
[常见问题](#常见问题)

> 系统要求：Windows 10 / 11（x64）。Win11 已自带 WebView2，安装即用，全程无需联网。

---

## 功能

| 能力 | 说明 |
|---|---|
| **四类跳转目标** | 网页链接 / 本地目录 / 本地文件 / 电脑应用（可带启动参数与工作目录） |
| **超级按钮** | 一个按钮同时打开多个链接 / 路径 / 应用，固定九彩渐变配色 |
| **内置可视化编辑器** | 应用内增删改按钮、重命名分组，拖拽排序与跨分组移动，无需改代码 |
| **环境变量** | 目标路径支持 `%USERPROFILE%`、`%WINDIR%`、`%USERNAME%`、`~` |
| **配置持久化** | 自动保存到 `%APPDATA%\com.ptv1.quickbutler\shortcuts.json`，防抖 + 原子写入 |
| **导入 / 导出** | JSON 配置可导入导出，便于团队共享按钮布局 |
| **实时校验** | 编辑时可校验目标是否合法/存在，也可直接试运行 |
| **搜索过滤** | 按名称、目标路径、备注模糊搜索（超级按钮的成员目标也参与匹配） |
| **自定义窗口** | 无边框窗口 + 自绘标题栏，支持拖拽、双击最大化 |
| **关于与更新检查** | 工具栏「关于」显示版本、开源说明，并检查 GitHub Releases 是否有新版本 |

> 默认配置为空白起步：4 个分组（生活区 1 列、其余各 2 列）保留结构与列数，
> 按钮全部为空，用户按需添加。不预置示例按钮。

---

## 安装使用

### 直接安装（推荐）

1. 打开 [Releases](https://github.com/YUAN207520/quick-butler/releases/latest) 页面
2. 下载 `quick-butler_x.y.z_x64-setup.exe`
3. 双击安装 —— **当前用户安装，无需管理员权限**，界面为简体中文

### 首次启动

默认界面为空白格子。点击工具栏的 **编辑模式**，再点任意空白格即可添加按钮：

| 目标类型 | 填写方式 | 示例 |
|---|---|---|
| 网页 | `http(s)://` / `mailto:` / `tel:` 链接 | `https://www.baidu.com/` |
| 本地目录 | 绝对路径，支持环境变量 | `%USERPROFILE%\Documents` |
| 本地文件 | 绝对路径 | `D:\资料\说明.docx` |
| 电脑应用 | 可执行文件路径，可带参数与工作目录 | `C:\Windows\System32\notepad.exe` |

「超级按钮」可以把多个目标合并到一次点击，适合开工时一键打开整套工具。

### 注意事项

- **SmartScreen 提示**：安装包未做代码签名，首次运行 Windows 可能提示「未知发布者」，
  点「更多信息 → 仍要运行」即可
- **Windows 10**：若系统未安装 WebView2，安装器会自动联网下载微软官方运行时
- **完全离线环境**：请预先安装
  [WebView2 Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)
- **升级**：新版本直接覆盖安装，配置保存在 `%APPDATA%` 下，不受影响

---

## 开发

以下内容面向开发者。普通用户只需看上面的[安装使用](#安装使用)。

### 环境要求

- **Node.js** ≥ 20
- **Rust** ≥ 1.77（GNU 工具链 + MinGW-w64 工具链）
- **Windows 10/11**（依赖 WebView2 运行时，Win11 已预装）

Windows GNU 工具链需要 `cargo`、`rustc`、`dlltool` 等在 PATH 中。本机已配置为：

| 变量 | 值 |
|---|---|
| `CARGO_HOME` | `D:\Tools\rust\cargo` |
| `RUSTUP_HOME` | `D:\Tools\rust\rustup` |
| `PATH` 追加 | `D:\Tools\rust\cargo\bin`、`D:\Tools\w64devkit\w64devkit\bin`、`D:\Tools\gh\bin` |
| `GH_TOKEN` | GitHub 发布用 OAuth token（见「发布版本」） |

以上均为用户级环境变量，配置后新开终端即可直接 `npm run bundle`，无需手动 export。
`dlltool` 缺失时会在 `parking_lot_core` 编译阶段报 `program not found`。

GitHub CLI 为官方免安装 zip，解压于 `D:\Tools\gh`，删除该目录即可卸载。

---

### 开发运行

```bash
npm install
npm run tauri dev
```

首次运行会编译 Rust 依赖（约 3–5 分钟），之后增量编译只需数秒。

### 质量检查

提交前建议跑一遍，CI 会执行同样的检查：

```bash
npm run typecheck     # TypeScript 类型检查
npm run lint          # ESLint（含 react-hooks 规则）
npm run format:check  # Prettier 格式校验；用 npm run format 自动修复
npm test              # 前端单元测试（vitest）

cd src-tauri
cargo clippy --all-targets -- -D warnings
cargo test            # Rust 单元测试
```

### 构建安装包

```bash
npm run tauri build
```

产物位置：

- 可执行文件：`src-tauri/target/release/quick-butler.exe`
- NSIS 安装包：`src-tauri/target/release/bundle/nsis/快捷管家_1.0.0_x64-setup.exe`

> 构建产物输出到 `src-tauri/target/`，该目录已被 `.gitignore` 忽略，不进仓库。

### 发布版本

发布流程：改版本号 → 提交 → 打 tag → 推送 → 建 Release 并上传安装包。

**1. 同步版本号（三处必须一致）**

```bash
# package.json、src-tauri/tauri.conf.json、src-tauri/Cargo.toml
# 安装包文件名取自 tauri.conf.json 的 version
```

**2. 打包并提交**

```bash
npm run bundle
git add -A && git commit -m "chore: 发布 vX.Y.Z"
git tag -a vX.Y.Z -m "vX.Y.Z"
```

**3. 推送代码与 tag**

```bash
git push origin master && git push origin vX.Y.Z
```

**4. 用 gh 发布**

```bash
gh release create vX.Y.Z "src-tauri/target/release/bundle/nsis/快捷管家_X.Y.Z_x64-setup.exe" \
  --title "快捷管家 vX.Y.Z" --notes-file RELEASE_NOTES.md
```

#### 本机环境要点

**gh CLI**：官方免安装 zip，位于 `D:\Tools\gh\bin\gh.exe`，`PATH` 已配置。
认证走 `GH_TOKEN` 用户级环境变量，而非 `gh auth login`——现有 OAuth token
只含 `gist` / `repo` / `workflow`，缺少 gh 登录强制校验的 `read:org`，
通过环境变量注入可绕过该校验，命令功能不受影响。

**DNS 污染**：本机内网 DNS 对 `github.com` 返回不可达 IP，表现为
`git push` 报 `Failed to connect to github.com:443 after N ms` 或
`expected flush after ref listing`。绕过方式是手动指定一个可达的 GitHub IP。
**注意 GitHub 会轮换 IP，下面这个值已失效过，用前先测连通性**：

```bash
# 1. 测哪些 IP 可达
powershell -Command "foreach(\$ip in @('20.205.243.166','140.82.113.3','140.82.112.3','20.27.177.113')) { \$r = Test-NetConnection -ComputerName \$ip -Port 443 -WarningAction SilentlyContinue; \"\$ip : \$(\$r.TcpTestSucceeded)\" }"

# 2. 用可达的那个 IP 推送
git -c http.curloptResolve=github.com:443:140.82.113.3 push origin master

# 或写入仓库配置（IP 失效时需改）
git config http.curloptResolve "github.com:443:<可达IP>"
```

根治办法是让 IT 修正内网 DNS 的 `github.com` 记录，或配置公司代理。
`api.github.com` 与 `uploads.github.com` 不受影响，`gh` 的 API 调用正常。

**附件命名**：GitHub Releases 会截断非 ASCII 文件名（`快捷管家_1.0.0_x64-setup.exe`
被存成 `_1.0.0_x64-setup.exe`）。上传前先复制为 ASCII 名：

```bash
cp "src-tauri/target/release/bundle/nsis/快捷管家_X.Y.Z_x64-setup.exe" \
   "$TEMP/quick-butler_X.Y.Z_x64-setup.exe"
```

**仓库可见性**：仓库当前为 **private**，Release 与安装包仅本账号可见；
对外分发前需将仓库改为 public，或另行传递安装包。

---

### 目录结构

```
quick-butler/
├── src/                      # 前端（React + TS）
│   ├── __tests__/            # 单元测试（vitest）
│   ├── components/           # 标题栏、横幅、分组面板、按钮、编辑器
│   ├── hooks/                # 拖拽排序
│   ├── lib/                  # IPC 封装、配置持久化、默认配置、参数解析
│   ├── store/                # Zustand 状态（配置 / 编辑模式 / 搜索）
│   ├── types/                # zod schema 与 TS 类型
│   ├── App.tsx
│   ├── main.tsx
│   └── styles.css
├── src-tauri/                # Rust 后端
│   ├── src/
│   │   ├── lib.rs            # 启动命令、配置读写、目标校验
│   │   └── main.rs
│   ├── capabilities/         # Tauri 权限声明
│   ├── icons/                # 应用图标（由脚本生成）
│   └── tauri.conf.json
├── scripts/
│   ├── gen-icon.mjs          # 生成源图标
│   └── gen-icons.mjs         # 生成全套 PNG / ICO
├── .github/workflows/ci.yml  # CI：类型检查、lint、测试、clippy
├── eslint.config.js
├── .prettierrc.json
└── vite.config.ts
```

---

### 按钮配置格式

配置文件为 JSON，示例：

```json
{
  "version": 1,
  "designer": "Zheng Zhongping",
  "groups": [
    {
      "id": "group_test",
      "title": "测试工具",
      "columns": 2,
      "buttons": [
        {
          "id": "btn_1",
          "label": "QFIL",
          "kind": "app",
          "target": "C:\\Program Files (x86)\\Qualcomm\\QPST\\QFIL.exe",
          "args": [],
          "accent": "default",
          "note": "高通刷机工具"
        },
        {
          "id": "btn_2",
          "label": "超级资料",
          "kind": "multi",
          "target": "",
          "items": [
            { "kind": "dir", "target": "%USERPROFILE%\\Pictures" },
            { "kind": "dir", "target": "%USERPROFILE%\\Documents" },
            { "kind": "url", "target": "https://www.baidu.com/" }
          ],
          "accent": "rainbow"
        }
      ]
    }
  ]
}
```

`kind` 取值：

| 值 | 含义 | 打开方式 |
|---|---|---|
| `url` | 网页 / 协议链接 | 系统默认浏览器（仅允许 http/https/mailto/tel） |
| `dir` | 本地目录 | 资源管理器 |
| `file` | 本地文件 | 系统默认关联程序 |
| `app` | 可执行程序 | 直接创建进程，支持 `args` 与 `workDir` |
| `multi` | 超级按钮 | 依次打开 `items` 中的全部目标，固定九彩配色 |

`accent` 可选：`default` `green` `blue` `orange` `purple` `red` `pink` `cyan`
（`rainbow` 为超级按钮专用，不可自行指定）。

每个分组 `columns` 为列数（1~4），行数固定 10 行，容量 = 列数 × 10。

---

## 安全设计

- **URL 白名单**：只放行 `http` / `https` / `mailto` / `tel`，拒绝 `file://`、`ftp://` 与脚本协议
- **受限 IPC**：前端只能调用白名单内的 Tauri 命令，无法任意执行 shell
- **CSP 限制**：页面内容安全策略阻止外部脚本注入
- **路径存在性校验**：目录/文件/程序在启动前检查是否存在，避免注入式参数歧义
- **更新检查不引入额外权限**：只读公开的 Release API，不下载、不执行任何远端内容

---

## 更新检查

「关于」对话框打开时会静默调用一次 `api.github.com/repos/<owner>/<repo>/releases/latest`，
把 `tag_name` 与当前版本做语义化比对（`src/lib/update.ts`）：

- 当前版本来自 `package.json`，构建时由 `vite.config.ts` 注入（`__APP_VERSION__`），不手工维护
- 有新版本时显示版本号与「前往下载」入口，在浏览器中打开 Release 页面
- 网络异常 / 超时（8 秒）/ 未发布过 Release 时静默失败，不打扰用户；可点「检查更新」手动重试
- **不做自动下载安装**：`tauri-plugin-updater` 需要签名私钥与 manifest 托管，
  本项目安装包未做代码签名，因此只提示、由用户手动下载覆盖安装

---

## 开源许可

本项目以 **MIT 许可证**开源，源码托管于 GitHub：

- 仓库：<https://github.com/YUAN207520/quick-butler>
- 发布页：<https://github.com/YUAN207520/quick-butler/releases>

欢迎提交 Issue 与 Pull Request。仓库当前为 private，对外分发前需改为 public。

---

## 常见问题

**Q：首次打开为什么全是空白格子？**
A：默认配置为空，不预置示例按钮。进入「编辑模式」后点击任意空白格即可添加自己的按钮。

**Q：怎么知道有没有新版本？**
A：点击工具栏的「关于」，对话框会显示当前版本并自动检查更新；
也可点「检查更新」手动重试，发现新版本时给出下载入口。

**Q：点击按钮提示「路径不存在」？**
A：检查该按钮的目标路径是否真实存在，进入「编辑模式」后点按钮上的铅笔修改。

**Q：能否让某个按钮以管理员身份启动？**
A：Tauri 无法直接提权。可在 `kind: app` 的目标改为
`C:\Windows\System32\cmd.exe`，参数填 `/C start "" "你的程序.exe"`，
若需要 UAC 提权请右键程序手动以管理员身份运行一次并勾选「始终」。

**Q：配置文件在哪？**
A：`%APPDATA%\com.ptv1.quickbutler\shortcuts.json`（同目录下 `window-state.json` 保存窗口位置与大小）。
另有 localStorage 热备份，用于覆盖「防抖期间强制退出」的极端情况。