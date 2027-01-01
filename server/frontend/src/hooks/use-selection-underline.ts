import { useLayoutEffect, useRef, type MouseEvent } from "react";

/** Keep the indicator aligned even as labels or the viewport resize. */
export function useSelectionUnderline<T extends HTMLElement>(selected: string | number | null, scroll = false) {
  const track = useRef<T>(null);
  const indicator = useRef<HTMLSpanElement>(null);
  const animate = useRef(false);
  const hovered = useRef<HTMLElement | null>(null);
  const positionTo = useRef<(item: HTMLElement | null, animateMove: boolean) => void>(() => {});

  useLayoutEffect(() => {
    const container = track.current;
    const line = indicator.current;
    if (!container || !line) return;

    const activeItem = () =>
      container.querySelector<HTMLElement>("[data-underline-active]");

    const position = (item: HTMLElement | null, animateMove: boolean) => {
      if (!item) {
        line.hidden = true;
        return;
      }
      const old = line.getBoundingClientRect();
      const canMove = animateMove && !line.hidden && old.width > 0
        && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      line.getAnimations().forEach((animation) => animation.cancel());
      line.hidden = false;
      line.dataset.selection = item.hasAttribute("data-underline-active") ? "active" : "preview";
      line.style.left = `${item.offsetLeft}px`;
      line.style.top = `${item.offsetTop + item.offsetHeight - 2}px`;
      line.style.width = `${item.offsetWidth}px`;
      const next = line.getBoundingClientRect();
      if (canMove && next.width > 0 && Math.abs(old.top - next.top) < 2) {
        line.animate(
          [{ transform: `translateX(${old.left - next.left}px) scaleX(${old.width / next.width})` },
            { transform: "translateX(0) scaleX(1)" }],
          { duration: 160, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
        );
      }
    };
    positionTo.current = position;

    const selectedItem = activeItem();
    if (scroll && selectedItem) {
      const left = selectedItem.offsetLeft;
      const right = left + selectedItem.offsetWidth;
      if (left < container.scrollLeft) container.scrollLeft = left;
      else if (right > container.scrollLeft + container.clientWidth) {
        container.scrollLeft = right - container.clientWidth;
      }
    }
    position(hovered.current ?? selectedItem, animate.current);
    animate.current = false;

    const observer = new ResizeObserver(() => {
      const item = hovered.current ?? activeItem();
      if (!item) {
        line.hidden = true;
        return;
      }
      if (line.offsetLeft !== item.offsetLeft || line.offsetWidth !== item.offsetWidth ||
          line.offsetTop !== item.offsetTop + item.offsetHeight - 2) position(item, false);
    });
    observer.observe(container);
    container
      .querySelectorAll<HTMLElement>("[data-underline-tab], [data-underline-active]")
      .forEach((item) => observer.observe(item));
    return () => observer.disconnect();
  }, [scroll, selected]);

  function onClick(event: MouseEvent, changesSelection: boolean) {
    animate.current = changesSelection && event.detail > 0 && !event.altKey &&
      !event.ctrlKey && !event.metaKey && !event.shiftKey;
    hovered.current = null;
  }

  function onMouseOver(event: MouseEvent<HTMLElement>) {
    if (!(event.target instanceof Element)) return;
    const item = event.target.closest<HTMLElement>("[data-underline-tab]");
    if (!item || !track.current?.contains(item) || hovered.current === item) return;
    hovered.current = item;
    positionTo.current(item, true);
  }

  function onMouseLeave() {
    if (!hovered.current) return;
    hovered.current = null;
    const active = track.current?.querySelector<HTMLElement>("[data-underline-active]") ?? null;
    positionTo.current(active, true);
  }

  return { track, indicator, onClick, onMouseOver, onMouseLeave };
}
