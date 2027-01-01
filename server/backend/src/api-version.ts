// API contract version, independent of the Churn release number.
export const API_VERSION = 1;
export const VERSIONED_API_PREFIX = `/api/v${API_VERSION}`;

// Rewrite before routing and authentication. Only match a complete path
// segment, leaving query strings and encoded path components untouched.
export function routeUrlFor(url: string): string {
  if (url.startsWith(`${VERSIONED_API_PREFIX}/`)) {
    return `/api${url.slice(VERSIONED_API_PREFIX.length)}`;
  }
  return url;
}
