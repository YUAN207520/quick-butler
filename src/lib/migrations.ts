import { groupCapacity, isPlaceholder, type AppConfig, type SingleKind } from "../types/config";

export const MIGRATION_SUPER_BUTTONS = "2026-12-super-buttons";

/**
 * 一次性迁移：把「项目管理」「测试工具」两组最后一行的四个按钮转成超级按钮。
 * 只在用户配置仍是内置默认按钮时改写，用户自己改过的按钮保持原样；
 * 迁移 id 记入 config.migrations，避免每次启动重复执行。
 *
 * 单独成模块而非放在 persist.ts：persist 依赖 Tauri invoke，
 * 纯函数抽离后可在 Node 环境下直接单测。
 */
export function migrateSuperButtons(config: AppConfig): { config: AppConfig; changed: boolean } {
  if (config.migrations.includes(MIGRATION_SUPER_BUTTONS)) return { config, changed: false };

  const plans: Record<string, { label: string; items: { kind: SingleKind; target: string }[] }[]> =
    {
      group_project: [
        {
          label: "超级办公",
          items: [
            { kind: "url", target: "https://kimi.moonshot.cn/" },
            { kind: "url", target: "https://www.notion.so/" },
          ],
        },
        {
          label: "超级开发",
          items: [
            { kind: "app", target: "%WINDIR%\\System32\\notepad.exe" },
            { kind: "app", target: "%WINDIR%\\System32\\cmd.exe" },
            { kind: "dir", target: "%USERPROFILE%\\Documents" },
          ],
        },
      ],
      group_test: [
        {
          label: "超级调试",
          items: [
            { kind: "app", target: "%WINDIR%\\System32\\cmd.exe" },
            { kind: "dir", target: "%USERPROFILE%\\Downloads" },
          ],
        },
        {
          label: "超级资料",
          items: [
            { kind: "dir", target: "%USERPROFILE%\\Pictures" },
            { kind: "dir", target: "%USERPROFILE%\\Documents" },
            { kind: "url", target: "https://www.baidu.com/" },
          ],
        },
      ],
    };

  const groups = config.groups.map((group) => {
    const plan = plans[group.id];
    if (!plan) return group;
    // 只处理仍然占满的默认分组：最后一行的按钮必须是未改动的默认按钮
    if (group.buttons.length < groupCapacity(group)) return group;

    const buttons = [...group.buttons];
    const lastRowStart = group.buttons.length - group.columns;
    let changed = false;
    for (let i = 0; i < plan.length && i < group.columns; i += 1) {
      const idx = lastRowStart + i;
      const cur = buttons[idx];
      const planEntry = plan[i];
      if (!cur || !planEntry || isPlaceholder(cur) || cur.kind === "multi") continue;
      buttons[idx] = {
        ...cur,
        label: planEntry.label,
        kind: "multi",
        target: "",
        args: [],
        workDir: undefined,
        items: planEntry.items.map((it) => ({ kind: it.kind, target: it.target, args: [] })),
        accent: "rainbow",
        note: cur.note,
      };
      changed = true;
    }
    return changed ? { ...group, buttons } : group;
  });

  const anyChanged = groups.some((g, i) => g !== config.groups[i]);
  return {
    config: {
      ...config,
      groups,
      // 没有可改写的分组也记录迁移 id，避免每次启动重复扫描
      migrations: [...config.migrations, MIGRATION_SUPER_BUTTONS],
    },
    changed: anyChanged,
  };
}
