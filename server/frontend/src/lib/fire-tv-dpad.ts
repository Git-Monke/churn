import { parseHash } from "@/hooks/use-hash-route";
import {
  chooseSpatialTarget,
  directionForKey,
  isBackKey,
  moveTextCaret,
  resolveBackAction,
  type Direction,
  type FocusRect,
  type SpatialCandidate,
} from "@/lib/dpad-navigation";
import { isFireTvDisplay } from "@/lib/fire-tv";

const OVERLAY_SELECTOR = [
  '[data-slot="dialog-content"][data-state="open"]',
  '[data-slot="dropdown-menu-content"][data-state="open"]',
  '[data-slot="dropdown-menu-sub-content"][data-state="open"]',
  '[data-slot="select-content"][data-state="open"]',
  '[data-slot="popover-content"][data-state="open"]',
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  '[role="menu"][data-state="open"]',
  '[role="listbox"][data-state="open"]',
].join(",");

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button",
  "input:not([type='hidden'])",
  "select",
  "textarea",
  "[role='button']",
  "[role='tab']",
  "[role='menuitem']",
  "[role='menuitemcheckbox']",
  "[role='menuitemradio']",
  "[role='option']",
  "[role='switch']",
  "[role='slider']",
  "[role='checkbox']",
  "[role='radio']",
  "[tabindex]",
].join(",");

const INTERACTIVE_ROLE_SELECTOR = [
  "[role='button']",
  "[role='tab']",
  "[role='menuitem']",
  "[role='menuitemcheckbox']",
  "[role='menuitemradio']",
  "[role='option']",
  "[role='switch']",
  "[role='slider']",
  "[role='checkbox']",
  "[role='radio']",
].join(",");

const TEXT_INPUT_TYPES = new Set([
  "text",
  "search",
  "email",
  "password",
  "number",
  "tel",
  "url",
]);

function isVisibleFocusable(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.isConnected) return false;
  if (el.matches(":disabled")) return false;
  if (el.closest("[inert], [hidden], [aria-hidden='true']")) return false;
  if (el.matches("[role='tabpanel'], [data-slot='tabs-content']")) return false;
  if (el.tabIndex < 0 && !el.matches(INTERACTIVE_ROLE_SELECTOR)) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 1 || rect.height <= 1) return false;
  const style = window.getComputedStyle(el);
  return style.display !== "none" && style.visibility !== "hidden";
}

function isFocusable(el: Element | null): el is HTMLElement {
  if (!isVisibleFocusable(el)) return false;
  return el.getAttribute("aria-disabled") !== "true" && !el.hasAttribute("data-disabled");
}

function isOverlayVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findOverlay(): HTMLElement | null {
  const overlays = Array.from(document.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR))
    .filter(isOverlayVisible);
  return overlays[overlays.length - 1] ?? null;
}

function visibleFocusable(scope: ParentNode): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isFocusable);
}

function isEditableText(el: HTMLElement | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) {
    return TEXT_INPUT_TYPES.has(el.type) && !el.readOnly && !el.disabled;
  }
  return el.isContentEditable;
}

function isSliderActive(el: HTMLElement | null): boolean {
  if (!el) return false;
  return (el instanceof HTMLInputElement && el.type === "range") || el.getAttribute("role") === "slider";
}

function toRect(rect: DOMRect): FocusRect {
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
  };
}

function focusElement(el: HTMLElement) {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/**
 * Install the whole-app Fire TV D-pad flow. Spatial navigation only moves
 * focus between real controls; Arrow keys are consumed before Radix/browser
 * handlers can wrap or scroll, while Back closes the topmost layer first.
 */
export function installFireTvDpadFocus(): () => void {
  if (!isFireTvDisplay()) return () => {};

  const routeKey = () => window.location.hash || "#/library";
  const focusMemory = new Map<string, HTMLElement>();
  let routeTimer = 0;
  let autoFrame = 0;
  let autoFocused: HTMLElement | null = null;

  function findLoginBackButton(): HTMLElement | null {
    return (
      Array.from(document.querySelectorAll<HTMLElement>(".login-main [data-dpad-back]"))
        .find(isFocusable) ?? null
    );
  }

  function findInitialFocus(): HTMLElement | null {
    const scope = document.querySelector<HTMLElement>("main") ?? document.body;
    const preferred = Array.from(scope.querySelectorAll<HTMLElement>("[data-dpad-autofocus]"))
      .find(isFocusable);
    return preferred ?? visibleFocusable(scope)[0] ?? null;
  }

  function focusAuto(el: HTMLElement) {
    autoFocused = el;
    focusElement(el);
  }

  function ensureAutoFocus() {
    if (findOverlay()) return;
    if (parseHash(routeKey()).page === "play") return;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (active && isVisibleFocusable(active)) {
      if (active !== autoFocused) return;
      const scope = document.querySelector<HTMLElement>("main") ?? document.body;
      const preferred = Array.from(scope.querySelectorAll<HTMLElement>("[data-dpad-autofocus]"))
        .find(isFocusable);
      if (preferred && preferred !== active) focusAuto(preferred);
      return;
    }
    const target = findInitialFocus();
    if (target) focusAuto(target);
  }

  function scheduleAutoFocus() {
    if (autoFrame !== 0) return;
    autoFrame = window.requestAnimationFrame(() => {
      autoFrame = 0;
      ensureAutoFocus();
    });
  }

  function focusRoute() {
    if (findOverlay()) return;
    autoFocused = null;
    const hash = routeKey();
    const remembered = focusMemory.get(hash);
    if (remembered && isVisibleFocusable(remembered)) {
      focusElement(remembered);
      return;
    }
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (active && isVisibleFocusable(active) && active.closest("main")) return;
    if (parseHash(hash).page === "play") return;
    const target = findInitialFocus();
    if (target) focusAuto(target);
  }

  function playerFocusTarget(playerRoot: HTMLElement): HTMLElement | null {
    const controls = playerRoot.querySelector<HTMLElement>("[data-player-controls]");
    if (!controls) return null;
    const preferred = controls.querySelector<HTMLElement>("[data-dpad-autofocus]");
    if (preferred && isFocusable(preferred)) return preferred;
    return visibleFocusable(controls)[0] ?? null;
  }

  function revealPlayerControls(playerRoot: HTMLElement) {
    const controls = playerRoot.querySelector<HTMLElement>("[data-player-controls]");
    if (controls && controls.hasAttribute("inert")) {
      const frame = playerRoot.querySelector<HTMLElement>(".churn-player-frame");
      frame?.dispatchEvent(new Event("pointermove", { bubbles: true }));
    }
  }

  function focusPlayerWithRetry(playerRoot: HTMLElement, attempts: number) {
    const target = playerFocusTarget(playerRoot);
    if (target) {
      focusElement(target);
      return;
    }
    if (attempts <= 0) return;
    window.requestAnimationFrame(() => {
      if (!playerRoot.isConnected) return;
      focusPlayerWithRetry(playerRoot, attempts - 1);
    });
  }

  function revealAndFocusPlayer(playerRoot: HTMLElement) {
    revealPlayerControls(playerRoot);
    const target = playerFocusTarget(playerRoot);
    if (target) {
      focusElement(target);
      return;
    }
    focusPlayerWithRetry(playerRoot, 2);
  }

  function handleArrow(
    event: KeyboardEvent,
    active: HTMLElement | null,
    overlay: HTMLElement | null,
    direction: Direction,
  ) {
    const editable = isEditableText(active);
    const slider = isSliderActive(active);
    if (editable && active && (direction === "left" || direction === "right")) {
      event.preventDefault();
      event.stopPropagation();
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
        moveTextCaret(active, direction);
      }
      return;
    }
    if (slider && (direction === "left" || direction === "right")) return;

    const moveTo = (target: HTMLElement | null, allowDisabled = false) => {
      if (!target || !(allowDisabled ? isVisibleFocusable(target) : isFocusable(target))) return false;
      event.preventDefault();
      event.stopPropagation();
      focusElement(target);
      return true;
    };

    if (!isVisibleFocusable(active) || (overlay && !overlay.contains(active))) {
      if (overlay) {
        const first = visibleFocusable(overlay)[0];
        if (first) focusElement(first);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const playerRoot = document.querySelector<HTMLElement>("[data-player-root]");
      if (playerRoot) {
        if (direction === "left" || direction === "right") return;
        event.preventDefault();
        revealAndFocusPlayer(playerRoot);
        return;
      }
      const target = findInitialFocus();
      if (target) focusElement(target);
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (!overlay) {
      const searchInput = document.querySelector<HTMLElement>("[data-dpad-search-input]");
      const searchTabs =
        document.querySelector<HTMLElement>("[data-dpad-search-tabs]") ??
        document.querySelector<HTMLElement>("[role='tablist']");
      const isSearchField =
        active === searchInput || active?.getAttribute("aria-label") === "Search movies and series";
      if (isSearchField && direction === "down" && searchTabs) {
        const selected = searchTabs.querySelector<HTMLElement>("[role='tab'][aria-selected='true']");
        const tab = selected && isFocusable(selected) ? selected : (visibleFocusable(searchTabs)[0] ?? null);
        if (moveTo(tab)) return;
      }
      if (direction === "up" && active && searchTabs?.contains(active) && moveTo(searchInput)) {
        return;
      }

      const playerRoot = document.querySelector<HTMLElement>("[data-player-root]");
      if (playerRoot) {
        const controls = playerRoot.querySelector<HTMLElement>("[data-player-controls]");
        const timeline = playerRoot.querySelector<HTMLElement>("[data-dpad-player-timeline]");
        const skipIntro = playerRoot.querySelector<HTMLElement>("[data-dpad-skip-intro]");
        const backLink = playerRoot.querySelector<HTMLElement>("[data-dpad-play-back]");
        const actions = playerRoot.querySelector<HTMLElement>("[data-dpad-player-actions]");
        const libraryLink = document.querySelector<HTMLElement>("[data-dpad-library]");
        const inControls = Boolean(controls && active && controls.contains(active));
        const inActions = Boolean(actions && active && actions.contains(active));
        const onBack = Boolean(active && active === backLink);
        const onLibrary = Boolean(active && active === libraryLink);
        const onTimeline = Boolean(active && active === timeline);
        const onSkipIntro = Boolean(active && active === skipIntro);
        if (direction === "down") {
          if (onLibrary && moveTo(backLink)) return;
          if (onBack) {
            event.preventDefault();
            event.stopPropagation();
            revealAndFocusPlayer(playerRoot);
            return;
          }
          if (onSkipIntro && moveTo(timeline)) return;
          if (inControls) {
            event.preventDefault();
            event.stopPropagation();
            const next = playerRoot.querySelector<HTMLElement>("[data-dpad-play-next]");
            const action =
              next && isFocusable(next)
                ? next
                : actions
                  ? (visibleFocusable(actions)[0] ?? null)
                  : null;
            if (action) focusElement(action);
            return;
          }
        }
        if (direction === "up") {
          if (onBack && moveTo(libraryLink)) return;
          if (onTimeline) {
            if (moveTo(skipIntro) || moveTo(backLink)) return;
          }
          if (onSkipIntro && moveTo(backLink)) return;
          if (inControls) {
            if (moveTo(timeline) || moveTo(skipIntro) || moveTo(backLink)) return;
          }
          if (inActions) {
            event.preventDefault();
            event.stopPropagation();
            revealAndFocusPlayer(playerRoot);
            return;
          }
        }
      }

      const titleBack = document.querySelector<HTMLElement>("[data-dpad-title-back]");
      const titleActions = document.querySelector<HTMLElement>("[data-dpad-title-actions]");
      const picker = document.querySelector<HTMLElement>("[data-dpad-version-picker]");
      const seasonTabs = document.querySelector<HTMLElement>("[data-dpad-season-tabs]");
      const episodeList = document.querySelector<HTMLElement>("[data-dpad-episode-list]");
      const sortTrigger = picker?.querySelector<HTMLElement>("[data-dpad-picker-sort]") ?? null;
      const quality = picker?.querySelector<HTMLElement>("[data-dpad-picker-quality]") ?? null;
      const download = picker?.querySelector<HTMLElement>("[data-dpad-picker-download]") ?? null;
      const cancelDownload = picker?.querySelector<HTMLElement>("[data-dpad-picker-cancel]") ?? null;
      const alternatives = picker?.querySelector<HTMLElement>("[data-dpad-picker-alternatives]") ?? null;
      const firstTitleAction = titleActions ? (visibleFocusable(titleActions)[0] ?? null) : null;
      const selectedSeasonTab = () => {
        if (!seasonTabs) return null;
        const selected = seasonTabs.querySelector<HTMLElement>("[role='tab'][aria-selected='true']");
        return selected && isFocusable(selected) ? selected : (visibleFocusable(seasonTabs)[0] ?? null);
      };
      const selectedQuality = () => {
        if (!quality) return null;
        const selected = quality.querySelector<HTMLElement>("[data-state='on']");
        return selected && isFocusable(selected) ? selected : (visibleFocusable(quality)[0] ?? null);
      };

      if (direction === "down" && active?.closest(".app-header-row") && titleBack) {
        if (moveTo(titleBack)) return;
      }
      if (titleBack && active === titleBack) {
        if (direction === "up" && moveTo(document.querySelector<HTMLElement>("[data-dpad-library]"))) {
          return;
        }
        if (direction === "down" && moveTo(firstTitleAction)) return;
      }
      if (titleActions && active && titleActions.contains(active)) {
        if (direction === "up" && moveTo(titleBack)) return;
        if (
          direction === "down" &&
          (moveTo(cancelDownload ? null : selectedSeasonTab()) ||
            moveTo(cancelDownload) ||
            (picker && moveTo(sortTrigger)))
        ) {
          return;
        }
      }
      if (seasonTabs && active && seasonTabs.contains(active)) {
        if (direction === "up" && (moveTo(firstTitleAction) || moveTo(titleBack))) return;
        if (
          direction === "down" &&
          (moveTo(cancelDownload) ||
            (picker && moveTo(sortTrigger)) ||
            (picker && moveTo(visibleFocusable(picker)[0] ?? null)))
        ) {
          return;
        }
      }
      if (episodeList && active && episodeList.contains(active) && direction === "up") {
        const episodeRow = active.closest("li");
        if (!episodeRow || episodeRow === episodeList.firstElementChild) {
          if (moveTo(selectedSeasonTab())) return;
        }
      }
      if (cancelDownload && active === cancelDownload) {
        if (direction === "up" && (moveTo(firstTitleAction) || moveTo(titleBack))) return;
      }
      if (sortTrigger && active === sortTrigger) {
        if (
          direction === "up" &&
          (moveTo(selectedSeasonTab()) || moveTo(firstTitleAction))
        ) {
          return;
        }
        if (direction === "down" && moveTo(selectedQuality())) return;
      }
      if (quality && active && quality.contains(active)) {
        if (direction === "up" && moveTo(sortTrigger)) return;
        if (direction === "down" && (moveTo(download, true) || moveTo(alternatives))) return;
      }
      if (download && active === download) {
        if (direction === "up" && moveTo(selectedQuality())) return;
        if (direction === "down" && moveTo(alternatives)) return;
      }
      if (alternatives && active === alternatives) {
        if (direction === "up" && (moveTo(download, true) || moveTo(selectedQuality()))) return;
        if (direction === "down") {
          const expanded = alternatives.getAttribute("aria-expanded") === "true";
          const list = document.querySelector<HTMLElement>("#version-picker-alternatives");
          if (expanded && list && moveTo(visibleFocusable(list)[0] ?? null)) return;
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
    }

    const scope: ParentNode =
      overlay ??
      ((direction === "left" || direction === "right")
        ? (active.closest<HTMLElement>("[data-dpad-row], [data-player-controls]") ?? document)
        : document);
    const candidates: SpatialCandidate<HTMLElement>[] = visibleFocusable(scope)
      .filter((el) => el !== active)
      .map((el) => ({ value: el, rect: toRect(el.getBoundingClientRect()) }));
    const selected = chooseSpatialTarget(
      toRect(active.getBoundingClientRect()),
      candidates,
      direction,
    );
    if (selected) {
      event.preventDefault();
      event.stopPropagation();
      focusElement(selected);
      return;
    }
    if (!editable && !slider) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function handleBack(
    event: KeyboardEvent,
    active: HTMLElement | null,
    overlay: HTMLElement | null,
  ) {
    const playerRoot = document.querySelector<HTMLElement>("[data-player-root]");
    const controls = playerRoot?.querySelector<HTMLElement>("[data-player-controls]");
    const loginBack = findLoginBackButton();
    const action = resolveBackAction({
      key: event.key,
      overlayOpen: overlay !== null,
      editable: isEditableText(active),
      onLogin: document.querySelector(".login-main") !== null,
      loginHasBackButton: loginBack !== null,
      inPlayer: playerRoot !== null,
      inPlayerControls: Boolean(active && controls?.contains(active)),
      hash: routeKey(),
    });

    switch (action.kind) {
      case "allow":
        return;
      case "close-overlay":
        event.preventDefault();
        event.stopPropagation();
        overlay?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }),
        );
        return;
      case "blur-input":
      case "blur-player-control":
        event.preventDefault();
        event.stopPropagation();
        active?.blur();
        return;
      case "login-back":
        event.preventDefault();
        event.stopPropagation();
        loginBack?.click();
        return;
      case "navigate":
        event.preventDefault();
        event.stopPropagation();
        window.location.hash = action.hash;
        return;
      case "block":
        event.preventDefault();
        event.stopPropagation();
    }
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.isComposing ||
      !isFireTvDisplay()
    ) {
      return;
    }
    autoFocused = null;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overlay = findOverlay();

    if (isBackKey(event.key)) {
      handleBack(event, active, overlay);
      return;
    }

    const direction = directionForKey(event.key);
    if (direction) {
      handleArrow(event, active, overlay, direction);
      return;
    }

    if (event.key === "Enter" && !overlay && !isFocusable(active)) {
      const playerRoot = document.querySelector<HTMLElement>("[data-player-root]");
      if (playerRoot) {
        event.preventDefault();
        revealAndFocusPlayer(playerRoot);
      }
    }
  }

  function handleHashChange() {
    if (routeTimer !== 0) window.clearTimeout(routeTimer);
    routeTimer = window.setTimeout(() => {
      routeTimer = 0;
      focusRoute();
    }, 0);
  }

  function handleFocusIn(event: FocusEvent) {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target && target !== autoFocused) autoFocused = null;
    if (!target || !isFocusable(target) || findOverlay()) return;
    focusMemory.set(routeKey(), target);
  }

  const observer = new MutationObserver(() => scheduleAutoFocus());
  observer.observe(document.body, { childList: true, subtree: true });

  window.addEventListener("keydown", handleKeyDown, true);
  window.addEventListener("hashchange", handleHashChange);
  document.addEventListener("focusin", handleFocusIn);
  scheduleAutoFocus();

  return () => {
    window.removeEventListener("keydown", handleKeyDown, true);
    window.removeEventListener("hashchange", handleHashChange);
    document.removeEventListener("focusin", handleFocusIn);
    observer.disconnect();
    if (routeTimer !== 0) window.clearTimeout(routeTimer);
    if (autoFrame !== 0) window.cancelAnimationFrame(autoFrame);
  };
}
