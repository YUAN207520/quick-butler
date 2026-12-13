import { useCallback, useEffect, useState } from "react";
import { IconClose, IconExternal, IconInfo, IconRefresh } from "./Icons";
import { CURRENT_VERSION, checkForUpdate, releasesPageUrl, repoUrl } from "../lib/update";
import { launchTarget } from "../lib/ipc";

/**
 * 关于对话框：版本号、简单介绍、开源说明、更新检查。
 *
 * 打开时自动静默检查一次更新（失败不提示），也可点「检查更新」手动重试。
 * 外部链接统一走 open_target 命令，与按钮点击同一套 URL 白名单，
 * 不在前端直接 window.open，避免绕过 scheme 校验。
 */

type CheckState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "latest"; latest: string }
  | { kind: "available"; latest: string; url: string }
  | { kind: "failed" };

function openExternal(url: string) {
  void launchTarget({ kind: "url", target: url });
}

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<CheckState>({ kind: "idle" });

  const runCheck = useCallback(async () => {
    setState({ kind: "checking" });
    const info = await checkForUpdate();
    if (!info) {
      setState({ kind: "failed" });
      return;
    }
    setState(
      info.available
        ? { kind: "available", latest: info.latest, url: info.url }
        : { kind: "latest", latest: info.latest },
    );
  }, []);

  // 打开即静默检查一次；卸载后不再 setState
  useEffect(() => {
    let alive = true;
    void (async () => {
      const info = await checkForUpdate();
      if (!alive || !info) return; // 自动检查失败保持 idle，不与手动检查的失败态混淆
      setState(
        info.available
          ? { kind: "available", latest: info.latest, url: info.url }
          : { kind: "latest", latest: info.latest },
      );
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <>
      <div className="confirm-backdrop" onClick={onClose} />
      <div
        className="confirm-dialog about-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="关于"
      >
        <div className="confirm-header">
          <span className="confirm-title">
            <IconInfo size={13} /> 关于快捷管家
          </span>
          <button className="drawer-close" onClick={onClose} title="关闭" type="button">
            <IconClose size={13} />
          </button>
        </div>

        <div className="confirm-body about-body">
          <div className="about-hero">
            <div className="about-logo">快</div>
            <div className="about-meta">
              <div className="about-name">快捷管家</div>
              <div className="about-version">版本 {CURRENT_VERSION}</div>
            </div>
          </div>

          <p className="about-intro">
            一键打开网页、本地路径与电脑应用的快捷启动面板。支持四类跳转目标、超级按钮并发打开、
            分组管理与拖拽排序。基于 Tauri 2 + React 19 构建，直接复用系统 WebView2， 安装包不到 2
            MB，内存占用远低于 Electron 方案。
          </p>

          <div className="about-row">
            <span className="about-label">开源说明</span>
            <span className="about-value">
              本项目采用 MIT 许可证开源，源码托管于 GitHub。欢迎提交 Issue 与 Pull Request。
            </span>
          </div>

          <div className="about-links">
            <button className="about-link" onClick={() => openExternal(repoUrl)} type="button">
              源码仓库 <IconExternal size={12} />
            </button>
            <button
              className="about-link"
              onClick={() => openExternal(releasesPageUrl)}
              type="button"
            >
              版本发布 <IconExternal size={12} />
            </button>
          </div>
        </div>

        <div className="confirm-footer about-footer">
          <span className="about-check-state">
            {state.kind === "checking" && "正在检查更新…"}
            {state.kind === "latest" && "已是最新版本"}
            {state.kind === "failed" && "检查失败，请检查网络"}
            {state.kind === "available" && (
              <>
                发现新版本 {state.latest}
                <button
                  className="about-link inline"
                  onClick={() => openExternal(state.url)}
                  type="button"
                >
                  前往下载 <IconExternal size={11} />
                </button>
              </>
            )}
          </span>
          <span className="spacer" />
          <button
            className="tool-btn"
            onClick={() => void runCheck()}
            disabled={state.kind === "checking"}
            title="检查是否有新版本"
            type="button"
          >
            <IconRefresh size={12} />
            检查更新
          </button>
          <button className="tool-btn primary" onClick={onClose} type="button">
            关闭
          </button>
        </div>
      </div>
    </>
  );
}
