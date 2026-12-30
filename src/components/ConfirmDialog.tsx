import { useEffect } from "react";
import { create } from "zustand";
import { IconClose } from "./Icons";
import { useFocusTrap } from "../hooks/useFocusTrap";

interface ConfirmState {
  open: boolean;
  message: string;
  detail?: string;
  resolve: ((ok: boolean) => void) | null;
}

const useConfirmStore = create<ConfirmState>(() => ({
  open: false,
  message: "",
  resolve: null,
}));

/** 结束当前对话框：先清状态再兑现 Promise，避免重入时拿到旧 resolve。 */
function finish(ok: boolean) {
  const r = useConfirmStore.getState().resolve;
  useConfirmStore.setState({ open: false, resolve: null });
  r?.(ok);
}

/**
 * 自绘确认对话框。Tauri WebView2 中原生 confirm 不可靠（
 * 返回值恒为 true），因此统一走此实现。
 */
export function confirmDialog(message: string, detail?: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    // 若已有对话框未关闭，先以「取消」结束上一次等待，避免其 Promise 永久挂起
    useConfirmStore.getState().resolve?.(false);
    useConfirmStore.setState({ open: true, message, detail, resolve });
  });
}

/** 是否有确认框正在显示（供全局 Escape 处理避让） */
export const isConfirmOpen = () => useConfirmStore.getState().open;

export function ConfirmDialog() {
  const open = useConfirmStore((s) => s.open);
  const message = useConfirmStore((s) => s.message);
  const detail = useConfirmStore((s) => s.detail);
  // 确认框通常是抽屉里的二次确认：抽屉的 trap 仍在生效，
  // trap 栈保证只有最上层的确认框拦截 Tab，否则焦点会被拉回被遮挡的抽屉
  const trapRef = useFocusTrap<HTMLDivElement>(open);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // 中文输入法组合期间 Escape 用于取消候选词，不应关闭确认框
      if (e.isComposing) return;
      // Enter 交给按钮原生行为：全局拦截会与「取消」按钮的激活顺序冲突
      if (e.key === "Escape") finish(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;

  return (
    <>
      <div className="confirm-backdrop" onClick={() => finish(false)} />
      <div ref={trapRef} className="confirm-dialog" role="alertdialog" aria-modal="true">
        <div className="confirm-header">
          <span className="confirm-title">请确认</span>
          <button
            className="drawer-close"
            onClick={() => finish(false)}
            title="关闭"
            aria-label="关闭"
          >
            <IconClose size={13} />
          </button>
        </div>
        <div className="confirm-body">
          <p className="confirm-message">{message}</p>
          {detail && <p className="confirm-detail">{detail}</p>}
        </div>
        <div className="confirm-footer">
          {/* 默认焦点落在「取消」上：确认框只用于删除/丢弃修改等不可逆操作，
              误按 Enter 不应该直接执行 */}
          <button className="tool-btn" onClick={() => finish(false)} autoFocus>
            取消
          </button>
          <button className="tool-btn primary" onClick={() => finish(true)}>
            确定
          </button>
        </div>
      </div>
    </>
  );
}
