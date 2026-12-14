/**
 * 全局 Escape 归属仲裁。
 *
 * 多个对话框各自监听 window keydown 时，`stopPropagation` 无法阻止
 * 同一 target（window）上的其他监听器，会一次关掉多个对话框。
 * 这里用「栈」记录当前打开的对话框，只有栈顶那个才响应 Escape。
 *
 * 用法：对话框挂载时 push，卸载时 remove，按 Escape 时只处理
 * `isTop(owner)` 为 true 的那一个。
 */

const stack: symbol[] = [];

/** 注册一个对话框，返回其归属标识 */
export function pushEscOwner(): symbol {
  const id = Symbol("esc-owner");
  stack.push(id);
  return id;
}

/** 注销对话框 */
export function removeEscOwner(id: symbol): void {
  const i = stack.lastIndexOf(id);
  if (i >= 0) stack.splice(i, 1);
}

/** 是否为当前最上层对话框 */
export const isTopEscOwner = (id: symbol): boolean =>
  stack.length > 0 && stack[stack.length - 1] === id;
