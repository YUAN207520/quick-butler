/**
 * 构建 E2E 专用二进制。
 *
 * 关键点：通过 CARGO_TARGET_DIR 把产物放到独立的 src-tauri/target-e2e，
 * 避免覆盖正式构建的 src-tauri/target/release/quick-butler.exe
 * （E2E 二进制带有 --remote-debugging-port 与不同的 identifier，不能当正式产物用）。
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";

const ROOT = resolve(import.meta.dirname, "..");
const TAURI_DIR = join(ROOT, "src-tauri");
const TARGET_DIR = join(TAURI_DIR, "target-e2e");

const tauriBin = join(
  ROOT,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "tauri.cmd" : "tauri",
);
if (!existsSync(tauriBin)) {
  console.error(`未找到 tauri CLI：${tauriBin}（请先 npm ci）`);
  process.exit(1);
}

const result = spawnSync(
  // shell:true 时 Windows 不会给含空格的 command 路径自动加引号（项目路径可能带空格）
  process.platform === "win32" && tauriBin.includes(" ") ? `"${tauriBin}"` : tauriBin,
  ["build", "--config", "e2e/tauri.e2e.conf.json", "--no-bundle"],
  {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, CARGO_TARGET_DIR: TARGET_DIR },
  },
);
process.exit(result.status ?? 1);
