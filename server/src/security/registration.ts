import { config } from "../config.ts";
import { db, getIntSetting, getSetting, nowIso } from "../db.ts";
import { activeBakaId } from "../bakaid/settings.ts";
import { attemptCount } from "./rateLimit.ts";

/** 注册模式：invite 凭邀请码；bakaid 先用 Baka ID 验证身份，一个 Baka ID 开通一个邮箱，不用邀请码；closed 不开放 */
export type RegistrationMode = "invite" | "bakaid" | "closed";
export const REGISTRATION_MODES: readonly RegistrationMode[] = ["invite", "bakaid", "closed"];

export function registrationMode(): RegistrationMode {
  const value = getSetting("registration_mode", "invite");
  return (REGISTRATION_MODES as readonly string[]).includes(value) ? value as RegistrationMode : "invite";
}

/** 实际生效的模式：选了仅 Baka ID、但 Baka ID 登录没有开启时，等于不开放 */
export function effectiveRegistrationMode(): RegistrationMode {
  const mode = registrationMode();
  return mode === "bakaid" && !activeBakaId() ? "closed" : mode;
}

/** 写进页面的注册模式（首屏就用对的文字，不等接口） */
export function registrationScript(): string {
  return `<script id="bm-register" type="application/json">${JSON.stringify({ mode: effectiveRegistrationMode() })}</script>`;
}

export const REGISTER_REASON_MAX_LENGTH = 500;
export const REGISTER_REASON_MAX_LINKS = 2;

export function registrationReasonProblem(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string") return "申请理由格式不正确";
  if (value.length > REGISTER_REASON_MAX_LENGTH) return "申请理由最多 500 个字符";
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return "申请理由含有不支持的控制字符";
  const links = value.match(/(?:[a-z][a-z\d+.-]{1,20}:\/\/|mailto:|www\.)[^\s<>]+/gi) ?? [];
  return links.length > REGISTER_REASON_MAX_LINKS ? "申请理由最多包含 2 个链接" : null;
}

export function registrationLimits(): { perHour: number; perDay: number } {
  return {
    perHour: Math.min(100, Math.max(1, getIntSetting("register_max_per_hour", config.security.registerMaxPerHour))),
    perDay: Math.min(1000, Math.max(1, getIntSetting("register_max_per_day", config.security.registerMaxPerDay))),
  };
}

export function reserveRegistrationAttempt(identity: string, account: string):
  | { attemptId: number; limited: false }
  | { limited: true; window: "hour" | "day"; retryAfterSeconds: number } {
  const now = Date.now();
  const limits = registrationLimits();
  const result = db.prepare(`insert into login_logs (scope, identity_hash, account, success, reason, created_at)
    select 'register', ?, ?, 0, 'pending', ? where
    (select count(*) from login_logs where scope = 'register' and identity_hash = ? and created_at >= ?) < ?
    and (select count(*) from login_logs where scope = 'register' and identity_hash = ? and created_at >= ?) < ?`)
    .run(identity, account.slice(0, 200), nowIso(), identity, new Date(now - 3600_000).toISOString(), limits.perHour,
      identity, new Date(now - 86400_000).toISOString(), limits.perDay);
  if (result.changes) return { attemptId: Number(result.lastInsertRowid), limited: false };
  const daily = attemptCount("register", identity, 86400_000) >= limits.perDay;
  let retryAfterSeconds = 1;
  for (const [windowMs, cap] of [[3600_000, limits.perHour], [86400_000, limits.perDay]]) {
    const row = db.prepare("select count(*) as n, min(created_at) as oldest from login_logs where scope = 'register' and identity_hash = ? and created_at >= ?")
      .get(identity, new Date(now - windowMs!).toISOString()) as { n: number; oldest: string };
    if (row.n >= cap!) retryAfterSeconds = Math.max(retryAfterSeconds, Math.ceil((new Date(row.oldest).getTime() + windowMs! - now) / 1000));
  }
  return { limited: true, window: daily ? "day" : "hour", retryAfterSeconds };
}
