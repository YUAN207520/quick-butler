import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { create } from "zustand";
import { IconCopy, IconEdit, IconPaste, IconPlus, IconTrash } from "./Icons";

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

interface MenuState {
  open: boolean;
  x: number;
  y: number;
  items: ContextMenuItem[];
  show: (x: number, y: number, items: ContextMenuItem[]) => void;
  hide: () => void;
}

export const useContextMenu = create<MenuState>((set) => ({
  open: false,
  x: 0,
  y: 0,
  items: [],
  show: (x, y, items) => set({ open: true, x, y, items }),
  hide: () => set({ open: false, items: [] }),
}));

/** 打开一个自定义右键菜单。 */
export const openContextMenu = (x: number, y: number, items: ContextMenuItem[]) =>
  useContextMenu.getState().show(x, y, items);

export function ContextMenuHost() {
  const { open, x, y, items } = useContextMenu();
  const hide = useContextMenu((s) => s.hide);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  /**
   * 选中菜单项时不还原焦点：被打开的抽屉自带 autoFocus，
   * 而 React 在 commit 的 mutation 阶段就处理了它，早于本组件的
   * passive effect cleanup，还原会把焦点从抽屉输入框抢回原位置。
   */
  const skipRestoreRef = useRef(false);

  useLayoutEffect(() => {
    if (!open || !ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const pad = 6;
    // 四个方向都要夹取：仅限制右下时，贴左上角打开会溢出视口
    setPos({
      x: Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad)),
      y: Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad)),
    });
  }, [open, x, y, items]);

  useEffect(() => {
    if (!open) return;
    const close = () => hide();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };
    // 记录打开前的焦点元素：菜单关闭（Escape / 点外部 / 选中）后要还回去，
    // 否则焦点落到 body，键盘用户失去当前位置
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    // 打开后把焦点移入菜单，键盘用户可直接上下选择
    ref.current?.querySelector<HTMLButtonElement>(".context-menu-item:not(:disabled)")?.focus();
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      // 元素可能已随列表更新被移除，先确认它还在文档里；
      // 选中菜单项时不还原（见 skipRestoreRef 的说明）
      if (!skipRestoreRef.current && prevFocus && document.contains(prevFocus)) {
        prevFocus.focus();
      }
      skipRestoreRef.current = false;
    };
  }, [open, hide]);

  if (!open) return null;

  /** 上下键在菜单项间移动焦点，Home/End 跳到首尾。 */
  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // 菜单不是焦点陷阱：Tab 直接关闭菜单并把焦点交还给页面，
    // 否则焦点会跑到背后被菜单遮挡的界面上，键盘用户看不到当前位置。
    if (e.key === "Tab") {
      e.preventDefault();
      hide();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const nodes = Array.from(
      ref.current?.querySelectorAll<HTMLButtonElement>(".context-menu-item:not(:disabled)") ?? [],
    );
    if (nodes.length === 0) return;
    const idx = nodes.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? nodes.length - 1
          : e.key === "ArrowDown"
            ? (idx + 1) % nodes.length
            : (idx <= 0 ? nodes.length : idx) - 1;
    nodes[next]?.focus();
  };

  return (
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      style={{ left: pos.x, top: pos.y }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={onMenuKeyDown}
    >
      {items.map((item) => (
        <button
          key={item.id}
          role="menuitem"
          className={`context-menu-item${item.danger ? " danger" : ""}`}
          disabled={item.disabled}
          onClick={() => {
            // 选中项可能打开新界面（如编辑抽屉），焦点交给它，不要退回原处
            skipRestoreRef.current = true;
            hide();
            item.onSelect();
          }}
        >
          <span className="context-menu-icon">{item.icon}</span>
          <span className="context-menu-label">{item.label}</span>
        </button>
      ))}
    </div>
  );
}

/** 常用图标打包，供调用方简化书写。 */
export const CONTEXT_ICONS = {
  edit: <IconEdit size={12} />,
  copy: <IconCopy size={12} />,
  paste: <IconPaste size={12} />,
  delete: <IconTrash size={12} />,
  add: <IconPlus size={12} />,
};
