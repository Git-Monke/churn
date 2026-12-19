const POSTER_WIDTHS = [240, 360, 480, 720, 960, 1280, 1920] as const;

/**
 * The library image proxy accepts maxWidth; let the browser pick the candidate
 * that matches displayed size × devicePixelRatio. Search artwork is proxied
 * from Sonarr/Radarr and has no sizing parameters, so leave it alone.
 */
export function posterImageProps(
  url: string | undefined,
  sizes: string,
): { srcSet?: string; sizes?: string } {
  if (!url?.startsWith("/api/library/images/")) {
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
