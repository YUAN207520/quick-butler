import type { AppConfig } from "../types/config";
import { DEFAULT_DESIGNER } from "../types/config";
import { MIGRATION_CLEAR_DEFAULTS } from "./migrations";

/** 默认分组的骨架：只保留结构与列数，按钮一律由用户自行添加 */
const GROUPS: { id: string; title: string; columns: number }[] = [
  { id: "group_life", title: "生活区", columns: 1 },
  { id: "group_project", title: "项目管理", columns: 2 },
  { id: "group_test", title: "测试工具", columns: 2 },
  { id: "group_self", title: "自研软件", columns: 2 },
];

/**
 * 内置默认配置：4 个分组，行数固定 10 行，按钮全部为空。
 *
 * 早期版本预置了 70 个示例按钮（雨课堂、QFIL、超级办公等），
 * 但这些示例对多数用户都不适用，反而需要逐个删除。改为空白起步，
 * 用户按需添加自己的按钮即可。
 *
 * 记入 MIGRATION_CLEAR_DEFAULTS，避免升级用户被重复清空；
 * 该 id 也是老用户升级时执行清空迁移的判据。
 */
export const createDefaultConfig = (): AppConfig => ({
  version: 1,
  designer: DEFAULT_DESIGNER,
  migrations: [MIGRATION_CLEAR_DEFAULTS],
  groups: GROUPS.map((g) => ({ ...g, buttons: [] })),
});
