# 快捷管家 · 超级快捷键合集

一键打开网页、本地路径与电脑应用的粉白主题快捷启动面板。

基于 **Tauri 2 + React 19 + TypeScript + Vite** 构建，安装包仅约 **1.5 MB**，
运行时复用系统 WebView2，内存占用远低于 Electron。

[**⬇ 下载最新版本**](https://github.com/YUAN207520/quick-butler/releases/latest) ·
[功能](#功能) ·
[安装](#安装使用) ·
[安全设计](#安全设计) ·
[常见问题](#常见问题) ·
[开发文档](ARCHITECTURE.md)

> 系统要求：Windows 10 / 11（x64）。Win11 已自带 WebView2，安装即用，全程无需联网。
>
> **状态：自 2026-12-31 起进入 SOP 冻结期**（基线 v1.0.17），冻结期仅接受缺陷修复，
> 详见 [FREEZE.md](FREEZE.md)。

---

## 功能

- **四类跳转目标**：网页链接 / 本地目录 / 本地文件 / 电脑应用，应用可带启动参数与工作目录
- **超级按钮**：一个按钮同时打开多个链接、路径与应用，固定九彩渐变配色；
  可设置成员之间的启动间隔（毫秒），避免多个程序同时启动互相抢资源
- **内置可视化编辑器**：应用内增删改按钮、重命名分组，支持拖拽排序与跨分组移动，无需改代码
- **环境变量**：目标路径支持 `%USERPROFILE%`、`%WINDIR%`、`%USERNAME%` 与 `~`
- **配置持久化**：自动保存，防抖合并 + 原子写入，进程意外退出也不丢改动；
  主配置损坏时自动回退到上一次备份（`shortcuts.json.bak`）
- **导入 / 导出**：JSON 配置可导入导出，便于团队共享按钮布局
- **实时校验**：编辑时可校验目标是否合法或存在，也可直接试运行
- **搜索过滤**：按名称、目标路径、备注模糊搜索，超级按钮的成员目标也参与匹配
- **自定义窗口**：无边框窗口 + 自绘标题栏，支持拖拽与双击最大化
- **关于与更新检查**：显示版本与开源说明，并检查 GitHub Releases 是否有新版本
- **诊断日志**：运行日志写入本地文件（自动轮转），「关于」对话框可一键打开日志目录

> 默认配置从空白起步：4 个分组（生活区 1 列、其余各 2 列）保留结构与列数。
> 项目管理与测试工具两个分组各自在最后一行内置 2 个超级按钮
> （超级办公、超级开发、超级调试、超级资料），合计 4 个；
> 其余格子为空，用户按需添加。不预置其他示例按钮。

---

## 安装使用

### 直接安装（推荐）

1. 打开 [Releases](https://github.com/YUAN207520/quick-butler/releases/latest) 页面
2. 下载 `quick-butler_x.y.z_x64-setup.exe`
3. 双击安装 —— **当前用户安装，无需管理员权限**，界面为简体中文

### 首次启动

界面默认带 4 个超级按钮（位于项目管理与测试工具两个分组的最后一行），
其余格子为空。点击工具栏的 **编辑模式**，再点任意空白格即可添加按钮；
也可以**直接双击任意空白格**打开新增界面（无需进入编辑模式）：

| 目标类型 | 填写方式 | 示例 |
|---|---|---|
| 网页 | `http(s)://` / `mailto:` / `tel:` 链接 | `https://www.baidu.com/` |
| 本地目录 | 绝对路径，支持环境变量 | `%USERPROFILE%\Documents` |
| 本地文件 | 绝对路径 | `D:\资料\说明.docx` |
| 电脑应用 | 可执行文件路径，可带参数与工作目录 | `C:\Windows\System32\notepad.exe` |

「超级按钮」可以把多个目标合并到一次点击，适合开工时一键打开整套工具。

### 注意事项

- **SmartScreen 提示**：安装包未做 Authenticode 代码签名，首次运行 Windows 可能提示
  「未知发布者」，点「更多信息 → 仍要运行」即可。更新包的完整性由 minisign
  签名校验，不受影响
- **Windows 10**：若系统未安装 WebView2，安装器会自动联网下载微软官方运行时
- **完全离线环境**：请预先安装
  [WebView2 Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)
- **升级**：新版本直接覆盖安装，配置保存在 `%APPDATA%` 下，不受影响
- **卸载**：从系统「设置 → 应用」或控制面板卸载即可，卸载器会同时清除
  开机自启项。已保存的配置留在 `%APPDATA%\com.ptv1.quickbutler`，
  如需彻底清理可手动删除该目录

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

测试环境默认是 `node`（纯逻辑测试最快）。需要渲染 DOM 的测试，在文件首行加
`// @vitest-environment jsdom` 即可切到 jsdom，并按需使用
`@testing-library/react`、`user-event` 与 `jest-dom` 断言
（参考 `src/__tests__/Toasts.test.tsx`）。

### E2E 冒烟测试（Windows）

真实窗口冒烟：启动打包后的应用，经 WebView2 CDP 端口验证首帧渲染、新增按钮、
配置落盘与关闭退出。数据目录隔离在 `%TEMP%\quick-butler-e2e`，不碰真实配置。
E2E 二进制构建到独立的 `src-tauri/target-e2e/`，不会覆盖正式构建产物。

```bash
npm run e2e:build     # 用 e2e/tauri.e2e.conf.json 合并配置构建（带调试端口）
npm run e2e           # 运行冒烟脚本（需本机 Edge WebView2 Runtime）
```

### 构建安装包

```bash
npm run tauri build
```

产物位置：

- 可执行文件：`src-tauri/target/release/quick-butler.exe`
- NSIS 安装包：`src-tauri/target/release/bundle/nsis/快捷管家_<version>_x64-setup.exe`
  （`<version>` 取自 `src-tauri/tauri.conf.json`）

> 构建产物输出到 `src-tauri/target/`，该目录已被 `.gitignore` 忽略，不进仓库。

### 发布版本

发布由 GitHub Actions 自动完成，本地只需改版本号并打 tag。

**1. 同步版本号（三处必须一致）**

```bash
# package.json、src-tauri/tauri.conf.json、src-tauri/Cargo.toml
# 安装包文件名取自 tauri.conf.json 的 version
```

`src-tauri/Cargo.lock` 在下次构建时自动跟随，无需手改。

**2. 更新 `RELEASE_NOTES.md`**

该文件会作为 GitHub Release 的正文，发布前改为本次实际改动。

**3. 提交并打 tag**

```bash
git add -A && git commit -m "chore: 发布 vX.Y.Z"
git tag -a vX.Y.Z -m "vX.Y.Z"
git push origin master && git push origin vX.Y.Z
```

**4. 等待自动发布**

推送 tag 后 `.github/workflows/release.yml` 自动执行：

1. `windows-latest` 上构建 NSIS 安装包
2. 校验 tag 与三处版本号（package.json / tauri.conf.json / Cargo.toml）一致
3. 重命名为 ASCII 名（GitHub Releases 会截断中文文件名）
4. 若配置了 SignPath，提交签名并替换为已签产物
5. 校验签名状态并生成 `latest.json`（minisign 签名）
6. 用 `gh release create` 创建 Release 并上传安装包与 `latest.json`

可在 Actions 页面查看进度，或本地查询：

```bash
gh run list --workflow=Release --limit 3
```

> 手动打包 `npm run bundle` 仅用于本地验证，不再用于发版。

### 代码签名

当前发布的安装包**尚未做 Authenticode 签名**，首次运行会出现 SmartScreen
「未知发布者」提示。这**不影响**应用内自动更新——更新包的完整性由
minisign 签名校验（见下文「更新签名」），与 Authenticode 是两套独立机制。

消除 SmartScreen 提示的可选方案：

| 方案 | 效果 | 成本 |
|---|---|---|
| 商业代码签名证书 | 公共信任证书，无警告 | OV 约 ¥1000–3000/年，EV 更高 |
| SignPath Foundation | 同上 | 免费，但要求项目有足够的社区影响力（GitHub star、fork、外部引用等）|
| 自签名证书 | **不可行**，见下 | — |

**自签名证书不可行**：证书不在用户信任库时验证结果是「不受信任的根证书」，
与完全不签名无异，还要诱导用户手动信任根证书，风险大于收益。

> 本项目曾向 SignPath Foundation 提交 OSS 申请，因社区影响力指标（star、
> 外部引用等）尚未达到其门槛而未获批准。项目成长后可重新申请。

#### SignPath 接入流程（获批准后备用）

[SignPath Foundation](https://signpath.org/) 为开源项目免费提供代码签名。
私钥存放在其 HSM 中，CI 不接触私钥，因此仓库无需保管任何密钥。

1. 在 https://signpath.io/sign-up 注册，再通过 https://signpath.org/apply 提交 OSS 申请
2. 审核通过后，在 SignPath 控制台创建项目，记下项目、签名策略、产物配置三个 slug
3. 生成 **submitter** 权限的 API Token
4. 在仓库 Settings → Secrets and variables → Actions 配置：

   **Secrets**（必填）：

   | 名称 | 内容 |
   |---|---|
   | `SIGNPATH_API_TOKEN` | 上一步生成的 API Token |
   | `SIGNPATH_ORGANIZATION_ID` | SignPath 组织 UUID |

   **Variables**（选填，留空则用工作流内的默认值）：

   | 名称 | 默认值 |
   |---|---|
   | `SIGNPATH_PROJECT_SLUG` | `quick-butler` |
   | `SIGNPATH_POLICY_SLUG` | `release-signing` |
   | `SIGNPATH_ARTIFACT_CONFIG` | `nsis-installer` |

5. 在 SignPath 控制台把 `GitHub.com` 加为 Trusted Build System

未配置 `SIGNPATH_API_TOKEN` 时签名步骤自动跳过，发布流程照常完成。

**已知限制**：签名对象是 NSIS 安装包本身。安装包内嵌的主程序
`quick-butler.exe` 不会被单独签名，因此安装后在 exe 属性里看不到签名信息，
但下载双击安装包时已能显示「已验证的发布者」，SmartScreen 提示消失。
若要连内层 exe 一起签，需在 SignPath 配置嵌套 artifact configuration
并自定义 NSIS 脚本，复杂度显著上升。

### 应用内自动更新

「关于」对话框检测到新版本后可点「立即更新」直接下载安装，无需跳转浏览器。
这条链路依赖 tauri-plugin-updater 的**更新签名**（minisign），与上面的
Authenticode 代码签名是两套独立机制：前者用于校验「更新包确实来自本项目」，
后者用于向 Windows 证明发布者身份。

首次启用前需完成两步配置：

1. 生成密钥对（私钥**不要放在仓库目录内**，公钥写入
   `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`）：

   ```pwsh
   npx tauri signer generate -w "$env:USERPROFILE\.tauri-signing\quick-butler\updater.key" --ci -p ""
   ```

   私钥与源码同目录的风险在于：误 `git add`、或把项目目录打包发给别人时，
   泄露的私钥可被用来伪造更新包（更新地址指向本项目 Release）。
   `.gitignore` 已排除 `updater.key` / `*.key` 作为双保险，但位置隔离才是根本。

2. 在仓库 Settings → Secrets and variables → Actions 添加：

   | 名称 | 内容 |
   |---|---|
   | `TAURI_SIGNING_PRIVATE_KEY` | 本机 `%USERPROFILE%\.tauri-signing\quick-butler\updater.key` 的完整内容 |
   | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 生成密钥时设置的密码；无密码可留空 |

**务必离线备份私钥**：丢失后无法再为已发布的旧版本推送更新
（旧版本内置的是旧公钥，只能重新发布一个换过公钥的新版本，再由用户手动安装）。

发布流程中，`release.yml` 会在**所有改写安装包的步骤之后**统一签名并生成
`latest.json`（含安装包 URL 与 minisign 签名），与安装包一同上传到 Release。
应用端通过固定地址发现更新：

```
https://github.com/YUAN207520/quick-butler/releases/latest/download/latest.json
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

**附件命名**：GitHub Releases 会截断非 ASCII 文件名（`快捷管家_X.Y.Z_x64-setup.exe`
被存成 `_X.Y.Z_x64-setup.exe`）。CI 工作流已自动改为 ASCII 名；
若需手动上传，先复制为 ASCII 名：

```bash
cp "src-tauri/target/release/bundle/nsis/快捷管家_X.Y.Z_x64-setup.exe" \
   "$TEMP/quick-butler_X.Y.Z_x64-setup.exe"
```

**仓库可见性**：仓库已设为 **public**，Release 与安装包对外可见。

---

### 目录结构

```
quick-butler/
├── src/                      # 前端（React + TS）
│   ├── __tests__/            # 单元测试（vitest；UI 测试用 jsdom 环境）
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
│   │   ├── lib.rs            # 组装：插件注册、invoke_handler、窗口事件
│   │   ├── launch.rs         # 目标校验与启动
│   │   ├── config_io.rs      # 配置读写 / 原子写 / 备份轮转
│   │   ├── window_state.rs   # 窗口几何持久化
│   │   ├── autostart.rs      # 开机自启动
│   │   ├── updater.rs        # 更新检查
│   │   ├── logging.rs        # 日志与 panic hook
│   │   └── main.rs
│   ├── capabilities/         # Tauri 权限声明
│   ├── icons/                # 应用图标（由脚本生成）
│   └── tauri.conf.json
├── e2e/                      # 真实窗口冒烟（WebView2 CDP + puppeteer-core）
├── scripts/
│   ├── gen-icon.mjs          # 生成源图标
│   └── gen-icons.mjs         # 生成全套 PNG / ICO
├── .github/workflows/ci.yml  # CI：类型检查、lint、测试、clippy、E2E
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

- **URL 白名单**：只放行 `http` / `https` / `mailto` / `tel`，经 `url` crate 严格解析，
  拒绝 `file://`、`ftp://`、脚本协议与含控制字符的串
- **受限 IPC**：前端只能调用白名单内的 Tauri 命令，无法任意执行 shell
- **CSP 限制**：生产构建不含 `unsafe-inline`，禁止 `object` / `frame` / 表单提交，
  连接仅限 Tauri IPC 与 GitHub API
- **路径存在性校验**：目录/文件/程序在启动前检查是否存在，避免注入式参数歧义
- **配置原子写与备份**：临时文件 + fsync + rename，覆盖前保留上一份为
  `shortcuts.json.bak`
- **更新检查不引入额外权限**：只读公开的 Release API，不下载、不执行任何远端内容；
  自动更新包另经 minisign 签名校验

完整安全策略见 [SECURITY.md](SECURITY.md)，模块与数据流见 [ARCHITECTURE.md](ARCHITECTURE.md)。

---

## 更新检查

「关于」对话框打开时会静默检查一次更新，也可点「检查更新」手动重试。
实现分两条路径（`src/lib/update.ts`）：

**首选：应用内自动更新**

- 通过 `tauri-plugin-updater` 读取 `latest.json` 清单，比对当前版本
- 发现新版本后点「立即更新」即自动下载、校验签名并拉起安装器，
  安装完成后自动重启进入新版本，全程无需离开应用
- 更新包用 minisign 签名校验，只接受本项目发布的安装包（密钥说明见上节）

**回退：跳转浏览器手动下载**

updater 插件不可用（开发环境、清单缺失、网络异常）时自动回退为
查询 GitHub Releases 版本号，显示「前往下载」入口在浏览器中打开发布页。

- 当前版本来自 `package.json`，构建时由 `vite.config.ts` 注入（`__APP_VERSION__`），不手工维护
- 网络异常 / 超时（8 秒）/ 未发布过 Release 时静默失败，不打扰用户

---

## 开源许可

本项目以 **MIT 许可证**开源，源码托管于 GitHub：

- 仓库：<https://github.com/YUAN207520/quick-butler>
- 发布页：<https://github.com/YUAN207520/quick-butler/releases>

欢迎提交 Issue 与 Pull Request。

---

## 常见问题

**Q：首次打开为什么全是空白格子？**
A：默认配置为空，不预置示例按钮。进入「编辑模式」后点击任意空白格即可添加自己的按钮，
或直接在非编辑模式下双击空白格（无需切换编辑模式）。

**Q：怎么知道有没有新版本？**
A：点击工具栏的「关于」，对话框会显示当前版本并自动检查更新；
也可点「检查更新」手动重试，发现新版本时给出下载入口。

**Q：点击按钮提示「路径不存在」？**
A：检查该按钮的目标路径是否真实存在。提示条右侧有「去编辑」按钮，
点击会直接进入编辑模式并打开该按钮的编辑面板，无需自己找。
如果只是网络盘临时不可用，等盘符恢复后重试即可。

**Q：能否让某个按钮以管理员身份启动？**
A：Tauri 无法直接提权。可在 `kind: app` 的目标改为
`C:\Windows\System32\cmd.exe`，参数填 `/C start "" "你的程序.exe"`，
若需要 UAC 提权请右键程序手动以管理员身份运行一次并勾选「始终」。

**Q：配置文件在哪？**
A：`%APPDATA%\com.ptv1.quickbutler\shortcuts.json`（同目录下 `window-state.json` 保存窗口位置与大小）。
另有 localStorage 热备份，用于覆盖「防抖期间强制退出」的极端情况。