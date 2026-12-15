import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconAlert, IconCheckCircle, IconGrid } from "./Icons";

/** 提示上的可选操作按钮（如启动失败后的「去编辑」）。 */
export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: number;
  kind: "success" | "error" | "info";
  text: string;
  /** 需要用户跟进的提示可附带操作，点击后执行并立即关闭本条 */
  action?: ToastAction;
}

/** 单条提示的显示时长：1.5 秒足够读完短提示，避免遮挡界面 */
const TOAST_DURATION_MS = 1500;

/** 带操作按钮的提示要给用户留出反应时间，否则还没摸到就消失了 */
const TOAST_ACTION_DURATION_MS = 6000;

export function ToastStack({ items }: { items: ToastItem[] }) {
  return (
    // role=status + aria-live=polite：屏幕阅读器会播报操作结果（已复制/保存失败等）。
    // 提示本身是短暂的状态反馈，不应抢走当前焦点，因此用 polite 而非 assertive。
    <div className="toast-layer" role="status" aria-live="polite" aria-atomic="true">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span className="toast-icon">
            {t.kind === "success" ? (
              <IconCheckCircle />
            ) : t.kind === "error" ? (
              <IconAlert />
            ) : (
              <IconGrid />
            )}
          </span>
          <span className="toast-text">{t.text}</span>
          {t.action && (
            <button className="toast-action" type="button" onClick={() => t.action?.onClick()}>
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** 简易 toast 队列管理。回调使用稳定引用，避免触达全树重渲染。 */
export function useToasts() {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  /** 递增 id，避免 Date.now()+random 在同一毫秒内碰撞导致误删其他 toast */
  const idRef = useRef(1);

  /** 移除指定提示并清理其计时器 */
  const dismiss = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setItems((prev) => prev.filter((x) => x.id !== id));
  }, []);

  // 清理所有计时器，避免长期运行下的定时器泄漏
  const push = useCallback(
    (kind: ToastItem["kind"], text: string, action?: ToastAction) => {
      const id = idRef.current++;
      // 操作按钮点击后先关掉提示，再执行回调：避免用户看到已失效的旧提示
      const wrapped = action
        ? {
            label: action.label,
            onClick: () => {
              dismiss(id);
              action.onClick();
            },
          }
        : undefined;
      // 只保留最新一条：连续操作时不应堆叠出多条提示
      setItems([{ id, kind, text, action: wrapped }]);
      // 清理上一条的计时器，改为从新提示开始重新计时
      timersRef.current.forEach((t) => clearTimeout(t));
      timersRef.current.clear();
      const timer = setTimeout(
        () => {
          timersRef.current.delete(id);
          setItems((prev) => prev.filter((x) => x.id !== id));
        },
        wrapped ? TOAST_ACTION_DURATION_MS : TOAST_DURATION_MS,
      );
      timersRef.current.set(id, timer);
    },
    [dismiss],
  );

  const callbacks = useMemo(
    () => ({
      notify: push,
      success: (text: string) => push("success", text),
      error: (text: string, action?: ToastAction) => push("error", text, action),
      info: (text: string) => push("info", text),
    }),
    [push],
  );

  // 卸载时清理未触发的计时器
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, []);

  return useMemo(() => ({ items, ...callbacks }), [items, callbacks]);
}
