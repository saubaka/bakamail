import type { Request, Response } from "express";
import { config } from "../config.ts";
import { appendCookie, buildCookie, clearCookie, parseCookies, requestId } from "../http/kit.ts";
import { recordAudit } from "../security/audit.ts";
import { activeBakaId } from "./settings.ts";
import { PENDING_TTL_MS, dropPending, linkMailbox, readPending, resealMailboxPassword } from "./store.ts";

export const BINDING_COOKIE = "bm_bakaid";
export const BINDING_PATH = "/api/bakaid";
export const PENDING_COOKIE = "bm_bakaid_pending";
export const PENDING_PATH = "/api";

export function setPendingCookie(response: Response, token: string): void {
  appendCookie(response, buildCookie(PENDING_COOKIE, token, { path: PENDING_PATH, maxAgeSeconds: Math.floor(PENDING_TTL_MS / 1000), httpOnly: true, sameSite: "Lax" }));
}

export function clearPendingCookie(response: Response): void {
  clearCookie(response, PENDING_COOKIE, PENDING_PATH);
}

export function pendingToken(request: Request): string {
  return parseCookies(request)[PENDING_COOKIE] ?? "";
}

/**
 * 邮箱用密码登录成功之后：
 * - 已关联 Baka ID 的，更新保存的邮箱密码（密码被重置过的关联由此恢复）；
 * - 浏览器里有刚才用 Baka ID 登录、还没关联的身份时，把它关联到这个邮箱。
 */
export function afterPasswordLogin(request: Request, response: Response, mailbox: string, password: string):
  { linked: { username: string; name: string } | null; taken: boolean } {
  let resealed = false;
  try { resealed = resealMailboxPassword(mailbox, password); } catch { }
  if (resealed) {
    recordAudit({ actorType: "mailbox", actor: mailbox, action: "mailbox.bakaid.password-saved",
      summary: "用密码登录后更新了 Baka ID 登录使用的邮箱密码", requestId: requestId(request) });
  }
  const token = pendingToken(request);
  if (!token) return { linked: null, taken: false };
  const pending = readPending(token);
  dropPending(token);
  clearPendingCookie(response);
  const active = activeBakaId();
  if (!pending || !active || pending.issuer !== active.issuer) return { linked: null, taken: false };
  const result = linkMailbox(mailbox, pending, password);
  if (result === "taken") return { linked: null, taken: true };
  recordAudit({ actorType: "mailbox", actor: mailbox, action: "mailbox.bakaid.linked",
    summary: `用密码登录后连接了 Baka ID${pending.username ? ` @${pending.username}` : ""}`, requestId: requestId(request) });
  return { linked: { username: pending.username, name: pending.name }, taken: false };
}

export const mailSessionMaxAge = (): number => config.session.mailDays * 24 * 60 * 60;
