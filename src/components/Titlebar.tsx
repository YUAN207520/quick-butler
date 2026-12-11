import { useCallback, useEffect, useMemo, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useConfigStore } from "../store/configStore";
import {
  IconClose,
  IconMinus,
  IconRestore,
  IconSquare,
} from "./Icons";

/** 自定义标题栏：可拖拽移动、双击最大化、右侧窗口控制按钮。 */
export function Titlebar() {
  const [maximized, setMaximized] = useState(false);
  const win = useMemo(() => getCurrentWindow(), []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    win.isMaximized().then(setMaximized).catch(() => {});
    win
      .onResized(() => {
        win.isMaximized().then(setMaximized).catch(() => {});
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, [win]);

  const onMinimize = () => void win.minimize();
  const onToggleMaximize = () => void win.toggleMaximize();
  // 关闭前先把待写入的配置落盘，避免防抖窗口内关闭丢数据（失败也照常关闭）
  const onClose = useCallback(async () => {
    try {
      await useConfigStore.getState().flushPendingSave();
    } catch {
      // 忽略保存错误，不阻塞关闭
    }
    void win.close();
  }, [win]);
  const onDoubleClick = () => void win.toggleMaximize();

  return (
    <header className="titlebar">
      <div
        className="titlebar-drag"
        data-tauri-drag-region
        onDoubleClick={onDoubleClick}
      >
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