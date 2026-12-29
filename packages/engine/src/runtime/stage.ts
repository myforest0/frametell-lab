/**
 * stage.ts —— 舞台渲染模块（运行于浏览器）。
 *
 * 职责：在页面中创建一张 1920×1080 的画布，画布上绘制一个暖色调卡片和一条进度条。
 * 渲染入口 renderStage(seconds) 是确定性渲染：每一帧都从空白画布出发，
 * 只根据传入的 seconds 计算并绘制全部元素，不依赖上一帧状态，
 * 因此传入相同的秒数永远得到完全相同的画面。
 */

/** 画布宽度（像素） */
export const STAGE_WIDTH = 1920;

/** 画布高度（像素） */
export const STAGE_HEIGHT = 1080;

/** 进度条对应的总时长（秒），超过该值的秒数按总时长（100% 进度）处理 */
export const STAGE_DURATION_SECONDS = 60;

/** 卡片布局参数 */
const CARD = {
  width: 1200,
  height: 520,
  radius: 36,
  shadowBlur: 60,
  shadowOffsetY: 24,
};

/** 进度条布局参数 */
const PROGRESS = {
  width: 1200,
  height: 24,
  radius: 12,
  /** 进度条与卡片之间的垂直间距 */
  gap: 96,
};

/** 画面主体（卡片 + 进度条）整体垂直居中时的起始纵坐标 */
const CARD_Y = (STAGE_HEIGHT - (CARD.height + PROGRESS.gap + PROGRESS.height)) / 2;
/** 卡片左上角横坐标（水平居中） */
const CARD_X = (STAGE_WIDTH - CARD.width) / 2;
/** 进度条左上角坐标 */
const PROGRESS_Y = CARD_Y + CARD.height + PROGRESS.gap;
const PROGRESS_X = (STAGE_WIDTH - PROGRESS.width) / 2;

/** 模块内缓存的画布元素与 2D 上下文，保证页面上只有一张画布 */
let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;

/**
 * 确保画布已创建并挂载到页面。
 * 首次调用时创建 1920×1080 的 canvas 并去掉页面默认边距；
 * 若画布被移出文档（页面被重置）则重新挂载。
 */
function ensureStage(): CanvasRenderingContext2D {
  if (canvas && ctx && canvas.isConnected) {
    return ctx;
  }

  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.width = STAGE_WIDTH;
    canvas.height = STAGE_HEIGHT;
    canvas.style.cssText = "display:block;width:1920px;height:1080px;";
    // 页面只用于展示这张画布，去掉默认边距与滚动条，避免出现留白
    document.documentElement.style.margin = "0";
    document.documentElement.style.overflow = "hidden";
    document.body.style.margin = "0";
    document.body.style.background = "#f6dcc0";
  }
  document.body.appendChild(canvas);

  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("当前浏览器不支持 Canvas 2D 绘制");
  }
  ctx = context;
  return ctx;
}

/**
 * 把传入的秒数规整到 [0, STAGE_DURATION_SECONDS] 区间。
 * 非有限数字（NaN、Infinity）按 0 处理，保证任何输入都有确定的输出。
 */
function normalizeSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) {
    return 0;
  }
  return Math.min(Math.max(seconds, 0), STAGE_DURATION_SECONDS);
}

/** 绘制铺满画布的暖色渐变背景。 */
function drawBackground(target: CanvasRenderingContext2D): void {
  const gradient = target.createLinearGradient(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
  gradient.addColorStop(0, "#fdf1e3");
  gradient.addColorStop(1, "#f6dcc0");
  target.fillStyle = gradient;
  target.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
}

/** 在画布中部绘制一块暖色调的圆角卡片。 */
function drawCard(target: CanvasRenderingContext2D): void {
  target.save();

  // 单独设置阴影，让卡片带一层柔和的暖色投影
  target.shadowColor = "rgba(176, 88, 36, 0.28)";
  target.shadowBlur = CARD.shadowBlur;
  target.shadowOffsetY = CARD.shadowOffsetY;

  const gradient = target.createLinearGradient(CARD_X, CARD_Y, CARD_X + CARD.width, CARD_Y + CARD.height);
  gradient.addColorStop(0, "#ffc078");
  gradient.addColorStop(1, "#ff8a4c");
  target.fillStyle = gradient;

  target.beginPath();
  target.roundRect(CARD_X, CARD_Y, CARD.width, CARD.height, CARD.radius);
  target.fill();

  target.restore();
}

/**
 * 绘制进度条。
 * 先画整条浅色轨道，再按 progress（0~1）计算填充宽度画已完成部分；
 * 填充宽度完全由 progress 决定，为 0 时只画轨道。
 */
function drawProgressBar(target: CanvasRenderingContext2D, progress: number): void {
  // 轨道
  target.fillStyle = "rgba(255, 255, 255, 0.65)";
  target.beginPath();
  target.roundRect(PROGRESS_X, PROGRESS_Y, PROGRESS.width, PROGRESS.height, PROGRESS.radius);
  target.fill();

  // 已完成部分
  const fillWidth = PROGRESS.width * progress;
  if (fillWidth <= 0) {
    return;
  }

  const gradient = target.createLinearGradient(PROGRESS_X, PROGRESS_Y, PROGRESS_X + PROGRESS.width, PROGRESS_Y);
  gradient.addColorStop(0, "#ffa94d");
  gradient.addColorStop(1, "#e8590c");
  target.fillStyle = gradient;

  target.beginPath();
  target.roundRect(PROGRESS_X, PROGRESS_Y, fillWidth, PROGRESS.height, PROGRESS.radius);
  target.fill();
}

/**
 * 渲染第 seconds 秒的舞台画面。
 *
 * 该函数是确定性的：每次调用都会完整重绘背景、卡片和进度条，
 * 不读取上一帧的任何绘制状态，也不使用随机数或系统时间，
 * 所以相同 seconds 永远得到完全相同的画面。
 *
 * @param seconds 时间轴上的秒数，负数按 0 处理，超过总时长按总时长处理
 */
export function renderStage(seconds: number): void {
  const context = ensureStage();
  const current = normalizeSeconds(seconds);

  drawBackground(context);
  drawCard(context);
  drawProgressBar(context, current / STAGE_DURATION_SECONDS);
}

/**
 * 启动舞台：页面加载完成后默认渲染第 0 秒。
 * 若脚本在 DOM 尚未就绪时执行，则等待 DOMContentLoaded 后再渲染。
 */
function bootstrapStage(): void {
  renderStage(0);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrapStage, { once: true });
} else {
  bootstrapStage();
}
