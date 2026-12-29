/**
 * binds.ts —— 外部工具绑定模块（运行于 Node.js）。
 * 定位本机安装的无头浏览器与 ffmpeg，供后续调度代码拉起子进程使用。
 */

import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/** 判断路径是否为可执行文件（Windows 只要求是文件）。 */
function isExecutable(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) {
      return false;
    }
    if (process.platform !== "win32") {
      accessSync(filePath, constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

/** 返回候选路径中第一个可执行文件，没有则返回 null。 */
function firstExecutable(candidates: string[]): string | null {
  return candidates.find(isExecutable) ?? null;
}

/** 读取环境变量中配置的路径，未配置或只有空白时返回 null。 */
function readEnvPath(name: "FFMPEG_PATH" | "CHROME_PATH"): string | null {
  return process.env[name]?.trim() || null;
}

/** 把命令名展开为 PATH 各目录下的候选路径（Windows 自动补 .exe/.cmd/.bat）。 */
function pathCandidates(names: string[]): string[] {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const suffixes = process.platform === "win32" ? [".exe", ".cmd", ".bat"] : [""];
  return dirs.flatMap((dir) => names.flatMap((name) => suffixes.map((suffix) => join(dir, name + suffix))));
}

/** 各平台的常见安装位置候选。 */
function platformCandidates(): { ffmpeg: string[]; browser: string[] } {
  if (process.platform === "darwin") {
    // macOS：.app 包内的可执行文件名与 app 名一致
    const apps = ["Google Chrome", "Chromium", "Microsoft Edge"];
    return {
      ffmpeg: ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/opt/local/bin/ffmpeg"],
      browser: ["/Applications", join(homedir(), "Applications")].flatMap((dir) =>
        apps.map((app) => join(dir, `${app}.app`, "Contents/MacOS", app)),
      ),
    };
  }

  if (process.platform === "win32") {
    const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].filter(
      (root): root is string => Boolean(root),
    );
    return {
      ffmpeg: [...roots.map((root) => join(root, "ffmpeg", "bin", "ffmpeg.exe")), "C:\\ffmpeg\\bin\\ffmpeg.exe"],
      browser: roots.flatMap((root) => [
        join(root, "Google", "Chrome", "Application", "chrome.exe"),
        join(root, "Chromium", "Application", "chrome.exe"),
        join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
      ]),
    };
  }

  // Linux 等类 Unix 系统
  return {
    ffmpeg: ["/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/snap/bin/ffmpeg"],
    browser: [
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/microsoft-edge",
      "/snap/bin/chromium",
    ],
  };
}

/**
 * 查找本机 ffmpeg 的安装路径。
 * 顺序：FFMPEG_PATH 环境变量 → PATH → 平台常见安装位置。
 * @returns 可执行文件路径；未找到时返回 null
 */
export function findFfmpegPath(): string | null {
  return (
    readEnvPath("FFMPEG_PATH") ??
    firstExecutable([...pathCandidates(["ffmpeg"]), ...platformCandidates().ffmpeg])
  );
}

/**
 * 查找本机无头浏览器的安装路径（Chrome / Chromium / Edge）。
 * 顺序：CHROME_PATH 环境变量 → 平台常见安装位置 → PATH。
 * @returns 可执行文件路径；未找到时返回 null
 */
export function findHeadlessBrowserPath(): string | null {
  return (
    readEnvPath("CHROME_PATH") ??
    firstExecutable([
      ...platformCandidates().browser,
      ...pathCandidates(["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome", "msedge"]),
    ])
  );
}
