import type { PointerEvent } from "react";

const pending = new WeakMap<HTMLElement, { x: number; y: number }>();
const lastWritten = new WeakMap<HTMLElement, { x: string; y: string }>();
const averageColors = new WeakMap<HTMLImageElement, string>();
let sampleCanvas: HTMLCanvasElement | null = null;
let sampleContext: CanvasRenderingContext2D | null = null;

/** Places the card's shine near the pointer so the border brightens locally. */
export function trackTitleCardGlow(event: PointerEvent<HTMLElement>): void {
  if (event.pointerType === "touch") return;
  const el = event.currentTarget;
  const existing = pending.get(el);
  if (existing) {
    existing.x = event.clientX;
    existing.y = event.clientY;
    return;
  }

  const point = { x: event.clientX, y: event.clientY };
  pending.set(el, point);
  requestAnimationFrame(() => {
    pending.delete(el);
    if (!el.isConnected) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const percent = (value: number) => Math.min(100, Math.max(0, value));
    const x = `${percent(((point.x - rect.left) / rect.width) * 100).toFixed(1)}%`;
    const y = `${percent(((point.y - rect.top) / rect.height) * 100).toFixed(1)}%`;
    const prev = lastWritten.get(el);
    if (!prev || prev.x !== x || prev.y !== y) {
      lastWritten.set(el, { x, y });
      el.style.setProperty("--title-shine-x", x);
      el.style.setProperty("--title-shine-y", y);
    }
    applyThumbnailColor(el);
  });
}

function applyThumbnailColor(card: HTMLElement): void {
  const image = card.querySelector("img");
  if (!image || !image.complete || image.naturalWidth === 0) return;

  const cached = averageColors.get(image);
  if (cached) {
    card.style.setProperty("--title-shine-color", cached);
    return;
  }

  if (!sampleContext) {
    sampleCanvas = document.createElement("canvas");
    sampleCanvas.width = 16;
    sampleCanvas.height = 16;
    sampleContext = sampleCanvas.getContext("2d", { willReadFrequently: true });
  }
  if (!sampleContext) return;

  try {
    sampleContext.clearRect(0, 0, 16, 16);
    sampleContext.drawImage(image, 0, 0, 16, 16);
    const pixels = sampleContext.getImageData(0, 0, 16, 16).data;
    let red = 0;
    let green = 0;
    let blue = 0;
    let weight = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      const alpha = pixels[index + 3] ?? 0;
      if (alpha === 0) continue;
      red += (pixels[index] ?? 0) * alpha;
      green += (pixels[index + 1] ?? 0) * alpha;
      blue += (pixels[index + 2] ?? 0) * alpha;
      weight += alpha;
    }
    if (weight === 0) return;
    const [brightRed, brightGreen, brightBlue] = brightenAverage(
      red / weight,
      green / weight,
      blue / weight,
    );
    const color = `${brightRed} ${brightGreen} ${brightBlue}`;
    averageColors.set(image, color);
    card.style.setProperty("--title-shine-color", color);
  } catch {
    // Cross-origin artwork cannot be read; the border keeps its last colour.
  }
}

function brightenAverage(red: number, green: number, blue: number): [number, number, number] {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  if (max === min) {
    const gray = Math.round(Math.max(lightness, 0.7) * 255);
    return [gray, gray, gray];
  }

  const delta = max - min;
  const saturation =
    lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let hue: number;
  if (max === r) hue = (g - b) / delta + (g < b ? 6 : 0);
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  hue /= 6;

  const brightLightness = Math.min(0.84, Math.max(lightness, 0.68));
  const brightSaturation = Math.min(1, saturation * 1.1);
  return hslToRgb(hue, brightSaturation, brightLightness);
}

function hslToRgb(hue: number, saturation: number, lightness: number): [number, number, number] {
  if (saturation === 0) {
    const gray = Math.round(lightness * 255);
    return [gray, gray, gray];
  }
  const q =
    lightness < 0.5
      ? lightness * (1 + saturation)
      : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;
  const channel = (t: number) => {
    let value = t;
    if (value < 0) value += 1;
    if (value > 1) value -= 1;
    if (value < 1 / 6) return p + (q - p) * 6 * value;
    if (value < 1 / 2) return q;
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
    return p;
  };
  return [
    Math.round(channel(hue + 1 / 3) * 255),
    Math.round(channel(hue) * 255),
    Math.round(channel(hue - 1 / 3) * 255),
  ];
}
