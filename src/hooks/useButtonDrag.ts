import { useCallback, useSyncExternalStore } from "react";

export interface DragPayload {
  groupId: string;
  buttonId: string;
  index: number;
}

export interface DropTarget {
  groupId: string;
  /** 插入位置索引；等于该分组按钮数量时表示追加到末尾 */
  index: number;
}

interface DragSnapshot {
  payload: DragPayload | null;
  draggingId: string | null;
  dropTarget: DropTarget | null;
}

/**
 * 拖拽源与落点可能位于不同的 GroupPanel 实例中，
 * 因此拖拽状态必须放在模块级共享，否则跨分组移动整体失效、
 * 且取消拖拽后目标面板的落点线会残留。
 */
let snapshot: DragSnapshot = { payload: null, draggingId: null, dropTarget: null };
const listeners = new Set<() => void>();
/** 缓存每个按钮的中心点，避免 dragover 每帧触发同步布局 */
const rectCache = new Map<string, number>();

// 窗口尺寸变化后所有缓存的中心点失效，清空让下次 dragover 重新测量
if (typeof window !== "undefined") {
  window.addEventListener("resize", () => rectCache.clear());
  // 滚动同样会让缓存的中心点整体偏移；scroll 不冒泡，用捕获阶段监听所有滚动容器
  window.addEventListener("scroll", () => rectCache.clear(), true);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function commit(patch: Partial<DragSnapshot>) {
  const next = { ...snapshot, ...patch };
  const sameDrop =
    next.dropTarget === snapshot.dropTarget ||
    (next.dropTarget !== null &&
      snapshot.dropTarget !== null &&
      next.dropTarget.groupId === snapshot.dropTarget.groupId &&
      next.dropTarget.index === snapshot.dropTarget.index);
  if (next.payload === snapshot.payload && next.draggingId === snapshot.draggingId && sameDrop) {
    return;
  }
  snapshot = next;
  listeners.forEach((l) => l());
}

/**
 * 原生 HTML5 拖拽实现：跨分组移动 + 组内排序。
 * payload 存于模块级快照，避免 dragstart 中 setState 造成的数据竞争。
 *
 * groupId 用于把订阅收窄到「与本分组相关」的部分：拖拽其他分组时，
 * 本面板读到的拖拽源与落点始终为 null，不会跟着重渲染。
 */
export function useButtonDrag(
  onMove: (from: DragPayload, to: DropTarget) => void,
  groupId: string,
) {
  // 只有拖拽源位于本分组时才返回 id；其余分组一律 null，
  // 这样落点跨分组变化不会连带重渲染无关面板
  const readDraggingId = useCallback(
    () => (snapshot.payload?.groupId === groupId ? snapshot.draggingId : null),
    [groupId],
  );
  const readDropTarget = useCallback(
    () => (snapshot.dropTarget?.groupId === groupId ? snapshot.dropTarget : null),
    [groupId],
  );
  const draggingId = useSyncExternalStore(subscribe, readDraggingId);
  const dropTarget = useSyncExternalStore(subscribe, readDropTarget);

  const startDrag = useCallback((e: React.DragEvent, payload: DragPayload) => {
    rectCache.clear();
    commit({ payload, draggingId: payload.buttonId, dropTarget: null });
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", payload.buttonId);
  }, []);

  const dragOverButton = useCallback((e: React.DragEvent, groupId: string, index: number) => {
    if (!snapshot.payload) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const el = e.currentTarget as HTMLElement;
    const key = `${groupId}:${index}`;
    let mid = rectCache.get(key);
    if (mid === undefined) {
      const rect = el.getBoundingClientRect();
      mid = rect.top + rect.height / 2;
      rectCache.set(key, mid);
    }
    commit({ dropTarget: { groupId, index: e.clientY > mid ? index + 1 : index } });
  }, []);

  const dropOnPanel = useCallback(
    (e: React.DragEvent, groupId: string, count: number) => {
      const from = snapshot.payload;
      if (!from) return;
      e.preventDefault();
      // 落点缓存可能来自别的分组（拖过另一面板但未落在任何格子上），
      // 此时应按当前面板的末尾追加处理，而不是套用别处的索引
      const cached = snapshot.dropTarget;
      const target = cached && cached.groupId === groupId ? cached : { groupId, index: count };
      // 同组内向后移动时，移除元素会让目标索引前移一位
      const adjusted =
        from.groupId === target.groupId && from.index < target.index
          ? { ...target, index: target.index - 1 }
          : target;
      commit({ payload: null, draggingId: null, dropTarget: null });
      onMove(from, adjusted);
    },
    [onMove],
  );

  const endDrag = useCallback(() => {
    commit({ payload: null, draggingId: null, dropTarget: null });
  }, []);

  return {
    startDrag,
    dragOverButton,
    dropOnPanel,
    endDrag,
    draggingId,
    dropTarget,
  };
}
