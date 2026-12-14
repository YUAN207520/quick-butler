import { MAX_ARGS, MAX_ARG_LEN, MAX_TARGET_LEN, MAX_WORK_DIR_LEN } from "../types/config";

/**
 * 启动参数解析：空格分隔，支持双引号包裹含空格的参数。
 * 例：`--path "C:\My Docs" -v` → ["--path", "C:\\My Docs", "-v"]
 * 不处理 `\"` 转义（Windows 路径中的反斜杠保持原样更重要）；
 * 引用段内的双写引号 `""` 表示一个字面引号（与 Windows 命令行约定一致），
 * 这样 `formatArgs` 才能无损表达参数里的引号。
 * 未闭合的引号按字面保留其后的全部内容。
 */
export function parseArgs(raw: string): string[] {
  const out: string[] = [];
  let current = "";
  let inQuote = false;
  let hasContent = false;
  // 按码点遍历：避免把代理对拆成两半写入参数
  const chars = Array.from(raw);

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i] as string;
    if (ch === '"') {
      if (inQuote && chars[i + 1] === '"') {
        // 引用段内的 `""` → 一个字面引号（formatArgs 的逆操作）
        current += '"';
        hasContent = true;
        i += 1;
        continue;
      }
      inQuote = !inQuote;
      // 引号本身不进入参数，但空引号 "" 也算一个空参数（hasContent 标记）
      hasContent = true;
      continue;
    }
    if (!inQuote && /\s/.test(ch)) {
      if (hasContent) {
        out.push(current);
        current = "";
        hasContent = false;
      }
      continue;
    }
    current += ch;
    hasContent = true;
  }
  if (hasContent) out.push(current);
  return out;
}

/**
 * `parseArgs` 的逆操作：含空白的参数加双引号，参数内的字面引号双写转义。
 * 保证 `parseArgs(formatArgs(args))` 与原始 `args` 完全一致（往返无损）。
 */
export function formatArgs(args: string[]): string {
  return args
    .map((a) => (a === "" || /[\s"]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a))
    .join(" ");
}

/** UTF-8 字节长度：后端按字节校验参数与路径长度，前端必须用同一口径 */
function utf8Len(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** 按 UTF-8 字节上限截断，且不切断多字节字符 */
function truncateToBytes(s: string, maxBytes: number): string {
  if (utf8Len(s) <= maxBytes) return s;
  let out = "";
  let used = 0;
  for (const ch of s) {
    const n = utf8Len(ch);
    if (used + n > maxBytes) break;
    out += ch;
    used += n;
  }
  return out;
}

/**
 * 参数数量的合法化：超限时保留前 MAX_ARGS 个。
 * 无改动时返回原数组引用，供 normalize 判断是否真的需要落盘。
 */
export function clampArgsForLaunch(args: string[]): string[] {
  if (args.length <= MAX_ARGS && args.every((a) => utf8Len(a) <= MAX_ARG_LEN)) return args;
  return args.slice(0, MAX_ARGS).map((a) => truncateToBytes(a, MAX_ARG_LEN));
}

/** 工作目录长度的合法化；无改动时返回原字符串引用 */
export function clampWorkDir(workDir: string): string {
  return truncateToBytes(workDir, MAX_WORK_DIR_LEN);
}

/** 目标串长度的合法化；无改动时返回原字符串引用 */
export function clampTarget(target: string): string {
  return truncateToBytes(target, MAX_TARGET_LEN);
}

/**
 * 校验启动参数与工作目录是否在合法范围内。
 * 与 Rust 侧 `validate_launch_args` 保持同一上限，避免「保存成功、运行才报错」。
 * 返回错误文案，合法时返回 null。
 */
export function validateLaunchArgs(args: string[], workDir?: string): string | null {
  if (args.length > MAX_ARGS) return `启动参数过多（最多 ${MAX_ARGS} 个）`;
  if (args.some((a) => utf8Len(a) > MAX_ARG_LEN)) {
    return `单个启动参数过长（最多 ${MAX_ARG_LEN} 字节）`;
  }
  if (workDir !== undefined && utf8Len(workDir) > MAX_WORK_DIR_LEN) {
    return `工作目录路径过长（最多 ${MAX_WORK_DIR_LEN} 字节）`;
  }
  return null;
}

/** 目标串长度校验：与 UI 的 maxLength 互补，覆盖粘贴/程序化写入的路径 */
export function validateTarget(target: string): string | null {
  if (utf8Len(target) > MAX_TARGET_LEN) {
    return `目标过长（最多 ${MAX_TARGET_LEN} 字节）`;
  }
  return null;
}
