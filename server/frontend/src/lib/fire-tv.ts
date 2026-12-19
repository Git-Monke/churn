export const DISPLAY_STORAGE_KEY = "churn-display";

export type DisplayMode = "fire" | "web";

export interface FireTvEnvironment {
  userAgent: string;
  width: number;
  height: number;
  maxTouchPoints?: number;
  search?: string;
  storedDisplay?: string | null;
}

const SILK_RE = /Silk\//;
const AFT_MODEL_RE = /\bAFT[A-Za-z0-9]+\b/;
const KF_MODEL_RE = /\bKF[A-Za-z0-9]+\b/;

export function parseDisplayOverride(search: string): DisplayMode | undefined {
  const value = new URLSearchParams(search).get("display");
  return value === "fire" || value === "web" ? value : undefined;
}

export function resolveDisplayOverride(
  search: string,
  storedDisplay: string | null | undefined,
): DisplayMode | undefined {
  const stored =
    storedDisplay === "fire" || storedDisplay === "web" ? storedDisplay : undefined;
  return parseDisplayOverride(search) ?? stored;
}

export function detectFireTv(environment: FireTvEnvironment): boolean {
  const override = resolveDisplayOverride(
    environment.search ?? "",
    environment.storedDisplay,
  );
  if (override) {
    return override === "fire";
  }

  const userAgent = environment.userAgent;
  if (!SILK_RE.test(userAgent)) {
    return false;
  }
  if (AFT_MODEL_RE.test(userAgent)) {
    return true;
  }
  if (KF_MODEL_RE.test(userAgent)) {
    return false;
  }

  return (
    environment.width > environment.height &&
    environment.width <= 1100 &&
    environment.height <= 700 &&
    (environment.maxTouchPoints ?? 0) === 0
  );
}

/** The inline script has already decided before React renders. */
export function isFireTvDisplay(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.hasAttribute("data-fire-tv")
  );
}
