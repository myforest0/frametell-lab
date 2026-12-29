#!/usr/bin/env node
/**
 * frametell 命令行入口。
 * 用法：frametell render [--fps <帧率>] [--out <输出文件>]
 */
import { renderProject } from "engine/tools";

/** render 子命令的解析结果 */
interface RenderCommandOptions {
  fps?: number;
  output?: string;
}

/** 读取选项对应的值，缺失时抛错。 */
function readValue(args: string[], index: number, flag: string): string {
  const value = args[index];
  if (value === undefined || value.startsWith("-")) {
    throw new Error(`选项 ${flag} 缺少参数值`);
  }
  return value;
}

/** 解析正整数选项值。 */
function readNumber(args: string[], index: number, flag: string): number {
  const value = Number(readValue(args, index, flag));
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`选项 ${flag} 需要一个正数`);
  }
  return value;
}

/** 解析 render 子命令参数。 */
function parseRenderArgs(args: string[]): RenderCommandOptions {
  const options: RenderCommandOptions = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    switch (flag) {
      case "--fps":
        options.fps = readNumber(args, ++i, flag);
        break;
      case "--out":
        options.output = readValue(args, ++i, flag);
        break;
      default:
        throw new Error(`未知参数：${flag}`);
    }
  }
  return options;
}

/** 打印用法说明。 */
function printUsage(): void {
  console.log(`用法：frametell render [选项]

选项：
      --fps <帧率>    帧率，默认 30
      --out <文件>    输出视频路径，默认 <项目>/output.mp4`);
}

/** 命令行主入口。 */
async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === "-h" || command === "--help" || !command) {
    printUsage();
    return;
  }
  if (command !== "render") {
    throw new Error(`未知命令：${command}`);
  }

  const options = parseRenderArgs(args);
  const output = await renderProject({
    projectDir: process.cwd(),
    fps: options.fps,
    output: options.output,
    onProgress: (completedSeconds, totalSeconds) => {
      console.log(`渲染进度：${completedSeconds}/${totalSeconds} 秒`);
    },
  });
  console.log(`渲染完成：${output}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
