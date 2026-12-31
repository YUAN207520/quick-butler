# 冻结公告

本仓库自 **2026-12-31** 起进入 SOP 冻结期。

## 冻结基线

| 项目 | 值 |
|---|---|
| 基线版本 | v1.0.17（提交 `7aaa0f4`） |
| 基线日期 | 2026-12-31 |
| CI 状态 | CI / Security / Release 三条工作流全部通过 |
| 质量门禁 | 前端 324 单测（语句覆盖率 83.05%）、Rust 57 单测、E2E 真实窗口 9 项断言、cargo-deny、CodeQL、RUSTSEC |
| 发布产物 | GitHub Release v1.0.17（安装包、latest.json、SHA256SUMS、sbom.cdx.json） |

## 冻结范围

- **代码冻结**：`master` 分支受保护，任何变更必须经 PR 并通过 4 项必过检查
  （前端检查 / Rust 检查 / E2E 冒烟（真实窗口）/ 依赖供应链审计），
  禁止直接推送、强推与删除分支。
- **功能冻结**：不再新增功能、不重构、不做非缺陷类改动。
- **依赖冻结**：只接受 minor / patch 级依赖更新（Dependabot 自动 PR + CI 门禁）；
  主版本升级在 `.github/dependabot.yml` 中以 `ignore` 暂停，解冻后恢复。

## 冻结期允许的改动

仅限**缺陷修复**（含安全修复），并需满足：

1. 通过全部 CI 门禁（分支保护强制）；
2. 补回归测试；
3. 发布时版本号升到 `v1.0.18` 及以上（`node scripts/version.mjs <x.y.z>`），
   并按 README「发布版本」流程打 tag 发布；
4. `RELEASE_NOTES.md` 同步本次修复说明。

## 解冻条件

出现以下任一情况即评估解冻：

- 需要合入主版本依赖升级（如 TypeScript 7、Vite 8 等）；
- 需要新增功能或重构；
- 安全公告要求变更设计或依赖主版本。

解冻时：删除 `.github/dependabot.yml` 中的 `ignore` 段恢复主版本升级 PR，
并更新本文件（标记解冻日期与新基线）。

## 联系人

- 维护者：Zheng Zhongping（GitHub: @YUAN207520）
- 安全漏洞：见 [SECURITY.md](SECURITY.md) 的私密报告流程