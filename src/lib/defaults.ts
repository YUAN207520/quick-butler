import type { AppConfig, ShortcutButton, SingleKind } from "../types/config";
import { createPlaceholder, DEFAULT_DESIGNER, GROUP_ROWS } from "../types/config";
import { makeId } from "./id";

/** 超级按钮定义：一次打开多个目标，固定九彩配色 */
const superButton = (
  label: string,
  items: { kind: SingleKind; target: string }[],
): ShortcutButton => ({
  id: makeId("btn"),
  label,
  kind: "multi",
  target: "",
  args: [],
  items: items.map((it) => ({ kind: it.kind, target: it.target, args: [] })),
  launchGapMs: 0,
  accent: "rainbow",
});

type SuperDef = { label: string; items: { kind: SingleKind; target: string }[] };

/**
 * 内置超级按钮：只放在中间两个分组（项目管理、测试工具），
 * 各占最后一行，合计 4 个。
 */
const SUPER_DEFS: Record<string, SuperDef[]> = {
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

/** 默认分组骨架 */
const GROUPS: { id: string; title: string; columns: number }[] = [
  { id: "group_life", title: "生活区", columns: 1 },
  { id: "group_project", title: "项目管理", columns: 2 },
  { id: "group_test", title: "测试工具", columns: 2 },
  { id: "group_self", title: "自研软件", columns: 2 },
];

/**
 * 内置默认配置：4 个分组，行数固定 10 行。
 *
 * 除超级按钮外不预置任何示例按钮，用户按需添加自己的按钮。
 * 超级按钮固定停靠在最后一行：其前的格子全部填充空白占位，
 * 因此无论用户在前面新增多少按钮，超级按钮都不会上移。
 */
export const createDefaultConfig = (): AppConfig => ({
  version: 1,
  designer: DEFAULT_DESIGNER,
  migrations: [],
  groups: GROUPS.map((g) => {
    const defs = SUPER_DEFS[g.id];
    const supers: ShortcutButton[] = (defs ?? []).map((d) => superButton(d.label, d.items));
    // 超级按钮之前用占位填满，把它们推到最后一行的位置上
    const leading = Math.max(0, g.columns * GROUP_ROWS - supers.length);
    const placeholders: ShortcutButton[] = Array.from({ length: leading }, () =>
      createPlaceholder(makeId("ph")),
    );
    return { ...g, buttons: [...placeholders, ...supers] };
  }),
});
