/**
 * render.ts —— 渲染主干（运行于 Node.js）。
 *
 * 把整条出片链路串起来：
 * 1. 在项目目录确保 engine 软链接存在（不复制引擎代码），用无头浏览器直接以 file:// 打开项目 HTML；
 * 2. 通过 Playwright 的 browser.newPage() 建页，再取 page.context().newCDPSession(page) 作为 CDP 通道；
 * 3. 逐帧通过 CDP 调用页面里的 renderStage(seconds)，再用 Page.captureScreenshot 截取
 *    带精确 clip 的 JPEG 字节；
 * 4. 把每帧 JPEG 顺着管道递给 ffmpeg 编码成视频，并对管道做背压限速。
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { chromium, type CDPSession } from "playwright-core";
import { findFfmpegPath, findHeadlessBrowserPath } from "./binds.js";
import { ENGINE_LINK_NAME, linkEngine } from "./project.js";

/** 视频/画布宽度（像素） */
const VIDEO_WIDTH = 1920;

/** 视频/画布高度（像素） */
const VIDEO_HEIGHT = 1080;

/** 默认帧率 */
const DEFAULT_FPS = 30;

/** 默认渲染总时长（秒），与 stage 进度条总时长保持一致 */
const DEFAULT_DURATION_SECONDS = 60;

/** 默认 JPEG 截图质量（1-100） */
const DEFAULT_JPEG_QUALITY = 92;

/** 页面内引擎渲染模块的相对路径（相对于项目 HTML，经 engine 软链接访问） */
const RUNTIME_MODULE_PATH = `./${ENGINE_LINK_NAME}/dist/runtime/stage.js`;

/** 渲染参数 */
export interface RenderOptions {
  /** 项目目录：页面 HTML 与 engine 软链接所在目录（软链接不存在时自动创建） */
  projectDir: string;
  /** 页面 HTML 文件名（相对于项目目录），默认 "index.html" */
  htmlFile?: string;
  /** 输出视频路径，默认 <projectDir>/output.mp4 */
  output?: string;
  /** 帧率，默认 30 */
  fps?: number;
  /** 渲染总时长（秒），默认 60 */
  durationSeconds?: number;
  /** JPEG 截图质量（1-100），默认 92 */
  quality?: number;
  /** 进度回调：每完成一秒视频帧触发一次，参数为已完成秒数与总秒数 */
  onProgress?: (completedSeconds: number, totalSeconds: number) => void;
}

/**
 * 在页面中调用 runtime 的 renderStage(seconds)，让画布渲染到指定秒数。
 * 通过动态 import 加载引擎模块（同一 URL 只初始化一次，后续帧复用同一模块实例与同一张画布）。
 */
async function callRenderStage(cdp: CDPSession, seconds: number): Promise<void> {
  const expression = `(async () => {
    const { renderStage } = await import(${JSON.stringify(RUNTIME_MODULE_PATH)});
    renderStage(${seconds});
  })()`;

  const result = (await cdp.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
  })) as {
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  };

  if (result.exceptionDetails) {
    const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "未知错误";
    throw new Error(`页面渲染第 ${seconds} 秒失败：${detail}`);
  }
}

/** 通过 CDP 截取 1920×1080 画面并转为 JPEG 字节。 */
async function captureFrame(cdp: CDPSession, quality: number): Promise<Buffer> {
  const { data } = (await cdp.send("Page.captureScreenshot", {
    format: "jpeg",
    quality,
    // 精确裁剪 1920×1080 区域：不传 clip 时截的是整个窗口表面，窗口边框/标题栏会占掉一部分高度，
    // 画面尺寸不一致，最终视频底部会出现黑边
    clip: { x: 0, y: 0, width: VIDEO_WIDTH, height: VIDEO_HEIGHT, scale: 1 },
    captureBeyondViewport: false,
    fromSurface: true,
  })) as { data: string };

  return Buffer.from(data, "base64");
}

/**
 * 向 ffmpeg 标准输入写入一帧 JPEG，并实现管道背压（限速）。
 * write 返回 false 表示管道缓冲区已满（ffmpeg 处理速度慢于浏览器截图），
 * 此时暂停写入并等待 drain 事件，避免未消费的帧堆积在内存中导致内存溢出。
 */
function writeFrame(stdin: Writable, frame: Buffer): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const onError = (error: Error) => {
      stdin.off("drain", onDrain);
      reject(error);
    };
    const onDrain = () => {
      stdin.off("error", onError);
      resolvePromise();
    };

    stdin.once("error", onError);
    if (stdin.write(frame)) {
      stdin.off("error", onError);
      resolvePromise();
      return;
    }
    stdin.once("drain", onDrain);
  });
}

/** 等待子进程结束；退出码非 0 时带上最近的标准错误输出一起抛错。 */
function waitForProcessExit(child: ChildProcess, name: string): Promise<void> {
  let stderr = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-4000);
  });

  return new Promise((resolvePromise, reject) => {
    child.once("error", (error) => reject(error));
    child.once("close", (code, signal) => {
      if (code === 0) {
        resolvePromise();
      } else {
        reject(new Error(`${name} 退出异常（code=${code}, signal=${signal}）：\n${stderr.trim()}`));
      }
    });
  });
}

/** 结束子进程并等待其退出（最多等 3 秒，超时不再等待）。 */
function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolvePromise) => {
    const timer = setTimeout(resolvePromise, 3000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolvePromise();
    });
    child.kill();
  });
}

/**
 * 把项目页面渲染成视频。
 *
 * 逐帧流程：调用 renderStage(秒) → CDP 截取 JPEG → 经背压限速写入 ffmpeg 管道。
 * 第 i 帧对应的时间为 i / fps，总帧数为 round(durationSeconds * fps)。
 *
 * @returns 输出视频文件的绝对路径
 */
export async function renderProject(options: RenderOptions): Promise<string> {
  const projectDir = resolve(options.projectDir);
  const htmlFile = options.htmlFile ?? "index.html";
  const output = resolve(options.output ?? join(projectDir, "output.mp4"));
  const fps = options.fps ?? DEFAULT_FPS;
  const durationSeconds = options.durationSeconds ?? DEFAULT_DURATION_SECONDS;
  const quality = options.quality ?? DEFAULT_JPEG_QUALITY;
  const totalFrames = Math.round(durationSeconds * fps);

  if (!Number.isFinite(fps) || fps <= 0) {
    throw new Error("fps 必须为正数");
  }
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error("durationSeconds 必须为正数");
  }
  const htmlPath = join(projectDir, htmlFile);
  if (!existsSync(htmlPath)) {
    throw new Error(`项目页面不存在：${htmlPath}`);
  }

  const browserPath = findHeadlessBrowserPath();
  if (!browserPath) {
    throw new Error("未找到可用的无头浏览器，请安装 Chrome/Chromium/Edge 或设置 CHROME_PATH");
  }
  const ffmpegPath = findFfmpegPath();
  if (!ffmpegPath) {
    throw new Error("未找到 ffmpeg，请安装并加入 PATH 或设置 FFMPEG_PATH");
  }

  // 项目 HTML 通过软链接直接加载引擎包，不用把引擎代码拷贝进项目
  linkEngine(projectDir);
  mkdirSync(dirname(output), { recursive: true });

  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let cdp: CDPSession | undefined;
  let ffmpeg: ChildProcess | undefined;
  let ffmpegDone: Promise<void> | undefined;

  try {
    browser = await chromium.launch({
      executablePath: browserPath,
      headless: true,
      args: [
        `--window-size=${VIDEO_WIDTH},${VIDEO_HEIGHT}`,
        "--force-device-scale-factor=1",
        "--hide-scrollbars",
        "--mute-audio",
        "--disable-gpu",
        // file:// 下 ES 模块默认被 CORS 拦截，放行后项目 HTML 才能加载 engine 软链接里的脚本
        "--allow-file-access-from-files",
      ],
    });

    const page = await browser.newPage({
      viewport: { width: VIDEO_WIDTH, height: VIDEO_HEIGHT },
      deviceScaleFactor: 1,
    });
    cdp = await page.context().newCDPSession(page);

    await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "load" });

    ffmpeg = spawn(
      ffmpegPath,
      [
        "-y",
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "-framerate",
        String(fps),
        "-i",
        "-",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-r",
        String(fps),
        output,
      ],
      { stdio: ["pipe", "ignore", "pipe"] },
    );
    ffmpegDone = waitForProcessExit(ffmpeg, "ffmpeg");

    const stdin = ffmpeg.stdin;
    if (!stdin) {
      throw new Error("无法打开 ffmpeg 的标准输入管道");
    }

    let reportedSeconds = 0;
    for (let frameIndex = 0; frameIndex < totalFrames; frameIndex++) {
      const seconds = frameIndex / fps;
      await callRenderStage(cdp, seconds);
      const frame = await captureFrame(cdp, quality);
      await writeFrame(stdin, frame);

      // 每完成一整秒的帧就触发一次进度回调
      const completedSeconds = Math.floor((frameIndex + 1) / fps);
      if (completedSeconds > reportedSeconds) {
        reportedSeconds = completedSeconds;
        options.onProgress?.(completedSeconds, durationSeconds);
      }
    }

    stdin.end();
    await ffmpegDone;
    return output;
  } finally {
    if (cdp) {
      await cdp.detach().catch(() => undefined);
    }
    if (browser) {
      await browser.close().catch(() => undefined);
    }
    if (ffmpeg) {
      ffmpeg.stdin?.destroy();
      await stopProcess(ffmpeg);
    }
    // 吞掉清理阶段 ffmpeg 的退出异常，避免覆盖主流程抛出的错误
    await ffmpegDone?.catch(() => undefined);
  }
}
