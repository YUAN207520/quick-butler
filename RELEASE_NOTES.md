## 更新内容

### 修复与改进

- 修复若干界面与数据层缺陷，详见提交历史

## 安装说明

下载 `quick-butler_x.y.z_x64-setup.exe` 运行即可。当前用户安装，无需管理员权限。

升级安装会保留 `%APPDATA%\com.ptv1.quickbutler` 下的全部按钮配置。

> 早期版本（1.0.3 及之前）的安装包未做代码签名，首次运行可能出现
> 「Windows 已保护你的电脑」提示，点击「更多信息」→「仍要运行」即可。
> 后续版本将逐步改为签名发布。

## 校验

- 前端：类型检查、ESLint、Prettier、单元测试全部通过
- 后端：cargo fmt、clippy 零警告、单元测试全部通过

## 代码签名

This project uses the [SignPath Foundation](https://signpath.org/) for free code signing of its releases.

本项目通过 SignPath Foundation 获得免费的代码签名服务。签名由 SignPath 在
其 HSM 中完成，仓库与构建流程均不接触私钥。

---

> 本文件由发布工作流读取，作为 GitHub Release 的说明正文。
> 每次发版前请更新为本次的实际改动。