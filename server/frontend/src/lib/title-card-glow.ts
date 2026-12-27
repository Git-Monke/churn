import type { PointerEvent } from "react";

/** Places the card's shine near the pointer so the border brightens locally. */
export function trackTitleCardGlow(event: PointerEvent<HTMLElement>): void {
  const rect = event.currentTarget.getBoundingClientRect();
  event.currentTarget.style.setProperty(
    "--title-shine-x",
    `${((event.clientX - rect.left) / rect.width) * 100}%`,
  );
  event.currentTarget.style.setProperty(
    "--title-shine-y",
    `${((event.clientY - rect.top) / rect.height) * 100}%`,
  );
}
