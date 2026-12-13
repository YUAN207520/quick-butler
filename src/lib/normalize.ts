import {
  MAX_MULTI_ITEMS,
  groupCapacity,
  isPlaceholder,
  type AppConfig,
  type ShortcutButton,
  type ShortcutGroup,
} from "../types/config";
import { makeId } from "./id";

/**
 * 把配置收敛到合法范围：
 * - 按钮数量截断到分组容量（超出容量的按钮会被网格溢出隐藏，永久不可见）
 * - 分组 id / 按钮 id 去重（重复 id 会导致 React key 冲突与操作错位）
 * - 超级按钮成员数截断到 MAX_MULTI_ITEMS（点击时会并发打开全部成员，
 *   外部导入的配置可能远超上限，必须在此兜底）
 *
 * 无任何改动时返回原对象：调用方可用引用比较判断「是否需要落盘」，
 * 同时避免无谓的新引用触发下游重渲染。
 *
 * 单独成模块而非放在 persist.ts：persist 依赖 Tauri invoke，
 * 纯函数抽离后可在 Node 环境下直接单测。
 */
export function normalizeConfig(config: AppConfig): AppConfig {
  const groupIds = new Set<string>();
  const buttonIds = new Set<string>();
  let changed = false;

  const groups: ShortcutGroup[] = config.groups.map((group) => {
    let gid = group.id;
    if (groupIds.has(gid)) {
      gid = makeId("group");
      changed = true;
    }
    groupIds.add(gid);

    const capacity = groupCapacity(group);
    // 超容量时优先保留真实按钮，其次才是占位符，避免被占位符挤掉用户数据
    let kept = group.buttons;
    if (kept.length > capacity) {
      const real = kept.filter((b) => !isPlaceholder(b));
      const pads = kept.filter((b) => isPlaceholder(b));
      kept = [...real, ...pads].slice(0, capacity);
      changed = true;
    }

    // 单个分组内部是否有改动：map 总会返回新数组，
    // 必须用独立标记判断，才能真正做到「无改动返回原引用」
    let groupChanged = false;
    const buttons: ShortcutButton[] = kept.map((button) => {
      const normalized =
        button.items.length > MAX_MULTI_ITEMS
          ? { ...button, items: button.items.slice(0, MAX_MULTI_ITEMS) }
          : button;
      if (normalized !== button) {
        groupChanged = true;
        changed = true;
      }

      if (!buttonIds.has(normalized.id)) {
        buttonIds.add(normalized.id);
        return normalized;
      }
      const bid = makeId("btn");
      buttonIds.add(bid);
      groupChanged = true;
      changed = true;
      return { ...normalized, id: bid };
    });

    // kept !== group.buttons 说明发生了容量截断
    const trimmed = kept !== group.buttons;
    if (!groupChanged && !trimmed && gid === group.id) return group;
    return { ...group, id: gid, buttons };
  });

  if (!changed) return config;
  return { ...config, groups };
}
