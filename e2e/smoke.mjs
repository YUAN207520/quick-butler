/**
 * 冒烟级 E2E：启动真实打包产物，经 WebView2 CDP 端口验证核心链路。
 *
 * 覆盖：
 *  1. 主窗口首帧渲染（标题栏、工具栏、分组面板、默认分组标题）
 *  2. 进入编辑模式 → 通过空白格打开新增抽屉 → 填名称/地址 → 添加
 *  3. 新增后界面出现该按钮，且配置落盘到隔离的数据目录
 *  4. 点击标题栏关闭按钮 → 窗口销毁、进程退出
 *
 * 隔离：E2E 配置（e2e/tauri.e2e.conf.json）把 appDirectoriesOverride 指到
 * %TEMP%/quick-butler-e2e，并换用独立 identifier 绕开 single-instance 互斥，
 * 不会读写用户的真实配置目录。
 *
 * 运行：npm run e2e（需先 npm run e2e:build 构建带调试端口的二进制）
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import puppeteer from "puppeteer-core";

const PORT = 9333;
const CDP_URL = `http://127.0.0.1:${PORT}`;
const PROJECT_ROOT = resolve(import.meta.dirname, "..");
// E2E 二进制在独立 target 目录（见 e2e/build.mjs），不与正式构建产物混用
const EXE = join(PROJECT_ROOT, "src-tauri", "target-e2e", "release", "quick-butler.exe");
const DATA_DIR = join(tmpdir(), "quick-butler-e2e");
const SHORTCUTS = join(DATA_DIR, "shortcuts.json");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
const check = (cond, name) => {
  if (!cond) throw new Error(`断言失败：${name}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
};

/** 轮询 CDP 端点直到出现 tauri.localhost 的 page 目标或超时 */
async function waitForPage(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${CDP_URL}/json/list`);
      const targets = await res.json();
      // 刚启动时可能先出现 about:blank 目标，必须等真正的应用页面
      const page = targets.find((t) => t.type === "page" && t.url.includes("tauri.localhost"));
      if (page) return page;
    } catch {
      // 端口尚未就绪，继续轮询
    }
    await sleep(300);
  }
  throw new Error(`等待 CDP 页面目标超时（${timeoutMs}ms）：${CDP_URL}/json/list 无响应`);
}

async function main() {
  if (!existsSync(EXE)) {
    throw new Error(`未找到 E2E 二进制：${EXE}\n请先运行：npm run e2e:build`);
  }
  // 清理上一次运行留下的隔离数据，保证首启走默认配置
  rmSync(DATA_DIR, { recursive: true, force: true });
  // 预置一份最小配置：只留一个分组、一个空位，避免依赖内置默认分组细节
  const seed = {
    version: 1,
    designer: "E2E",
    migrations: [],
    groups: [
      {
        id: "g1",
        title: "冒烟测试",
        columns: 1,
        buttons: [],
      },
    ],
  };
  // 目录要先建好再写文件（应用启动时也会创建）
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(SHORTCUTS, JSON.stringify(seed), "utf8");

  console.log("启动应用（带 CDP 调试端口的 E2E 构建）…");
  const child = spawn(EXE, [], { stdio: "ignore", detached: false });

  let browser;
  try {
    const target = await waitForPage();
    console.log(`CDP 就绪：${target.title} ${target.url}`);

    browser = await puppeteer.connect({ browserURL: CDP_URL, defaultViewport: null });
    const pages = await browser.pages();
    const page = pages.find((p) => p.url().includes("tauri.localhost")) ?? pages[0];
    if (!page) throw new Error("未找到 WebView 页面");

    await page.waitForSelector(".app-shell", { timeout: 15000 });
    check(true, "主界面 AppShell 已渲染");

    // 1. 首帧：标题栏 + 工具栏 + 分组面板
    const title = await page.$eval(".titlebar-title", (el) => el.textContent?.trim());
    check(title === "快捷管家", `标题栏标题为「快捷管家」（实际：${title}）`);

    const groupTitle = await page.$eval(".group-tab-title", (el) => el.textContent?.trim());
    check(groupTitle === "冒烟测试", `分组标题来自预置配置「冒烟测试」（实际：${groupTitle}）`);

    // 2. 进入编辑模式 → 出现空白格 → 打开新增抽屉
    await page.click('button[title="进入编辑模式"]');
    await page.waitForSelector("button.shortcut-blank.fillable", { timeout: 5000 });
    check(true, "进入编辑模式后出现可点击的空白格");

    await page.click("button.shortcut-blank.fillable");
    await page.waitForSelector(".drawer", { timeout: 5000 });
    const drawerTitle = await page.$eval(".drawer-title", (el) => el.textContent?.trim());
    check(drawerTitle === "新增按钮", `抽屉标题为「新增按钮」（实际：${drawerTitle}）`);

    // 3. 填写名称与目标并保存
    await page.type('input[placeholder^="例如："]', "E2E 按钮");
    await page.type('input[placeholder="https://example.com"]', "https://example.com/");
    await page.click(".drawer-footer .tool-btn.primary");
    // 等待抽屉关闭
    await page.waitForFunction(() => !document.querySelector(".drawer"), { timeout: 5000 });
    check(true, "保存后新增抽屉关闭");

    const labels = await page.$$eval(".shortcut-label", (els) =>
      els.map((e) => e.textContent?.trim()),
    );
    check(labels.includes("E2E 按钮"), `界面出现新按钮「E2E 按钮」（实际：${labels.join(",")}）`);

    // 4. 等待防抖保存落盘，检查隔离目录下的 shortcuts.json
    const deadline = Date.now() + 5000;
    let saved = null;
    while (Date.now() < deadline) {
      try {
        saved = JSON.parse(readFileSync(SHORTCUTS, "utf8"));
        if (saved.groups?.[0]?.buttons?.some((b) => b.label === "E2E 按钮")) break;
      } catch {
        // 尚未写出
      }
      await sleep(200);
    }
    check(
      !!saved?.groups?.[0]?.buttons?.some(
        (b) => b.label === "E2E 按钮" && b.target === "https://example.com/",
      ),
      "配置已落盘到隔离目录（shortcuts.json 含 E2E 按钮）",
    );

    // 5. 关闭窗口 → 进程退出
    await page.click('button[aria-label="关闭"]');
    const exitDeadline = Date.now() + 10000;
    let exited = false;
    while (Date.now() < exitDeadline) {
      if (child.exitCode !== null) {
        exited = true;
        break;
      }
      await sleep(200);
    }
    check(exited, "点击关闭按钮后应用进程退出");
  } finally {
    if (browser) await browser.disconnect().catch(() => {});
    if (child.exitCode === null) child.kill();
  }

  console.log(`\nE2E 冒烟通过：${passed} 项断言`);
}

main().catch((e) => {
  console.error(`\nE2E 失败：${e.message}`);
  process.exitCode = 1;
});
