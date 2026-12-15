import { z } from "zod";

/** 单个可执行目标的类型（超级按钮的成员只能是这四种） */
export const singleKindSchema = z.enum(["url", "dir", "file", "app"]);
export type SingleKind = z.infer<typeof singleKindSchema>;

/** 按钮可执行目标的类型；multi = 超级按钮，一次打开多个目标 */
export const targetKindSchema = z.enum(["url", "dir", "file", "app", "multi"]);
export type TargetKind = z.infer<typeof targetKindSchema>;

export const TARGET_KIND_LABEL: Record<TargetKind, string> = {
  url: "网页链接",
  dir: "本地目录",
  file: "本地文件",
  app: "电脑应用",
  multi: "超级按钮",
};

/** 按钮强调色。除默认灰白外，可自定义纯色或渐变色。
 *  rainbow 为超级按钮专用的九彩渐变，用户不可更改。 */
export const accentSchema = z.enum([
  "default",
  "green",
  "blue",
  "orange",
  "purple",
  "red",
  "pink",
  "cyan",
  "rainbow",
]);
export type Accent = z.infer<typeof accentSchema>;

export const ACCENT_LABEL: Record<Accent, string> = {
  default: "默认",
  green: "绿色",
  blue: "蓝色",
  orange: "橙色",
  purple: "紫色",
  red: "红色",
  pink: "粉色",
  cyan: "青色",
  rainbow: "九彩（超级按钮）",
};

/**
 * 单个超级按钮的成员数量上限。
 * 点击时会并发打开全部成员，过多会在瞬间创建大量进程拖慢系统；
 * 20 已远超日常使用（默认内置超级按钮最多 3 个成员）。
 * 放在类型层而非组件内：导入的外部配置也要按同一上限兜底。
 */
export const MAX_MULTI_ITEMS = 20;

/** 各文本字段的长度上限。schema、store 截断、输入框 maxLength 共用同一份，
 *  避免三处硬编码漂移后出现「界面能输入但保存被截断」的不一致。 */
export const MAX_DESIGNER_LEN = 60;
export const MAX_GROUP_TITLE_LEN = 24;
export const MAX_BUTTON_LABEL_LEN = 40;
export const MAX_BUTTON_NOTE_LEN = 200;

/** 启动参数上限：与 Rust 侧 MAX_ARGS / MAX_ARG_LEN / MAX_WORK_DIR_LEN 保持一致。
 *  前端提前拦下并给出可读提示，避免「保存成功、点击时才报错」的割裂体验。
 *  长度单位是 UTF-8 字节（Rust 的 String::len 口径），不是字符数。 */
export const MAX_ARGS = 64;
export const MAX_ARG_LEN = 4096;
export const MAX_WORK_DIR_LEN = 1024;
/** 按钮目标串上限：URL 与路径都远短于此。没有上限时超长粘贴会写入配置并
 *  在启动时被系统拒绝（命令行长度上限），属于「保存成功、点击才报错」。 */
export const MAX_TARGET_LEN = 2048;

/** 超级按钮各成员之间的启动间隔（毫秒）上限。
 *  同时启动多个程序会互相抢 IO 与 CPU，允许按序错开。
 *  上限 60 秒：再多就不如手动点了。 */
export const MAX_MULTI_GAP_MS = 60000;

/** 超级按钮的单个成员目标 */
export const multiItemSchema = z.object({
  kind: singleKindSchema,
  target: z.string(),
  args: z.array(z.string()).default([]),
  workDir: z.string().optional(),
});
export type MultiItem = z.infer<typeof multiItemSchema>;

export const buttonSchema = z.object({
  id: z.string().min(1),
  // label 只要求是字符串：长度/空值由 normalize 收敛而非拒绝整份配置。
  // 否则用户手改 JSON 把某个 label 清空，就会导致所有按钮一起丢失。
  label: z.string(),
  kind: targetKindSchema,
  target: z.string(),
  args: z.array(z.string()).default([]),
  workDir: z.string().optional(),
  /** 超级按钮（kind=multi）的目标列表；其他类型忽略此字段 */
  items: z.array(multiItemSchema).default([]),
  /** 超级按钮各成员之间的启动间隔（毫秒）；0 或省略表示并发启动 */
  launchGapMs: z.number().int().nonnegative().default(0),
  accent: accentSchema.default("default"),
  note: z.string().optional(),
  /** 删除按钮后原位保留的空白占位：占据格子但不算真实按钮（计数时排除），
   *  新增按钮会优先回填它 */
  placeholder: z.boolean().optional(),
});
export type ShortcutButton = z.infer<typeof buttonSchema>;

/** 是否为空白占位 */
export const isPlaceholder = (b: ShortcutButton): boolean => b.placeholder === true;

/** 真实按钮数量（不含空白占位） */
export const realButtonCount = (group: ShortcutGroup): number =>
  group.buttons.reduce((n, b) => n + (isPlaceholder(b) ? 0 : 1), 0);

/** 生成一个空白占位按钮 */
export const createPlaceholder = (id: string): ShortcutButton => ({
  id,
  label: "空白",
  kind: "url",
  target: "",
  args: [],
  items: [],
  launchGapMs: 0,
  accent: "default",
  placeholder: true,
});

export const groupSchema = z.object({
  id: z.string().min(1),
  // 与按钮一致：title/columns 越界由 normalize 收敛，不因单个字段拒绝整份配置
  title: z.string(),
  /** 该分组的列数（1~4），行数固定 10 行，容量 = 列数 × 10 */
  columns: z.number().int().default(2),
  buttons: z.array(buttonSchema),
});
export type ShortcutGroup = z.infer<typeof groupSchema>;

/** 每个分组的固定行数与容量 */
export const GROUP_ROWS = 10;
export const groupCapacity = (group: ShortcutGroup): number => group.columns * GROUP_ROWS;

/** 默认署名，用于新配置与清空署名后的回填 */
export const DEFAULT_DESIGNER = "Zheng Zhongping";

export const appConfigSchema = z.object({
  // 版本不符/缺失说明是外部文件或来自未来版本：只有这种情况才拒绝整份配置
  version: z.literal(1),
  // designer 长度越界由 normalize 收敛，不拒绝整份配置
  designer: z.string().default(DEFAULT_DESIGNER),
  /** 至少保留一个分组：空配置会让主界面无任何可操作区域，用户无法自行恢复。
   *  这是结构性问题，保留拒绝（导入空数组时给出明确错误而非静默清空）。 */
  groups: z.array(groupSchema).min(1),
  /** 预留字段：当前没有任何代码读取或写入该数组。
   *  历史设计用于记录已执行的一次性迁移，现已改为在 loadConfig 中对
   *  署名等字段做幂等比较（见 persist.ts 的 postProcessConfig）。
   *  保留字段是为了不破坏旧配置文件的校验。 */
  migrations: z.array(z.string()).default([]),
  /** 最后一次写入时间戳（毫秒）。用于在磁盘文件与 localStorage 热备份之间选择较新者；
   *  可选字段，兼容旧版本数据。 */
  savedAt: z.number().int().nonnegative().optional(),
});
export type AppConfig = z.infer<typeof appConfigSchema>;

export const CONFIG_VERSION = 1 as const;
