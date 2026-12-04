import type { Request, Response } from "express";
import { config } from "../config.ts";
import { appendCookie, parseCookies, requestId, sessionCookie } from "../http/kit.ts";
import { ADMIN_COOKIE, createAdminSession, findAdminSession, revokeAdminSession } from "../http/session.ts";
import { recordAudit } from "../security/audit.ts";
import { markAdminLogin, type AdminUser } from "./accounts.ts";

/** 建立后台会话并写入 cookie（密码登录与 Baka ID 登录共用） */
export function beginAdminSession(request: Request, response: Response, admin: AdminUser, identity: string,
  method: "password" | "totp" | "recovery" | "bakaid"): ReturnType<typeof createAdminSession> {
  const created = createAdminSession(admin.id, identity, String(request.headers["user-agent"] ?? ""));
  const previous = findAdminSession(parseCookies(request)[ADMIN_COOKIE] ?? "");
  if (previous) revokeAdminSession(previous.id);
  markAdminLogin(admin.id);
  recordAudit({
    actorType: "admin",
    actor: admin.username,
    action: "admin.login",
    summary: `角色 ${admin.role}${method === "bakaid" ? "；通过 Baka ID" : ""}${method === "password" || method === "bakaid" ? "" : `；二步验证（${method === "recovery" ? "恢复码" : "动态码"}）`}`,
    requestId: requestId(request),
    identityHash: identity,
  });
  appendCookie(response, sessionCookie(ADMIN_COOKIE, created.token, config.session.adminIdleMinutes * 60));
  return created;
}

