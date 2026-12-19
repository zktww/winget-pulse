// Match the declared crawler token, including the Chrome-compatible UA.
export const REFLECTION_BOT_RE = /\bReflectionbot\b/i;

export function isReflectionBot(userAgent?: string | null): boolean {
  return REFLECTION_BOT_RE.test(userAgent ?? '');
}
