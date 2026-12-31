import {
  MAX_MULTI_GAP_MS,
  MAX_MULTI_ITEMS,
  MAX_WORK_DIR_LEN,
  MAX_TARGET_LEN,
  MAX_ARG_LEN,
  MAX_ARGS,
  TARGET_KIND_LABEL,
  type MultiItem,
  type SingleKind,
} from "../types/config";
import { KIND_ICON, IconFolderOpen, IconPlus, IconTrash } from "./Icons";
import { parseArgs, formatArgs } from "../lib/args";
import { makeId } from "../lib/id";

/** 超级按钮成员允许的四种单目标类型 */
export const SINGLE_KINDS: SingleKind[] = ["url", "dir", "file", "app"];

/** 编辑中的成员目标：argsText 用于输入框回显，保存时解析为 args */
export interface ItemDraft extends MultiItem {
  argsText: string;
  /**
   * 列表渲染用的稳定标识（不参与保存）。
   * 用数组下标作 key 时，删除中间一项会让后续行的 React 状态错位，
   * 导致输入框内容与目标对应不上。
   */
  uid: string;
}

export const toDraft = (it: MultiItem): ItemDraft => ({
  ...it,
  argsText: formatArgs(it.args ?? []),
  uid: makeId("item"),
});

export const fromDraft = (d: Omit<ItemDraft, "uid">): MultiItem => ({
  kind: d.kind,
  target: d.target.trim(),
  args: d.kind === "app" ? parseArgs(d.argsText) : [],
  workDir: d.kind === "app" ? d.workDir?.trim() || undefined : undefined,
});

/** 新建一行的默认草稿：网页类型、空目标 */
export const newItemDraft = (): ItemDraft => ({
  kind: "url",
  target: "",
  args: [],
  argsText: "",
  workDir: undefined,
  uid: makeId("item"),
});

const PLACEHOLDER: Record<SingleKind, string> = {
  url: "https://example.com",
  dir: "D:\\Projects",
  file: "C:\\path\\to\\file.xlsx",
  app: "C:\\Program Files\\App\\app.exe",
};

interface Props {
  items: ItemDraft[];
  onChange: (updater: (prev: ItemDraft[]) => ItemDraft[]) => void;
  /** 为某一行弹出与类型匹配的选择框；用 uid 定位，避免异步返回时行号已错位 */
  onPickItem: (uid: string) => void;
  /** 成员之间的启动间隔（毫秒），0 表示同时启动 */
  gapMs: number;
  onGapChange: (gapMs: number) => void;
}

/** 超级按钮的成员目标编辑器：每行可独立选择类型、目标、启动参数。 */
export function SuperItemsEditor({ items, onChange, onPickItem, gapMs, onGapChange }: Props) {
  const updateAt = (index: number, patch: Partial<ItemDraft>) =>
    onChange((prev) => prev.map((p, idx) => (idx === index ? { ...p, ...patch } : p)));

  return (
    <div className="field">
      <span className="field-label">超级目标（可添加多个，点击时全部打开）</span>
      <span className="field-hint">
        每个目标可以是网页、目录、文件或应用，允许混合。启动时并发打开，互不影响。
      </span>
      <div className="multi-list">
        {items.map((it, i) => (
          <div className="multi-item" key={it.uid}>
            <div className="multi-item-head">
              <span className="multi-item-index">{i + 1}</span>
              <div className="multi-kind-picker">
                {SINGLE_KINDS.map((k) => {
                  // 每个选项必须用自己类型的图标，否则四项都显示当前类型的图标
                  const KindIcon = KIND_ICON[k];
                  return (
                    <button
                      key={k}
                      type="button"
                      className={`multi-kind${it.kind === k ? " active" : ""}`}
                      title={TARGET_KIND_LABEL[k]}
                      onClick={() => updateAt(i, { kind: k })}
                    >
                      <KindIcon size={13} />
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                className="multi-item-del"
                title="移除该目标"
                onClick={() => onChange((prev) => prev.filter((_, idx) => idx !== i))}
              >
                <IconTrash size={12} />
              </button>
            </div>
            <div className="multi-item-target">
              <input
                className="input"
                value={it.target}
                spellCheck={false}
                // 与主编辑器一致：maxLength 是字符数，按字节校验在保存前统一执行
                maxLength={MAX_TARGET_LEN * 2}
                placeholder={PLACEHOLDER[it.kind]}
                onChange={(e) => updateAt(i, { target: e.target.value })}
              />
              <button
                type="button"
                className="multi-item-pick"
                title={it.kind === "url" ? "网页链接无需浏览" : "浏览选择"}
                disabled={it.kind === "url"}
                onClick={() => onPickItem(it.uid)}
              >
                <IconFolderOpen size={12} />
              </button>
            </div>
            {it.kind === "app" && (
              <>
                <input
                  className="input multi-item-sub"
                  value={it.argsText}
                  spellCheck={false}
                  maxLength={MAX_ARG_LEN * MAX_ARGS}
                  placeholder="启动参数（可选），空格分隔"
                  onChange={(e) => updateAt(i, { argsText: e.target.value })}
                />
                {/* 工作目录会参与启动与校验，必须可见可改：
                    否则从旧配置带来的值用户既看不见也没法清掉 */}
                <input
                  className="input multi-item-sub"
                  value={it.workDir ?? ""}
                  spellCheck={false}
                  maxLength={MAX_WORK_DIR_LEN}
                  placeholder="工作目录（可选）"
                  onChange={(e) => updateAt(i, { workDir: e.target.value || undefined })}
                />
              </>
            )}
          </div>
        ))}
      </div>
      <button
        type="button"
        className="tool-btn multi-add"
        disabled={items.length >= MAX_MULTI_ITEMS}
        title={
          items.length >= MAX_MULTI_ITEMS
            ? `最多添加 ${MAX_MULTI_ITEMS} 个目标（同时打开过多会拖慢系统）`
            : undefined
        }
        onClick={() => onChange((prev) => [...prev, newItemDraft()])}
      >
        <IconPlus size={12} />
        {items.length >= MAX_MULTI_ITEMS ? `已达上限（${MAX_MULTI_ITEMS} 个）` : "添加一个目标"}
      </button>

      {/* 启动间隔：同时拉起多个程序会互相抢 IO，按序错开更稳 */}
      <label className="field multi-gap">
        <span className="field-label">启动间隔（毫秒）</span>
        <div className="multi-gap-row">
          <input
            className="input"
            type="number"
            min={0}
            max={MAX_MULTI_GAP_MS}
            step={500}
            value={gapMs}
            onChange={(e) => {
              const n = Number.parseInt(e.target.value, 10);
              // 输入框清空时按 0 处理，避免保存出 NaN 让 zod 拒绝整份配置
              onGapChange(Number.isFinite(n) ? Math.min(MAX_MULTI_GAP_MS, Math.max(0, n)) : 0);
            }}
          />
          <span className="field-hint">
            {gapMs > 0 ? `按顺序启动，每个间隔 ${gapMs} 毫秒` : "0 表示同时启动（默认）"}
          </span>
        </div>
      </label>
    </div>
  );
}
