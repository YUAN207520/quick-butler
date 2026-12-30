/**
 * 版本号同步脚本：三处版本号（package.json / src-tauri/Cargo.toml / src-tauri/tauri.conf.json）
 * 必须保持一致，release.yml 的「校验版本号一致」也依赖这一点。
 *
 * 用法：
 *   node scripts/version.mjs           # 检查，不一致时退出码非 0
 *   node scripts/version.mjs 1.2.3     # 把三处一起改成 1.2.3
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PKG = resolve(root, "package.json");
const CONF = resolve(root, "src-tauri/tauri.conf.json");
const CARGO = resolve(root, "src-tauri/Cargo.toml");

/** 从 Cargo.toml 读到第一个 [package] 段的 version（第一个 ^version 即包版本） */
function readCargoVersion(text) {
  const m = text.match(/^version\s*=\s*"([^"]+)"/m);
  return m ? m[1] : null;
}

function readVersions() {
  const pkg = JSON.parse(readFileSync(PKG, "utf8"));
  const conf = JSON.parse(readFileSync(CONF, "utf8"));
  const cargo = readCargoVersion(readFileSync(CARGO, "utf8"));
  return { pkg: pkg.version, conf: conf.version, cargo };
}

function setVersions(next) {
  const pkgRaw = readFileSync(PKG, "utf8");
  // 直接改原文本里的 version 行，避免 JSON.parse/stringify 造成无关格式抖动。
  writeFileSync(PKG, pkgRaw.replace(/("version"\s*:\s*")[^"]+(")/, `$1${next}$2`));

  const confRaw = readFileSync(CONF, "utf8");
  writeFileSync(CONF, confRaw.replace(/("version"\s*:\s*")[^"]+(")/, `$1${next}$2`));

  const cargoRaw = readFileSync(CARGO, "utf8");
  writeFileSync(CARGO, cargoRaw.replace(/^(version\s*=\s*")[^"]+(")/m, `$1${next}$2`));
}

const target = process.argv[2];
const current = readVersions();

if (!target) {
  const { pkg, conf, cargo } = current;
  const ok = pkg === conf && conf === cargo;
  console.log(`package.json=${pkg} tauri.conf.json=${conf} Cargo.toml=${cargo}`);
  if (!ok) {
    console.error("版本号不一致：请运行 node scripts/version.mjs <版本号> 同步三处");
    process.exit(1);
  }
  console.log("版本号一致 ✔");
  process.exit(0);
}

if (!/^\d+\.\d+\.\d+$/.test(target)) {
  console.error(`版本号格式应为 X.Y.Z，实际为 ${target}`);
  process.exit(1);
}
setVersions(target);
console.log(`已同步三处版本号为 ${target}`);
