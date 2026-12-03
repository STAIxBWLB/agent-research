/** Canonical URL and key-like markers for persisted text; path and env rules are caller-specific. */
const URL_KEY_SCANS: readonly (readonly [string, RegExp])[] = [
  ["url", /\b[a-z][a-z0-9+.-]*:\/\/|\b(?:mailto|urn|file|data):/i],
  ["key-like token", /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{12,}|\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{12,}|\bxox[abprs]-[A-Za-z0-9-]{8,}|\bAKIA[0-9A-Z]{12,}|\beyJ[A-Za-z0-9_-]{16,}/],
  ["key-like token", /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/],
];
export function urlOrKeyLike(value: string): string | undefined {
  return URL_KEY_SCANS.find(([, pattern]) => pattern.test(value))?.[0];
}

/** Path rules run on decoded keys and string values, so a boundary is a real character (a raw newline or tab included). */
export const PATH_SCANS: RegExp[] = [
  // POSIX: `/` or `~/` not preceded by a letter, digit or underscore; units such as tokens/s keep a word character there.
  /(?<![\p{L}\p{N}_])(?:\/|~\/)/u,
  /\b[A-Za-z]:\\/,
  // Windows root-relative (\Users\x), bare \ and UNC (\\server): any backslash not preceded by a word character or backslash.
  /(?<![\p{L}\p{N}_\\])\\/u,
];
export const ENV_VALUE = /(?<![A-Za-z0-9_])[A-Za-z_][A-Za-z0-9_]*=[^\s"]/;
/** The first path, URL, key-like token or env assignment in one persisted string, or undefined. */
export function persistedTextMarker(value: string): string | undefined {
  const marker = urlOrKeyLike(value);
  if (marker) return marker;
  if (PATH_SCANS.some(pattern => pattern.test(value))) return "absolute path";
  return ENV_VALUE.test(value) ? "env value" : undefined;
}
