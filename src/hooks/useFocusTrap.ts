import { useEffect, useMemo, useRef } from "react";

/** 可聚焦元素的选择器：与浏览器原生 Tab 顺序大致一致 */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * 当前生效的 trap 栈。
 *
 * 抽屉里可能再弹出确认框，此时两者都是模态的。若两个 trap 都拦截 Tab，
 * 每次按键会被反复重定向（抽屉把焦点拉回自己，确认框再抢回来）。
 * 与 escStack 同一思路：只有栈顶的那个 trap 才真正拦截。
 */
const trapStack: symbol[] = [];

const isTopTrap = (id: symbol): boolean =>
  trapStack.length > 0 && trapStack[trapStack.length - 1] === id;

/**
 * 把键盘焦点圈在容器内（focus trap），并在卸载后归还给打开前的元素。
 *
 * 抽屉与对话框都标了 `aria-modal="true"`，但仅靠这个属性浏览器不会阻止
 * Tab 跑到背后的界面。焦点一旦逃逸，背后的搜索框、工具栏按钮都可被误操作，
 * 且 Escape 会同时触发背后组件的监听。
 *
 * @param active 是否启用。关闭时不解绑监听，只是不拦截。
 * @returns 挂到容器元素上的 ref
 */
export function useFocusTrap<T extends HTMLElement>(active: boolean) {
  const ref = useRef<T>(null);
  /**
   * 打开前的焦点元素：关闭后还回去，避免键盘用户位置丢失。
   *
   * 必须在渲染期记录：抽屉内的 autoFocus 输入框在 commit 阶段就会拿到焦点，
   * 早于任何 effect。若在 effect 里读 activeElement，读到的是抽屉自己的输入框，
   * 卸载时它已不存在，焦点只能落回 body。
   *
   * 用 useMemo 而不是「首次渲染写 ref」：ConfirmDialog 常驻挂载、
   * 用 active=open 控制，若只在首次渲染记录，记下的永远是 body，
   * 每次关闭确认框焦点都落回 body 而不是触发它的按钮。
   * useMemo 在 active 变化时重新取值，恰好覆盖这两种用法。
   */
  const restore = useMemo<HTMLElement | null>(() => {
    if (!active) return null;
    return document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const container = ref.current;
    if (!container) return;

    const owner = Symbol("focus-trap");
    trapStack.push(owner);

    const focusables = () =>
      Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => {
        // 排除 display:none / visibility:hidden 的项（条件渲染但保留占位的字段）。
        // 不用 offsetParent 判断：它依赖布局计算，在 jsdom 下恒为 null，
        // 会把所有元素都误判为隐藏。
        const style = window.getComputedStyle(el);
        return style.display !== "none" && style.visibility !== "hidden";
      });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      // 上层还有别的模态（如抽屉里弹出的确认框）时让位，避免互相抢焦点
      if (!isTopTrap(owner)) return;
      const list = focusables();
      if (list.length === 0) {
        // 容器内无可聚焦元素：阻止焦点逃到背后界面
        e.preventDefault();
        return;
      }
      const first = list[0]!;
      const last = list[list.length - 1]!;
      const current = document.activeElement;
      // 焦点当前不在容器内（刚打开或已逃逸）时，重新拉回边界
      if (!container.contains(current)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && current === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && current === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      const i = trapStack.lastIndexOf(owner);
      if (i >= 0) trapStack.splice(i, 1);
      // 只还给仍挂在文档上的元素：触发按钮可能已被删除
      if (restore && document.contains(restore)) restore.focus();
    };
  }, [active, restore]);

  return ref;
}
