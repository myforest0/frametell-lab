/**
 * project.ts —— 项目目录中的引擎软链接工具（运行于 Node.js）。
 *
 * 生成的项目页面需要直接加载 engine 包的浏览器端脚本。
 * 为避免把引擎代码复制进每个项目，这里在项目目录中创建指向 engine 包根目录的
 * 软链接（<项目>/engine → engine 包），HTML 通过该链接加载引擎即可。
 */

import { existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** engine 包根目录：本文件位于 engine 包内的 src/tools 或 dist/tools，向上两级即包根 */
const ENGINE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** 项目目录中引擎软链接的名称 */
export const ENGINE_LINK_NAME = "engine";

/** 判断路径本身是否为符号链接（不跟随链接）。 */
function isSymlink(filePath: string): boolean {
  try {
    return lstatSync(filePath).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * 在项目目录下创建指向 engine 包的软链接：<项目>/engine → engine 包根目录。
 * - 项目目录不存在时自动创建；
 * - 已有的软链接指向正确时直接复用，指向别处时替换为正确指向；
 * - 同名位置是真实的文件或目录时抛出错误，不删除用户自己的内容。
 *
 * @param projectDir 项目目录路径，支持相对路径
 * @returns 软链接的绝对路径
 */
export function linkEngine(projectDir: string): string {
  const projectRoot = resolve(projectDir);
  mkdirSync(projectRoot, { recursive: true });

  const linkPath = join(projectRoot, ENGINE_LINK_NAME);

  if (existsSync(linkPath) && !isSymlink(linkPath)) {
    throw new Error(`项目目录中已存在同名的文件或目录，无法创建引擎软链接：${linkPath}`);
  }

  if (isSymlink(linkPath)) {
    const currentTarget = resolve(dirname(linkPath), readlinkSync(linkPath));
    if (currentTarget === ENGINE_ROOT) {
      return linkPath;
    }
    unlinkSync(linkPath);
  }

  // Windows 使用 junction，创建目录链接无需管理员权限；其余平台使用普通目录软链接
  symlinkSync(ENGINE_ROOT, linkPath, process.platform === "win32" ? "junction" : "dir");
  return linkPath;
}
