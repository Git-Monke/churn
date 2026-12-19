import { parseHash, showHash } from "@/hooks/use-hash-route";

export type Direction = "up" | "down" | "left" | "right";

export interface FocusRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface SpatialCandidate<T> {
  value: T;
  rect: FocusRect;
}

const ARROW_DIRECTIONS: Record<string, Direction> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

const BACK_KEYS = new Set(["Escape", "Backspace", "GoBack", "BrowserBack", "XF86Back"]);

export function directionForKey(key: string): Direction | undefined {
  return ARROW_DIRECTIONS[key];
}

export function isBackKey(key: string): boolean {
  return BACK_KEYS.has(key);
}

/**
 * Pick the nearest focus candidate in `direction`. Items in the same row or
 * column beat diagonal ones; there is no wrap-around, so the end of a row is a
 * real edge instead of a trap.
 */
export function chooseSpatialTarget<T>(
  origin: FocusRect,
  candidates: readonly SpatialCandidate<T>[],
  direction: Direction,
): T | undefined {
  const originX = (origin.left + origin.right) / 2;
  const originY = (origin.top + origin.bottom) / 2;
  let alignedBest: { value: T; cross: number; primary: number } | undefined;
  let best: { value: T; score: number; cross: number; primary: number } | undefined;

  for (const candidate of candidates) {
    const { rect } = candidate;
    if (rect.right <= rect.left || rect.bottom <= rect.top) continue;
    const centerX = (rect.left + rect.right) / 2;
    const centerY = (rect.top + rect.bottom) / 2;
    const dx = centerX - originX;
    const dy = centerY - originY;
    let primary: number;
    let cross: number;
    let aligned: boolean;
    if (direction === "right") {
      primary = dx;
      cross = Math.abs(dy);
      aligned = rect.top < origin.bottom && rect.bottom > origin.top;
    } else if (direction === "left") {
      primary = -dx;
      cross = Math.abs(dy);
      aligned = rect.top < origin.bottom && rect.bottom > origin.top;
    } else if (direction === "down") {
      primary = dy;
      cross = Math.abs(dx);
      aligned = rect.left < origin.right && rect.right > origin.left;
    } else {
      primary = -dy;
      cross = Math.abs(dx);
      aligned = rect.left < origin.right && rect.right > origin.left;
    }
    if (primary <= 0.5) continue;
    if (
      aligned &&
      (!alignedBest ||
        primary < alignedBest.primary ||
        (primary === alignedBest.primary && cross < alignedBest.cross))
    ) {
      alignedBest = { value: candidate.value, cross, primary };
    }
    const score = primary + cross * 2;
    if (
      !best ||
      score < best.score ||
      (score === best.score && cross < best.cross) ||
      (score === best.score && cross === best.cross && primary < best.primary)
    ) {
      best = { value: candidate.value, score, cross, primary };
    }
  }
  return alignedBest?.value ?? best?.value;
}

export interface CaretTarget {
  readonly value: string;
  readonly selectionStart: number | null;
  readonly selectionEnd: number | null;
  setSelectionRange(start: number, end: number): void;
}

/** Keep left/right inside text fields instead of leaking to native Silk navigation. */
export function moveTextCaret(target: CaretTarget, direction: "left" | "right"): void {
  const start = target.selectionStart;
  if (start === null) return;
  const end = target.selectionEnd ?? start;
  const next =
    start !== end
      ? direction === "left"
        ? start
        : end
      : Math.max(0, Math.min(target.value.length, start + (direction === "left" ? -1 : 1)));
  target.setSelectionRange(next, next);
}

export type BackAction =
  | { kind: "allow" }
  | { kind: "close-overlay" }
  | { kind: "blur-input" }
  | { kind: "login-back" }
  | { kind: "blur-player-control" }
  | { kind: "navigate"; hash: string }
  | { kind: "block" };

export interface BackContext {
  key: string;
  overlayOpen: boolean;
  editable: boolean;
  onLogin: boolean;
  loginHasBackButton: boolean;
  inPlayer: boolean;
  inPlayerControls: boolean;
  hash: string;
}

/** Where the remote's Back button should land for the current app route. */
export function routeBackHash(hash: string): string | null {
  const route = parseHash(hash);
  if (route.page === "library") return null;
  if (route.page === "play") {
    return route.from
      ? showHash(route.from.source, route.from.id, route.from.season)
      : "#/library";
  }
  return "#/library";
}

export function resolveBackAction(context: BackContext): BackAction {
  if (context.key === "Backspace" && context.editable) return { kind: "allow" };

  if (context.overlayOpen) {
    if (context.key === "Escape") return { kind: "allow" };
    return { kind: "close-overlay" };
  }

  if (context.key === "Escape" && context.editable) return { kind: "allow" };
  if (context.editable) {
    return context.onLogin && context.loginHasBackButton
      ? { kind: "login-back" }
      : { kind: "blur-input" };
  }

  if (context.onLogin) {
    return context.loginHasBackButton ? { kind: "login-back" } : { kind: "block" };
  }

  if (context.inPlayerControls) return { kind: "blur-player-control" };

  if (context.inPlayer) {
    const hash = routeBackHash(context.hash);
    return hash ? { kind: "navigate", hash } : { kind: "block" };
  }

  const hash = routeBackHash(context.hash);
  return hash ? { kind: "navigate", hash } : { kind: "block" };
}
