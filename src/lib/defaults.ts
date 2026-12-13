import type { AppConfig, ShortcutButton, SingleKind, TargetKind } from "../types/config";
import { DEFAULT_DESIGNER } from "../types/config";
import { MIGRATION_SUPER_BUTTONS } from "./migrations";
import { makeId } from "./id";

const b = (label: string, kind: TargetKind, target: string): ShortcutButton => ({
  id: makeId("btn"),
  label,
  kind,
  target,
  args: [],
  items: [],
  accent: "default",
});

/** 超级按钮：一次打开多个目标，固定九彩配色 */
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
  accent: "rainbow",
});

/**
 * 内置默认配置：4 个分组，行数固定 10 行。
 * 生活区 1 列（10 格）、其余三组各 2 列（各 20 格），
 * 共 70 个按钮，正好填满全部格子，无空白、无滚动。
 *
 * 默认不指定配色：电脑应用类按钮自动使用蓝色底，
 * 其余按钮为灰白，用户可在编辑器中按需自定义。
 *
 * 目标路径为常见示例位置，可在编辑模式内改成自己的真实路径；
 * 点击未配置的目标会给出提示而不是崩溃。
 */
export const createDefaultConfig = (): AppConfig => ({
  version: 1,
  designer: DEFAULT_DESIGNER,
  migrations: [MIGRATION_SUPER_BUTTONS],
  groups: [
    {
      id: "group_life",
      title: "生活区",
      columns: 1,
      buttons: [
        b("雨课堂", "url", "https://www.yuketang.cn/"),
        b("QQ 邮箱", "url", "https://mail.qq.com/"),
        b("百度网盘", "url", "https://pan.baidu.com/"),
        b("哔哩哔哩", "url", "https://www.bilibili.com/"),
        b("知乎", "url", "https://www.zhihu.com/"),
        b("淘宝", "url", "https://www.taobao.com/"),
        b("京东", "url", "https://www.jd.com/"),
        b("高德地图", "url", "https://www.amap.com/"),
        b("DeepSeek", "url", "https://chat.deepseek.com/"),
        b("微信文件", "dir", "%USERPROFILE%\\Documents\\WeChat Files"),
      ],
    },
    {
      id: "group_project",
      title: "项目管理",
      columns: 2,
      buttons: [
        b("Jira", "url", "https://www.atlassian.com/software/jira"),
        b("禅道", "url", "https://www.zentao.net/"),
        b("TAPD", "url", "https://www.tapd.cn/"),
        b("PingCode", "url", "https://www.pingcode.com/"),
        b("Apifox 接口", "url", "https://www.apifox.com/"),
        b("Figma 设计稿", "url", "https://www.figma.com/"),
        b("Confluence", "url", "https://www.atlassian.com/software/confluence"),
        b("项目文档", "dir", "%USERPROFILE%\\Documents"),
        b("代码仓库", "dir", "D:\\Projects"),
        b("需求说明", "file", "%USERPROFILE%\\Documents\\需求说明.docx"),
        b("周报模板", "file", "%USERPROFILE%\\Documents\\周报模板.xlsx"),
        b("人员配置表", "file", "%USERPROFILE%\\Documents\\人员配置表.xlsx"),
        b("会议纪要", "file", "%USERPROFILE%\\Documents\\会议纪要.md"),
        b("项目计划", "file", "%USERPROFILE%\\Documents\\项目计划.xlsx"),
        b("里程碑看板", "url", "https://www.notion.so/"),
        b("任务清单", "file", "%USERPROFILE%\\Documents\\任务清单.md"),
        b("工时填报", "url", "https://oa.example.com/"),
        b("通义千问", "url", "https://tongyi.aliyun.com/"),
        superButton("超级办公", [
          { kind: "url", target: "https://kimi.moonshot.cn/" },
          { kind: "url", target: "https://www.notion.so/" },
        ]),
        superButton("超级开发", [
          { kind: "app", target: "%WINDIR%\\System32\\notepad.exe" },
          { kind: "app", target: "%WINDIR%\\System32\\cmd.exe" },
          { kind: "dir", target: "%USERPROFILE%\\Documents" },
        ]),
      ],
    },
    {
      id: "group_test",
      title: "测试工具",
      columns: 2,
      buttons: [
        b("QFIL", "app", "C:\\Program Files (x86)\\Qualcomm\\QPST\\QFIL.exe"),
        b("ADB 终端", "app", "%WINDIR%\\System32\\cmd.exe"),
        b("PowerShell", "app", "%WINDIR%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
        b("PuTTY", "app", "C:\\Program Files\\PuTTY\\putty.exe"),
        b("任务管理器", "app", "%WINDIR%\\System32\\Taskmgr.exe"),
        b("设备管理器", "app", "%WINDIR%\\System32\\devmgmt.msc"),
        b("服务管理", "app", "%WINDIR%\\System32\\services.msc"),
        b("注册表", "app", "%WINDIR%\\System32\\regedt32.exe"),
        b("AI Monkey", "url", "https://www.deepseek.com/"),
        b("测试任务系统", "url", "https://www.tapd.cn/"),
        b("测试用例目录", "dir", "D:\\TestCases"),
        b("配置码文件", "dir", "%USERPROFILE%\\Documents\\Config"),
        b("通用测试工具", "dir", "D:\\Tools"),
        b("Logcat 目录", "dir", "%USERPROFILE%\\Documents\\Logs"),
        b("脉冲配置", "file", "%USERPROFILE%\\Documents\\脉冲配置.json"),
        b("高温补贴", "file", "%USERPROFILE%\\Documents\\高温补贴.xlsx"),
        b("高温测试", "url", "https://www.baidu.com/"),
        b("桌面", "dir", "%USERPROFILE%\\Desktop"),
        superButton("超级调试", [
          { kind: "app", target: "%WINDIR%\\System32\\cmd.exe" },
          { kind: "dir", target: "%USERPROFILE%\\Downloads" },
        ]),
        superButton("超级资料", [
          { kind: "dir", target: "%USERPROFILE%\\Pictures" },
          { kind: "dir", target: "%USERPROFILE%\\Documents" },
          { kind: "url", target: "https://www.baidu.com/" },
        ]),
      ],
    },
    {
      id: "group_self",
      title: "自研软件",
      columns: 2,
      buttons: [
        b("多截图对比", "app", "D:\\Tools\\CompareTool\\CompareTool.exe"),
        b("超级 ADB", "app", "D:\\Tools\\SuperAdb\\SuperAdb.exe"),
        b("用例转换", "app", "D:\\Tools\\CaseConverter\\CaseConverter.exe"),
        b("智能清洁工", "app", "D:\\Tools\\Cleaner\\Cleaner.exe"),
        b(
          "VS Code",
          "app",
          "C:\\Users\\%USERNAME%\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
        ),
        b("Git Bash", "app", "C:\\Program Files\\Git\\git-bash.exe"),
        b(
          "Windows Terminal",
          "app",
          "C:\\Users\\%USERNAME%\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe",
        ),
        b("画图", "app", "%WINDIR%\\System32\\mspaint.exe"),
        b("写字板", "app", "%WINDIR%\\System32\\write.exe"),
        b("控制面板", "app", "%WINDIR%\\System32\\control.exe"),
        b("系统信息", "app", "%WINDIR%\\System32\\msinfo32.exe"),
        b("程序目录", "dir", "D:\\Tools"),
        b("备份目录", "dir", "D:\\Backup"),
        b("更新日志", "file", "D:\\Tools\\CHANGELOG.md"),
        b("发布说明", "file", "D:\\Tools\\README.md"),
        b("记事本", "app", "%WINDIR%\\System32\\notepad.exe"),
        b("计算器", "app", "%WINDIR%\\System32\\calc.exe"),
        b("截图工具", "app", "%WINDIR%\\System32\\SnippingTool.exe"),
        b("代码统计", "app", "D:\\Tools\\LineCounter\\LineCounter.exe"),
        b("超级 AI", "url", "https://chat.deepseek.com/"),
      ],
    },
  ],
});
