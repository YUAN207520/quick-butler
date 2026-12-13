import type { AppConfig } from "../types/config";

/**
 * 一次性迁移 id：把旧版本内置的示例按钮清空为空位。
 *
 * 早期版本预置了 70 个示例按钮（雨课堂、QFIL、超级办公等）。
 * v1.0.0 起默认配置改为空白起步，升级用户的历史配置也要一并清空，
 * 否则升级后界面上仍是满屏示例按钮。
 */
export const MIGRATION_CLEAR_DEFAULTS = "2026-12-clear-defaults";

/**
 * 一次性迁移：清空所有分组的按钮，保留分组结构与列数。
 *
 * 这是破坏性操作，执行前已在发行说明中明确告知用户。
 * 迁移 id 记入 config.migrations，确保只执行一次。
 */
export function migrateClearDefaults(config: AppConfig): { config: AppConfig; changed: boolean } {
  if (config.migrations.includes(MIGRATION_CLEAR_DEFAULTS)) {
    return { config, changed: false };
  }

  const cleared = config.groups.some((g) => g.buttons.length > 0);
  const groups = cleared
    ? config.groups.map((g) => (g.buttons.length > 0 ? { ...g, buttons: [] } : g))
    : config.groups;

  return {
    config: {
      ...config,
      groups,
      // 即使没有可清空的按钮也记录 id，避免每次启动重复扫描
      migrations: [...config.migrations, MIGRATION_CLEAR_DEFAULTS],
    },
    changed: cleared,
  };
}
