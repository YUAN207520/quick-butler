import { useCallback, useEffect, useMemo, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useConfigStore } from "../store/configStore";
import { confirmDialog } from "./ConfirmDialog";
import { IconClose, IconMinus, IconRestore, IconSquare } from "./Icons";

/** 自定义标题栏：可拖拽移动、双击最大化、右侧窗口控制按钮。 */
export function Titlebar() {
  const [maximized, setMaximized] = useState(false);
  const win = useMemo(() => getCurrentWindow(), []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    // 窗口透明 + CSS 圆角：最大化时贴满屏幕，去掉圆角避免四角露桌面
    const sync = (v: boolean) => {
      setMaximized(v);
      document.body.classList.toggle("maximized", v);
    };
    win
      .isMaximized()
      .then(sync)
      .catch(() => {});
    win
      .onResized(() => {
        win
          .isMaximized()
          .then(sync)
          .catch(() => {});
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
      document.body.classList.remove("maximized");
    };
  }, [win]);

  const onMinimize = () => void win.minimize();
  const onToggleMaximize = () => void win.toggleMaximize();
  // 关闭前先把待写入的配置落盘，避免防抖窗口内关闭丢数据。
  // 落盘失败时明确告知用户，避免以为已保存而关窗丢数据。
  const onClose = useCallback(async () => {
    let failed: boolean;
    try {
      await useConfigStore.getState().flushPendingSave();
      failed = useConfigStore.getState().saveState === "error";
    } catch {
      failed = true;
    }
    if (failed) {
      const proceed = await confirmDialog(
        "配置尚未保存成功",
        "关闭后本次修改可能丢失。是否仍要关闭？",
      );
      if (!proceed) return;
    }
    void win.close();
  }, [win]);

  return (
    <header className="titlebar">
      {/* 双击最大化由 data-tauri-drag-region 内置处理；
          再绑 onDoubleClick 会与内置行为叠加成两次 toggle，等于失效 */}
      <div className="titlebar-drag" data-tauri-drag-region>
        <div className="titlebar-logo">快</div>
        <span className="titlebar-title">快捷管家</span>
      </div>
      <div className="titlebar-controls">
        <button className="win-btn" onClick={onMinimize} title="最小化">
          <IconMinus />
        </button>
        <button
          className="win-btn"
          onClick={onToggleMaximize}
          title={maximized ? "向下还原" : "最大化"}
        >
          {maximized ? <IconRestore /> : <IconSquare />}
        </button>
        <button className="win-btn close" onClick={onClose} title="关闭">
          <IconClose />
        </button>
      </div>
    </header>
  );
}
