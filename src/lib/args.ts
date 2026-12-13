/**
 * 启动参数解析：空格分隔，支持双引号包裹含空格的参数。
 * 例：`--path "C:\My Docs" -v` → ["--path", "C:\\My Docs", "-v"]
 * 不处理 `\"` 转义（Windows 路径中的反斜杠保持原样更重要）；
 * 未闭合的引号按字面保留其后的全部内容。
 */
export function parseArgs(raw: string): string[] {
  const out: string[] = [];
  let current = "";
  let inQuote = false;
  let hasContent = false;

  for (const ch of raw) {
    if (ch === '"') {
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

/** `parseArgs` 的逆操作：含空白的参数加双引号，保证编辑框往返不丢信息。 */
export function formatArgs(args: string[]): string {
  return args.map((a) => (a === "" || /\s/.test(a) ? `"${a}"` : a)).join(" ");
}
