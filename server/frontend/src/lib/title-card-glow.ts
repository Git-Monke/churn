import type { PointerEvent } from "react";

const pending = new WeakMap<HTMLElement, { x: number; y: number }>();
const lastWritten = new WeakMap<HTMLElement, { x: string; y: string }>();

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
    if (prev && prev.x === x && prev.y === y) return;
    lastWritten.set(el, { x, y });
    el.style.setProperty("--title-shine-x", x);
    el.style.setProperty("--title-shine-y", y);
  });
}
