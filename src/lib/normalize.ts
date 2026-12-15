import {
  DEFAULT_DESIGNER,
  GROUP_ROWS,
  MAX_BUTTON_LABEL_LEN,
  MAX_BUTTON_NOTE_LEN,
  MAX_DESIGNER_LEN,
  MAX_GROUP_TITLE_LEN,
  MAX_MULTI_GAP_MS,
  MAX_MULTI_ITEMS,
  isPlaceholder,
  type AppConfig,
  type ShortcutButton,
  type ShortcutGroup,
} from "../types/config";
import { makeId } from "./id";
import { clampArgsForLaunch, clampTarget, clampWorkDir } from "./args";

/**
 * 把配置收敛到合法范围：
 * - 按钮数量截断到分组容量（超出容量的按钮会被网格溢出隐藏，永久不可见）
 * - 分组 id / 按钮 id 去重（重复 id 会导致 React key 冲突与操作错位）
 * - 超级按钮成员数截断到 MAX_MULTI_ITEMS（点击时会并发打开全部成员，
 *   外部导入的配置可能远超上限，必须在此兜底）
 * - 文本字段长度与空值收敛（schema 只做类型校验，长度限制在此统一执行）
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

  // 署名：空值回填默认，超长截断（与界面输入上限一致）
  let designer = config.designer;
  const trimmedDesigner = designer.trim();
  const nextDesigner = (trimmedDesigner || DEFAULT_DESIGNER).slice(0, MAX_DESIGNER_LEN);
  if (nextDesigner !== designer) {
    designer = nextDesigner;
    changed = true;
  }

  const groups: ShortcutGroup[] = config.groups.map((group) => {
    let gid = group.id;
    if (groupIds.has(gid)) {
      gid = makeId("group");
      changed = true;
    }
    groupIds.add(gid);

    // 分组标题：空值给个兜底，超长截断；列数夹到 1~4
    const trimmedTitle = group.title.trim();
    const title = (trimmedTitle || "未命名分组").slice(0, MAX_GROUP_TITLE_LEN);
    const columns = Math.min(4, Math.max(1, group.columns));
    const metaChanged = title !== group.title || columns !== group.columns;
    if (metaChanged) changed = true;

    const capacity = columns * GROUP_ROWS;
    // 超容量时优先丢弃占位符，其次是真实按钮，且始终从尾部丢弃：
    // 不能把真实按钮整体前移重组，否则用户精心排列的网格位置会被静默打乱
    // （normalize 的改动会立即落盘，原布局不可恢复）。
    let kept = group.buttons;
    if (kept.length > capacity) {
      const drop = kept.length - capacity;
      const keep = kept.map(() => true);
      let remaining = drop;
      // 第一轮：从尾部丢占位
      for (let i = kept.length - 1; i >= 0 && remaining > 0; i--) {
        if (isPlaceholder(kept[i]!)) {
          keep[i] = false;
          remaining--;
        }
      }
      // 第二轮：占位不够丢时，才从尾部丢真实按钮
      for (let i = kept.length - 1; i >= 0 && remaining > 0; i--) {
        if (keep[i]) {
          keep[i] = false;
          remaining--;
        }
      }
      kept = kept.filter((_, i) => keep[i]);
      changed = true;
    }

    // 单个分组内部是否有改动：map 总会返回新数组，
    // 必须用独立标记判断，才能真正做到「无改动返回原引用」
    let groupChanged = false;
    const buttons: ShortcutButton[] = kept.map((button) => {
      let normalized: ShortcutButton =
        button.items.length > MAX_MULTI_ITEMS
          ? { ...button, items: button.items.slice(0, MAX_MULTI_ITEMS) }
          : button;
      // 启动间隔钳到合法范围：导入的配置可能给出负数或极大值，
      // 前者会让 setTimeout 立即触发（等于并发），后者会让按钮像卡死。
      const gap = Math.min(MAX_MULTI_GAP_MS, Math.max(0, Math.round(normalized.launchGapMs ?? 0)));
      if (gap !== normalized.launchGapMs) {
        normalized = { ...normalized, launchGapMs: gap };
      }
      // 启动参数/工作目录超限会让后端在启动时直接拒绝，界面却显示「已保存」。
      // 外部导入的配置可能远超上限，与成员数一样在此兜底收敛。
      const args = clampArgsForLaunch(normalized.args);
      const workDir =
        normalized.workDir === undefined ? undefined : clampWorkDir(normalized.workDir);
      // 目标串同样要收敛：超长目标会让后端在启动时拒绝，
      // 而界面仍显示正常，用户只能看到「点击后报错」。
      const target = clampTarget(normalized.target);
      const itemsChanged = normalized.items.some((it) => {
        const itArgs = clampArgsForLaunch(it.args);
        const itWorkDir = it.workDir === undefined ? undefined : clampWorkDir(it.workDir);
        return (
          itArgs !== it.args || itWorkDir !== it.workDir || clampTarget(it.target) !== it.target
        );
      });
      if (itemsChanged) {
        normalized = {
          ...normalized,
          items: normalized.items.map((it) => {
            const itArgs = clampArgsForLaunch(it.args);
            const itWorkDir = it.workDir === undefined ? undefined : clampWorkDir(it.workDir);
            const itTarget = clampTarget(it.target);
            if (itArgs === it.args && itWorkDir === it.workDir && itTarget === it.target) return it;
            return { ...it, target: itTarget, args: itArgs, workDir: itWorkDir };
          }),
        };
      }
      if (
        args !== normalized.args ||
        workDir !== normalized.workDir ||
        target !== normalized.target
      ) {
        normalized = { ...normalized, target, args, workDir };
      }
      // 文本字段：label 空值回填、超长截断；note 超长截断。
      // schema 只校验类型，长度与空值在此统一兜底，避免个别畸形字段
      // 让整份配置在加载阶段被 safeParse 拒绝（那等于丢掉用户全部按钮）。
      const trimmedLabel = normalized.label.trim();
      const label = (trimmedLabel || "未命名按钮").slice(0, MAX_BUTTON_LABEL_LEN);
      const note =
        normalized.note === undefined
          ? undefined
          : normalized.note.slice(0, MAX_BUTTON_NOTE_LEN) || undefined;
      if (label !== normalized.label || note !== normalized.note) {
        normalized = { ...normalized, label, note };
      }
      // 超级按钮的配色是固定语义（九彩代表「一次打开多个」），
      // 用户不可更改。导入的文件或旧配置可能写成别的值，在此强制收敛。
      if (normalized.kind === "multi" && normalized.accent !== "rainbow") {
        normalized = { ...normalized, accent: "rainbow" };
      }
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
    if (!groupChanged && !trimmed && !metaChanged && gid === group.id) return group;
    return { ...group, id: gid, title, columns, buttons };
  });

  if (!changed) return config;
  return { ...config, designer, groups };
}
