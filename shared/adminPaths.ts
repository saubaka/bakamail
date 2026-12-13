export const ADMIN_BASE = "/admin";

export const ADMIN_PAGE_PATHS = {
  overview: `${ADMIN_BASE}/overview`,
  accounts: `${ADMIN_BASE}/accounts`,
  invites: `${ADMIN_BASE}/invites`,
  mailOps: `${ADMIN_BASE}/mail-ops`,
  security: `${ADMIN_BASE}/security`,
  humanCheck: `${ADMIN_BASE}/human-check`,
  bakaid: `${ADMIN_BASE}/bakaid`,
  admins: `${ADMIN_BASE}/admins`,
  system: `${ADMIN_BASE}/system`,
  seo: `${ADMIN_BASE}/seo`,
} as const;

const ADMIN_PATH_SET = new Set<string>(Object.values(ADMIN_PAGE_PATHS));

export function isAdminPath(value: string): boolean {
  try {
    const path = decodeURIComponent(new URL(value, "http://route.invalid").pathname).replace(/\\/g, "/");
    return path === ADMIN_BASE || path.startsWith(`${ADMIN_BASE}/`);
  } catch {
    return false;
  }
}

export function isLegacyAdminPath(value: string): boolean {
  try {
    const path = decodeURIComponent(new URL(value, "http://route.invalid").pathname).replace(/\\/g, "/");
    return /^\/bakaadmin(?:\/|$)/i.test(path);
  } catch {
    return false;
  }
}

export function safeAdminDestination(value: unknown): string {
  const fallback = ADMIN_PAGE_PATHS.overview;
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return fallback;
  if (/[\\\u0000-\u0020\u007f]/.test(value) || /%(?![\da-f]{2})/i.test(value)) return fallback;
  try {
    if (/[\\\u0000-\u001f\u007f]/.test(decodeURIComponent(value))) return fallback;
  } catch {
    return fallback;
  }
  const path = value.split(/[?#]/, 1)[0]!;
  if (!ADMIN_PATH_SET.has(path)) return fallback;
  return value;
}
