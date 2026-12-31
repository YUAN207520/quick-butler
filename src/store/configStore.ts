import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import {
  MAX_DESIGNER_LEN,
  MAX_GROUP_TITLE_LEN,
  MAX_MULTI_ITEMS,
  createPlaceholder,
  groupCapacity,
  isPlaceholder,
} from "../types/config";
import type { AppConfig, ShortcutButton } from "../types/config";
import { createDefaultConfig } from "../lib/defaults";
import { clampArgsForLaunch, clampTarget, clampWorkDir } from "../lib/args";
import { makeId } from "../lib/id";
import {
  loadConfig,
  readConfigCache,
  saveConfig,
  writeCacheRaw,
  writeConfigCache,
} from "../lib/persist";

export type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";

interface SearchState {
  query: string;
  setQuery: (q: string) => void;
}

export const useSearchStore = create<SearchState>((set) => ({
  query: "",
  setQuery: (query) => set({ query }),
}));

interface EditModeState {
  editing: boolean;
  toggle: () => void;
  setEditing: (v: boolean) => void;
  /** 正在编辑的按钮，null 表示未打开抽屉 */
  editingButtonId: string | null;
  editingGroupId: string | null;
  openButtonEditor: (groupId: string, buttonId: string) => void;
  closeEditor: () => void;
}

export const useEditStore = create<EditModeState>((set) => ({
  editing: false,
  toggle: () => set((s) => ({ editing: !s.editing })),
  setEditing: (v) => set({ editing: v }),
  editingButtonId: null,
  editingGroupId: null,
  openButtonEditor: (groupId, buttonId) =>
    set({ editingButtonId: buttonId, editingGroupId: groupId }),
  closeEditor: () => set({ editingButtonId: null, editingGroupId: null }),
}));

interface ConfigState {
  config: AppConfig;
  loaded: boolean;
  saveState: SaveState;
  /** 内部按钮剪贴板（右键复制/粘贴用） */
  clipboard: Omit<ShortcutButton, "id"> | null;
  init: () => Promise<void>;
  renameDesigner: (name: string) => void;
  /** 重命名分组标题（编辑模式下双击分组标签） */
  renameGroup: (groupId: string, title: string) => void;
  /** 新增按钮；slotId 指定回填某空白占位，否则回填第一个占位；无空位且已满时返回 false */
  addButton: (groupId: string, button: Omit<ShortcutButton, "id">, slotId?: string) => boolean;
  updateButton: (groupId: string, buttonId: string, patch: Partial<ShortcutButton>) => void;
  removeButton: (groupId: string, buttonId: string) => void;
  /** 把按钮内容复制到内部剪贴板 */
  copyButton: (groupId: string, buttonId: string) => boolean;
  /** 把内部剪贴板内容粘贴成新按钮 */
  pasteButton: (groupId: string, slotId?: string) => boolean;
  /**
   * 把按钮移动到目标格（按格子索引，而非插入位置）：
   * - 目标格为空位 → 按钮占据该格，源位置留空
   * - 目标格已有按钮 → 两者互换
   * - 其余按钮的位置一概不变
   * 目标分组无对应格子且已满时返回 false。
   */
  moveButton: (fromGroupId: string, buttonId: string, toGroupId: string, index: number) => boolean;
  setConfig: (config: AppConfig) => void;
  /** 立即落盘所有待写入改动（窗口关闭前调用）。返回是否保存成功。 */
  flushPendingSave: () => Promise<boolean>;
  /** 手动重试保存（界面上「保存失败 · 重试」按钮用） */
  retrySave: () => Promise<boolean>;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
/** 所有磁盘写入串行执行，避免并发 save_config 互相覆盖 */
let saveChain: Promise<void> = Promise.resolve();
/** 链上是否还有一次待写（多次变更合并成一次落盘） */
let pendingSave = false;
/** 正在进行的初始化。StrictMode 下 effect 会连续触发两次，
 *  仅靠 loaded 标志挡不住两次并发 loadConfig（第一次尚未完成时 loaded 仍是 false） */
let initPromise: Promise<void> | null = null;

export const useConfigStore = create<ConfigState>()(
  immer((set, get) => {
    /** 仅变更保存状态，不影响 config 引用，避免触发按钮重渲染 */
    const setSaveState = (next: SaveState) => {
      set((s) => {
        s.saveState = next;
      });
    };

    /** 变更后延迟合并保存，避免频繁写盘。 */
    const scheduleSave = () => {
      // 先标记「未保存」：即使随后写热备份时进程被杀，关闭流程也能识别有待写改动
      setSaveState("dirty");
      // 立即同步写一次 localStorage 热备份：即使进程在防抖窗口内被杀，下次启动也能恢复最新改动
      writeConfigCache(get().config);
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        void runSave();
      }, 400);
    };

    /**
     * 执行一次磁盘保存。所有写入串在一条 Promise 链上，
     * 避免两次 invoke 并发写同一文件导致互相覆盖。
     * 返回本次运行后是否仍处于失败状态：调用方（如关闭前 flush）
     * 需要据此判断落盘结果，不能一概当作成功。
     */
    const runSave = async (): Promise<boolean> => {
      pendingSave = true;
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      saveChain = saveChain
        .then(async () => {
          // 链上多次请求合并为一次：只写最新配置
          if (!pendingSave) return;
          pendingSave = false;
          setSaveState("saving");
          const target = get().config;
          const stamped = await saveConfig(target);
          // 让热备份与磁盘共用同一个时间戳，否则缓存永远比磁盘「新」，
          // 下次启动会白走一次「恢复较新缓存」的落盘分支。
          // 保存期间配置若已被改动（immer 会换新引用），说明缓存里已是更新的
          // 内容，此时回写会用旧快照覆盖掉它，必须跳过。
          if (get().config === target) writeCacheRaw(stamped);
          // 写入期间若又有新改动（pendingSave 被置位或已重排防抖），保持「未保存」
          setSaveState(pendingSave || saveTimer !== null ? "dirty" : "saved");
        })
        .catch((e) => {
          console.error("保存失败", e);
          setSaveState("error");
        });
      await saveChain;
      return get().saveState !== "error";
    };

    /** 立即保存待写入的改动（窗口关闭前调用）。返回是否保存成功。 */
    const flushPendingSave = async (): Promise<boolean> => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      const state = get().saveState;
      if (state === "dirty" || state === "error") {
        return await runSave();
      }
      // 没有待写改动，也要等正在进行的写入结束，避免关闭时截断
      await saveChain;
      return get().saveState !== "error";
    };

    return {
      config: readConfigCache() ?? createDefaultConfig(),
      loaded: false,
      saveState: "idle",
      clipboard: null,

      init: async () => {
        // StrictMode 下 effect 会执行两次，且在配置加载完成前可能重复触发。
        // loaded 只能挡住「已加载完」的重入，必须再复用同一个 in-flight promise：
        // 否则两次并发 loadConfig 会各自读写磁盘与缓存，产生重复写回。
        if (get().loaded) return;
        if (initPromise) return initPromise;
        initPromise = (async () => {
          try {
            const config = await loadConfig();
            set((s) => {
              s.config = config;
              s.loaded = true;
            });
          } catch (e) {
            // loadConfig 内部对磁盘/缓存都有兜底，走到这里说明是意料之外的错误。
            // 必须放行界面：否则 loaded 永远为 false，会一直停在「正在加载配置…」，
            // 且首帧显示窗口的调用可能永远等不到，用户看到的是一个空窗口。
            console.error("加载配置失败，使用默认配置继续", e);
            set((s) => {
              s.config = createDefaultConfig();
              s.loaded = true;
            });
          } finally {
            // 失败也要清空，允许后续重试；成功后 loaded 会挡住新的调用
            initPromise = null;
          }
        })();
        return initPromise;
      },

      renameDesigner: (name) => {
        const next = name.slice(0, MAX_DESIGNER_LEN);
        if (get().config.designer === next) return;
        set((s) => {
          s.config.designer = next;
        });
        scheduleSave();
      },

      renameGroup: (groupId, title) => {
        const next = title.trim().slice(0, MAX_GROUP_TITLE_LEN);
        if (!next) return;
        const current = get().config.groups.find((x) => x.id === groupId);
        if (!current || current.title === next) return;
        set((s) => {
          const g = s.config.groups.find((x) => x.id === groupId);
          if (g) g.title = next;
        });
        scheduleSave();
      },

      addButton: (groupId, button, slotId) => {
        const id = makeId("btn");
        let added = false;
        set((s) => {
          const target = s.config.groups.find((x) => x.id === groupId);
          if (!target) return;
          // slotId 只在指向空白占位时才有意义，指向已填按钮时不覆盖
          const named = slotId
            ? target.buttons.findIndex((b) => b.id === slotId && isPlaceholder(b))
            : -1;
          const slot = named >= 0 ? named : target.buttons.findIndex((b) => isPlaceholder(b));
          const entry: ShortcutButton = { ...button, id };
          if (slot >= 0) {
            target.buttons[slot] = entry;
            added = true;
          } else if (target.buttons.length < groupCapacity(target)) {
            target.buttons.push(entry);
            added = true;
          }
        });
        if (added) scheduleSave();
        return added;
      },

      updateButton: (groupId, buttonId, patch) => {
        let updated = false;
        set((s) => {
          const g = s.config.groups.find((x) => x.id === groupId);
          const b = g?.buttons.find((x) => x.id === buttonId);
          if (b) {
            // 成员数必须在此截断：点击超级按钮会并发打开全部成员，
            // 若等下次启动由 normalize 收敛，本次会话内就会一次性拉起超量进程。
            // 成员的目标/参数/工作目录同样在此收敛：输入框虽已加 maxLength，
            // 但粘贴、程序化写入或旧数据仍可能超限，等 normalize 兜底前会先
            // 出现「保存成功、点击才报错」。
            let next: Partial<ShortcutButton> = patch;
            if (patch.items) {
              const items = patch.items.slice(0, MAX_MULTI_ITEMS).map((it) => {
                const target = clampTarget(it.target);
                const args = clampArgsForLaunch(it.args);
                const workDir = it.workDir === undefined ? undefined : clampWorkDir(it.workDir);
                if (target === it.target && args === it.args && workDir === it.workDir) return it;
                return { ...it, target, args, workDir };
              });
              next = { ...patch, items };
            }
            Object.assign(b, next);
            updated = true;
          }
        });
        // 目标不存在时不落盘，避免无意义的磁盘写入
        if (updated) scheduleSave();
      },

      copyButton: (groupId, buttonId) => {
        const g = get().config.groups.find((x) => x.id === groupId);
        const src = g?.buttons.find((b) => b.id === buttonId);
        if (!src || isPlaceholder(src)) return false;
        set((s) => {
          s.clipboard = {
            label: src.label,
            kind: src.kind,
            target: src.target,
            args: [...src.args],
            workDir: src.workDir,
            // 超级按钮的成员需深拷贝，避免剪贴板与源按钮共享同一 items 数组
            items: src.items.map((it) => ({ ...it, args: [...it.args] })),
            launchGapMs: src.launchGapMs,
            accent: src.accent,
            note: src.note,
          };
        });
        return true;
      },

      /** 粘贴剪贴板中的按钮到指定占位；slotId 不传则回填第一个占位 */
      pasteButton: (groupId, slotId) => {
        const clip = get().clipboard;
        if (!clip) return false;
        const id = makeId("btn");
        let pasted = false;
        set((s) => {
          const target = s.config.groups.find((x) => x.id === groupId);
          if (!target) return;
          // slotId 只在指向空白占位时才有意义，指向已填按钮时不覆盖
          const named = slotId
            ? target.buttons.findIndex((b) => b.id === slotId && isPlaceholder(b))
            : -1;
          const slot = named >= 0 ? named : target.buttons.findIndex((b) => isPlaceholder(b));
          const entry: ShortcutButton = { ...clip, id };
          if (slot >= 0) {
            target.buttons[slot] = entry;
            pasted = true;
          } else if (target.buttons.length < groupCapacity(target)) {
            target.buttons.push(entry);
            pasted = true;
          }
        });
        if (!pasted) return false;
        scheduleSave();
        return true;
      },

      /** 删除按钮：原位替换成空白占位，后面的按钮不前移。 */
      removeButton: (groupId, buttonId) => {
        let removed = false;
        set((s) => {
          const g = s.config.groups.find((x) => x.id === groupId);
          const idx = g?.buttons.findIndex((b) => b.id === buttonId) ?? -1;
          if (g && idx >= 0) {
            g.buttons[idx] = createPlaceholder(makeId("ph"));
            removed = true;
          }
        });
        if (removed) scheduleSave();
      },

      moveButton: (fromGroupId, buttonId, toGroupId, index) => {
        /** 是否为合法操作（落在自身也算合法，只是不产生变更） */
        let valid = false;
        /** 是否真的改动了配置，决定是否需要落盘 */
        let moved = false;
        set((s) => {
          const fromG = s.config.groups.find((g) => g.id === fromGroupId);
          const toG = s.config.groups.find((g) => g.id === toGroupId);
          if (!fromG || !toG) return;
          const idx = fromG.buttons.findIndex((b) => b.id === buttonId);
          if (idx < 0) return;
          const btn = fromG.buttons[idx];
          // 占位符不是可拖动按钮，否则会被当作真实按钮搬走而永久占格
          if (!btn || isPlaceholder(btn)) return;

          const capacity = groupCapacity(toG);
          // 目标按「格子索引」理解，限制在容量范围内
          const target = Math.max(0, Math.min(index, capacity - 1));

          // 拖到自己身上：无变更，但不算失败（否则会弹出误报提示）
          if (fromGroupId === toGroupId && target === idx) {
            valid = true;
            return;
          }

          const at = toG.buttons[target];

          if (at && !isPlaceholder(at)) {
            // 落点已有按钮 → 两者互换，其余按钮位置一概不变
            fromG.buttons[idx] = { ...at, placeholder: undefined };
            toG.buttons[target] = { ...btn, placeholder: undefined };
            valid = true;
            moved = true;
            return;
          }

          // 落点是空位 → 占据该格，源位置留空
          fromG.buttons[idx] = createPlaceholder(makeId("ph"));
          if (target < toG.buttons.length) {
            // 该格已有占位符，直接覆盖
            toG.buttons[target] = { ...btn, placeholder: undefined };
          } else {
            // 尾部空白格：补占位到目标索引后追加，保证落在用户指的那一格
            while (toG.buttons.length < target) {
              toG.buttons.push(createPlaceholder(makeId("ph")));
            }
            toG.buttons.push({ ...btn, placeholder: undefined });
          }
          valid = true;
          moved = true;
        });
        if (moved) scheduleSave();
        return valid;
      },

      setConfig: (config) => {
        set((s) => {
          s.config = config;
        });
        scheduleSave();
      },

      flushPendingSave,
      // 重试即重跑一次保存：runSave 会先把错误态重置为 saving
      retrySave: () => runSave(),
    };
  }),
);
