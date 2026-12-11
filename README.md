# 快捷管家 · 超级快捷键合集

一键打开网页、本地路径与电脑应用的粉白主题快捷启动面板。

基于 **Tauri 2 + React 19 + TypeScript + Vite** 构建，安装包约 10 MB，
运行时使用系统 WebView2，内存占用远低于 Electron。

---

## 功能

| 能力 | 说明 |
|---|---|
| **四类跳转目标** | 网页链接 / 本地目录 / 本地文件 / 电脑应用（可带启动参数与工作目录） |
| **内置可视化编辑器** | 应用内增删改按钮、分组，拖拽排序与跨分组移动，无需改代码 |
| **环境变量** | 目标路径支持 `%USERPROFILE%`、`%WINDIR%`、`%USERNAME%`、`~` |
| **配置持久化** | 自动保存到 `%APPDATA%\com.ptv1.quickbutler\shortcuts.json`，防抖 + 原子写入 |
| **导入 / 导出** | JSON 配置可导入导出，便于团队共享按钮布局 |
| **实时校验** | 编辑时可校验目标是否合法/存在，也可直接试运行 |
| **搜索过滤** | 按名称、目标路径、备注模糊搜索 |
| **自定义窗口** | 无边框窗口 + 自绘标题栏，支持拖拽、双击最大化 |

---

## 环境要求

- **Node.js** ≥ 20
- **Rust** ≥ 1.77（GNU 工具链 + MinGW-w64 工具链）
- **Windows 10/11**（依赖 WebView2 运行时，Win11 已预装）

Windows GNU 工具链需要 `cargo`、`rustc`、`dlltool` 等在 PATH 中。本机已配置为：

| 变量 | 值 |
|---|---|
| `CARGO_HOME` | `D:\Tools\rust\cargo` |
| `RUSTUP_HOME` | `D:\Tools\rust\rustup` |
| `PATH` 追加 | `D:\Tools\rust\cargo\bin`、`D:\Tools\w64devkit\w64devkit\bin` |

以上均为用户级环境变量，配置后新开终端即可直接 `npm run bundle`，无需手动 export。
`dlltool` 缺失时会在 `parking_lot_core` 编译阶段报 `program not found`。

---

## 开发运行

```bash
npm install
npm run tauri dev
```

首次运行会编译 Rust 依赖（约 3–5 分钟），之后增量编译只需数秒。

## 构建安装包

```bash
npm run tauri build
```

产物位置：

- 可执行文件：`src-tauri/target/release/quick-butler.exe`
- NSIS 安装包：`src-tauri/target/release/bundle/nsis/快捷管家_0.1.0_x64-setup.exe`

> 构建产物与源码同在仓库内，`src-tauri/target/` 已被 `.gitignore` 忽略。

---

## 目录结构

```
quick-butler/
├── src/                      # 前端（React + TS）
│   ├── components/           # 标题栏、横幅、分组面板、按钮、编辑器
│   ├── hooks/                # 拖拽排序
│   ├── lib/                  # IPC 封装、配置持久化、默认配置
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
└── vite.config.ts
```

---

## 按钮配置格式

配置文件为 JSON，示例：

```json
{
  "version": 1,
  "designer": "PTV1",
  "groups": [
    {
      "id": "group_test",
      "title": "测试工具",
      "buttons": [
        {
          "id": "btn_1",
          "label": "QFIL",
          "kind": "app",
          "target": "C:\\Program Files (x86)\\Qualcomm\\QPST\\QFIL.exe",
          "args": [],
          "accent": "default",
          "note": "高通刷机工具"
        }
      ]
    }
  ]
}
```

`kind` 取值：

| 值 | 含义 | 打开方式 |
|---|---|---|
| `url` | 网页 / 协议链接 | 系统默认浏览器（仅允许 http/https/mailto/tel/ftp） |
| `dir` | 本地目录 | 资源管理器 |
| `file` | 本地文件 | 系统默认关联程序 |
| `app` | 可执行程序 | 直接创建进程，支持 `args` 与 `workDir` |

`accent` 可选：`default` `green` `blue` `orange` `purple` `red` `pink` `cyan`。

---

## 安全设计

- **URL 白名单**：只放行 `http` / `https` / `mailto` / `tel` / `ftp`，拒绝 `file://` 与脚本协议
- **受限 IPC**：前端只能调用白名单内的 Tauri 命令，无法任意执行 shell
- **CSP 限制**：页面内容安全策略阻止外部脚本注入
- **路径存在性校验**：目录/文件/程序在启动前检查是否存在，避免注入式参数歧义

---

## 常见问题

**Q：点击按钮提示「路径不存在」？**
A：默认配置里的路径是示例，进入「编辑模式」后点按钮上的铅笔修改为自己的真实路径。

**Q：能否让某个按钮以管理员身份启动？**
A：Tauri 无法直接提权。可在 `kind: app` 的目标改为
`C:\Windows\System32\cmd.exe`，参数填 `/C start "" "你的程序.exe"`，
若需要 UAC 提权请右键程序手动以管理员身份运行一次并勾选「始终」。

**Q：配置文件在哪？**
A：`%APPDATA%\com.ptv1.quickbutler\shortcuts.json`，旁边还有 `shortcuts.backup.json`。