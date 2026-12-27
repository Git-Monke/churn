const POSTER_WIDTHS = [240, 360, 480, 720, 960, 1280, 1920] as const;

/**
 * Both image proxies accept maxWidth; let the browser pick the candidate that
 * matches displayed size × devicePixelRatio instead of full-resolution art.
 */
export function posterImageProps(
  url: string | undefined,
  sizes: string,
): { srcSet?: string; sizes?: string } {
  if (
    !url?.startsWith("/api/library/images/") &&
    !url?.startsWith("/api/search/images/")
  ) {
    return {};
  }
  const image = new URL(url, "http://churn.local");
  const srcSet = POSTER_WIDTHS.map((width) => {
    const params = new URLSearchParams(image.search);
    params.set("maxWidth", String(width));
    return `${image.pathname}?${params.toString()} ${width}w`;
  }).join(", ");
  return { srcSet, sizes };
}
