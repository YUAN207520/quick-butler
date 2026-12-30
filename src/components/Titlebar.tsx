import { useCallback, useEffect, useMemo, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { requestCloseWindow } from "../lib/closeGuard";
import { IconClose, IconMinus, IconRestore, IconSquare } from "./Icons";

/** 自定义标题栏：可拖拽移动、双击最大化、右侧窗口控制按钮。 */
export function Titlebar() {
  const [maximized, setMaximized] = useState(false);
  const win = useMemo(() => getCurrentWindow(), []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    // cleanup 可能先于 onResized 的 Promise 落地（StrictMode 下挂载/卸载会成对执行），
    // 那时 unlisten 还是 undefined，直接 return 会让监听永远注销不掉
    let disposed = false;
    // 窗口透明 + CSS 圆角：最大化时贴满屏幕，去掉圆角避免四角露桌面
    const sync = (v: boolean) => {
      // 卸载后的异步回调不能再动 body 的 class，否则会把 cleanup 撤掉的
      // 「最大化」样式重新贴回去
      if (disposed) return;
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
        if (disposed) {
          // 订阅已经晚于卸载，立刻注销，否则会残留
          fn();
          return;
        }
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
      document.body.classList.remove("maximized");
    };
  }, [win]);

  const onMinimize = () => void win.minimize();
  const onToggleMaximize = () => void win.toggleMaximize();
  // 关闭走统一守卫（src/lib/closeGuard.ts）：先 flush 待写入配置，
  // 失败时弹确认，全部关闭入口（含 Alt+F4）共用同一套逻辑。
  const onClose = useCallback(() => {
    void requestCloseWindow();
  }, []);

  return (
    <header className="titlebar">
      {/* 双击最大化由 data-tauri-drag-region 内置处理；
          再绑 onDoubleClick 会与内置行为叠加成两次 toggle，等于失效。
          必须是 deep：裸属性只对直接点中该元素生效（Tauri drag.js 里
          `attr === '' || attr === 'true'` 时要求 el === composedPath[0]），
          而 logo 与标题是它的子元素，不加 deep 会在它们上面拖不动窗口 */}
      <div className="titlebar-drag" data-tauri-drag-region="deep">
        <div className="titlebar-logo">快</div>
        <span className="titlebar-title">快捷管家</span>
      </div>
      <div className="titlebar-controls">
        <button className="win-btn" onClick={onMinimize} title="最小化" aria-label="最小化">
          <IconMinus />
        </button>
        <button
          className="win-btn"
          onClick={onToggleMaximize}
          title={maximized ? "向下还原" : "最大化"}
          aria-label={maximized ? "向下还原" : "最大化"}
        >
          {maximized ? <IconRestore /> : <IconSquare />}
        </button>
        <button className="win-btn close" onClick={onClose} title="关闭" aria-label="关闭">
          <IconClose />
        </button>
      </div>
    </header>
  );
}
