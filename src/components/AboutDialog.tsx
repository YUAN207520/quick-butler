import { useCallback, useEffect, useRef, useState } from "react";
import { IconClose, IconExternal, IconInfo, IconRefresh } from "./Icons";
import {
  CURRENT_VERSION,
  checkForUpdate,
  disposeNativeUpdate,
  downloadAndInstall,
  releasesPageUrl,
  repoUrl,
  retryNativeUpdate,
} from "../lib/update";
import { launchTarget, openLogDir } from "../lib/ipc";
import { isTopEscOwner, pushEscOwner, removeEscOwner } from "../lib/escStack";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { isConfirmOpen, confirmDialog } from "./ConfirmDialog";

/**
 * 关于对话框：版本号、简单介绍、开源说明、更新检查与安装。
 *
 * 打开时自动静默检查一次更新（失败不提示），也可点「检查更新」手动重试。
 * 原生 updater 可用时支持应用内下载安装（安装后不自动重启）；否则回退为
 * 打开浏览器手动下载。外部链接统一走 open_target 命令，与按钮点击
 * 同一套 URL 白名单，不在前端直接 window.open，避免绕过 scheme 校验。
 */

type CheckState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "latest"; latest: string }
  | { kind: "available"; latest: string; url: string; installable: boolean }
  | { kind: "downloading"; latest: string; percent: number | null }
  | { kind: "installing" }
  /** 检查更新失败（网络/清单不可达） */
  | { kind: "failed" }
  /** 下载或安装失败：与检查失败分开，否则会误报「请检查网络」 */
  | { kind: "install-failed"; latest: string; message: string };

function openExternal(
  url: string,
  onNotify: (kind: "success" | "error" | "info", text: string) => void,
) {
  void launchTarget({ kind: "url", target: url }).then((res) => {
    if (!res.ok) onNotify("error", res.message);
  });
}

export function AboutDialog({
  onClose,
  onNotify,
}: {
  onClose: () => void;
  onNotify: (kind: "success" | "error" | "info", text: string) => void;
}) {
  const [state, setState] = useState<CheckState>({ kind: "idle" });
  // 手动检查可能被连点，自动检查也可能尚未返回；只采纳最新一次请求的结果
  const checkSeqRef = useRef(0);
  // 下载/安装过程中关闭对话框：卸载后不再 setState
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const runCheck = useCallback(async () => {
    const seq = ++checkSeqRef.current;
    setState({ kind: "checking" });
    const info = await checkForUpdate();
    if (seq !== checkSeqRef.current) return;
    if (!info) {
      setState({ kind: "failed" });
      return;
    }
    setState(
      info.available
        ? {
            kind: "available",
            latest: info.latest,
            url: info.url,
            installable: info.installable,
          }
        : { kind: "latest", latest: info.latest },
    );
  }, []);

  /** 应用内下载安装：Windows 上安装器启动后应用会自行退出，安装后不再自动重启 */
  const runInstall = useCallback(async (latest: string) => {
    const seq = checkSeqRef.current;
    setState({ kind: "downloading", latest, percent: null });
    try {
      await downloadAndInstall((received, total) => {
        if (!aliveRef.current || seq !== checkSeqRef.current) return;
        setState({
          kind: "downloading",
          latest,
          percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null,
        });
      });
      // 正常路径下应用已随安装器退出，走不到这里；
      // 若仍能返回（如平台差异），提示用户安装结束后自行打开应用
      if (!aliveRef.current) return;
      setState({ kind: "installing" });
    } catch (e) {
      if (!aliveRef.current) return;
      // 下载失败需要告诉用户原因（断网 / 磁盘满 / 签名校验不通过），
      // 不能复用「检查失败，请检查网络」的文案
      const message = e instanceof Error ? e.message : String(e);
      setState({ kind: "install-failed", latest, message });
    }
  }, []);

  /**
   * 回退路径只比对出版本、拿不到安装句柄时的重试：网络抖动导致的
   * 原生检查失败往往下一次就成功，比让用户去浏览器下载更省事。
   */
  const runRetryNative = useCallback(
    async (latest: string, url: string) => {
      setState({ kind: "checking" });
      const ok = await retryNativeUpdate();
      if (!ok) {
        setState({ kind: "available", latest, url, installable: false });
        onNotify("info", "暂时无法在应用内更新，可直接前往下载");
        return;
      }
      void runInstall(latest);
    },
    [onNotify, runInstall],
  );

  /**
   * 下载中关闭会中断任务，需要用户确认；其余状态直接关闭。
   * 用 ref 读取最新状态，避免把 state 塞进依赖导致回调频繁重建。
   */
  const stateRef = useRef(state);
  // 在 effect 中同步，避免渲染期间写 ref；
  // requestClose 只需「最新一次状态」，effect 带来的单帧延迟可接受
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const requestClose = useCallback(() => {
    if (stateRef.current.kind === "downloading") {
      void confirmDialog("更新包正在下载，关闭将中断本次下载，下次需要重新开始。").then((ok) => {
        if (ok) onClose();
      });
      return;
    }
    onClose();
  }, [onClose]);

  // 对话框关闭时释放 updater 句柄（含已下载的临时文件）。
  // 下载中被关闭（用户已确认中断）时 close() 会中断任务；
  // runInstall 的 catch 分支因 aliveRef 已为 false 而静默返回。
  useEffect(
    () => () => {
      void disposeNativeUpdate();
    },
    [],
  );

  // 打开即静默检查一次；卸载后不再 setState
  useEffect(() => {
    let alive = true;
    const seq = ++checkSeqRef.current;
    void (async () => {
      const info = await checkForUpdate();
      // 手动检查已发起时以它为准，避免较慢的首检覆盖新结果
      if (!alive || !info || seq !== checkSeqRef.current) return; // 自动检查失败保持 idle，不与手动检查的失败态混淆
      setState(
        info.available
          ? {
              kind: "available",
              latest: info.latest,
              url: info.url,
              installable: info.installable,
            }
          : { kind: "latest", latest: info.latest },
      );
    })();
    return () => {
      alive = false;
    };
  }, []);

  const trapRef = useFocusTrap<HTMLDivElement>(true);

  useEffect(() => {
    // 与 ButtonEditor 共存时只让最上层响应 Escape；
    // 确认框（如关闭前保存失败的提示）压在关于框之上时也不能一起关掉
    const owner = pushEscOwner();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // 中文输入法组合期间 Escape 用于取消候选词，不应关闭对话框
      if (e.isComposing) return;
      if (isConfirmOpen()) return;
      if (isTopEscOwner(owner)) requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      removeEscOwner(owner);
    };
  }, [requestClose]);

  return (
    <>
      <div className="confirm-backdrop" onClick={requestClose} />
      <div
        ref={trapRef}
        className="confirm-dialog about-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="关于"
      >
        <div className="confirm-header">
          <span className="confirm-title">
            <IconInfo size={13} /> 关于快捷管家
          </span>
          <button
            className="drawer-close"
            onClick={requestClose}
            title="关闭"
            aria-label="关闭"
            type="button"
          >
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
            <button
              className="about-link"
              onClick={() => openExternal(repoUrl, onNotify)}
              type="button"
            >
              源码仓库 <IconExternal size={12} />
            </button>
            <button
              className="about-link"
              onClick={() => openExternal(releasesPageUrl, onNotify)}
              type="button"
            >
              版本发布 <IconExternal size={12} />
            </button>
            <button
              className="about-link"
              onClick={() => {
                void openLogDir().then((res) => {
                  if (!res.ok) onNotify("error", res.message);
                });
              }}
              title="打开运行日志目录，排查问题时可把日志文件提供给开发者"
              type="button"
            >
              诊断日志
            </button>
          </div>
        </div>

        <div className="confirm-footer about-footer">
          <span className="about-check-state">
            {state.kind === "checking" && "正在检查更新…"}
            {state.kind === "latest" && "已是最新版本"}
            {state.kind === "failed" && "检查失败，请检查网络"}
            {state.kind === "install-failed" && (
              <>
                <span className="about-install-failed" title={state.message}>
                  更新失败：{state.message}
                </span>
                {/* 失败后 update 句柄可能已失效，走重新检查拿新句柄再下载，
                    比直接复用旧句柄重试更可靠 */}
                <button className="about-link inline" onClick={() => void runCheck()} type="button">
                  重新检查
                </button>
              </>
            )}
            {state.kind === "downloading" &&
              (state.percent === null
                ? `正在下载 ${state.latest}…`
                : `正在下载 ${state.latest}… ${state.percent}%`)}
            {state.kind === "installing" && "安装完成，可重新打开应用"}
            {state.kind === "available" && (
              <>
                发现新版本 {state.latest}
                {state.installable ? (
                  <button
                    className="about-link inline"
                    onClick={() => void runInstall(state.latest)}
                    type="button"
                  >
                    立即更新
                  </button>
                ) : (
                  <>
                    <button
                      className="about-link inline"
                      onClick={() => openExternal(state.url, onNotify)}
                      type="button"
                    >
                      前往下载 <IconExternal size={11} />
                    </button>
                    {/* 回退通道拿不到安装句柄，但网络抖动可能已经恢复，
                        给一个直接重试应用内更新的入口 */}
                    <button
                      className="about-link inline"
                      onClick={() => void runRetryNative(state.latest, state.url)}
                      type="button"
                    >
                      重试应用内更新
                    </button>
                  </>
                )}
              </>
            )}
          </span>
          <span className="spacer" />
          <button
            className="tool-btn"
            onClick={() => void runCheck()}
            disabled={state.kind === "checking" || state.kind === "downloading"}
            title="检查是否有新版本"
            type="button"
          >
            <IconRefresh size={12} />
            检查更新
          </button>
          <button className="tool-btn primary" onClick={requestClose} type="button">
            关闭
          </button>
        </div>
      </div>
    </>
  );
}
