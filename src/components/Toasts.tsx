import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconAlert, IconCheckCircle, IconGrid } from "./Icons";

export interface ToastItem {
  id: number;
  kind: "success" | "error" | "info";
  text: string;
}

export function ToastStack({ items }: { items: ToastItem[] }) {
  return (
    <div className="toast-layer">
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
          <span>{t.text}</span>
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

  // 组件卸载时清理所有计时器，避免长期运行下的定时器泄漏
  const timerApi = useMemo(
    () => ({
      set(id: number, fn: () => void, ms: number) {
        timersRef.current.set(id, setTimeout(fn, ms));
      },
    }),
    [],
  );

  const push = useCallback(
    (kind: ToastItem["kind"], text: string) => {
      const id = idRef.current++;
      setItems((prev) => [...prev.slice(-3), { id, kind, text }]);
      timerApi.set(
        id,
        () => {
          timersRef.current.delete(id);
          setItems((prev) => prev.filter((x) => x.id !== id));
        },
        kind === "error" ? 5200 : 3000,
      );
    },
    [timerApi],
  );

const callbacks = useMemo(
    () => ({
      notify: push,
      success: (text: string) => push("success", text),
      error: (text: string) => push("error", text),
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