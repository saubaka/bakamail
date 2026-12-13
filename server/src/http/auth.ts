import type { NextFunction, Request, Response } from "express";
import { MAIL_COOKIE, findMailSession, type MailSessionRow } from "./session.ts";
import { fail, parseCookies } from "./kit.ts";
import { getSession } from "../mail/registry.ts";
import type { MailboxSession } from "../mail/session.ts";
import { hasPermission, resolveAdminForMailbox, type AdminRole, type AdminUser } from "../admin/accounts.ts";

export type MailContext = {
  sessionRow: MailSessionRow;
  session: MailboxSession;
};

export type AdminContext = {
  sessionRow: MailSessionRow;
  admin: AdminUser;
  role: AdminRole;
};

declare module "express-serve-static-core" {
  interface Request {
    mail?: MailContext;
    admin?: AdminContext;
  }
}

export function requireMail(request: Request, response: Response, next: NextFunction): void {
  const cookies = parseCookies(request);
  const row = findMailSession(cookies[MAIL_COOKIE] ?? "");
  if (!row) {
    fail(response, 401, "登录已失效，请重新登录");
    return;
  }
  const session = getSession(row.id);
  if (!session) {
    fail(response, 401, "服务已重启，请重新登录");
    return;
  }
  request.mail = { sessionRow: row, session };
  next();
}

export function requireCsrf(request: Request, response: Response, next: NextFunction): void {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    next();
    return;
  }
  const context = request.mail ?? request.admin;
  const expected = context?.sessionRow.csrf_token ?? "";
  const provided = request.header("x-csrf-token") ?? "";
  if (!expected || provided !== expected) {
    fail(response, 403, "CSRF 校验失败，请刷新页面重试");
    return;
  }
  next();
}

export function requireAdmin(request: Request, response: Response, next: NextFunction): void {
  const cookies = parseCookies(request);
  const row = findMailSession(cookies[MAIL_COOKIE] ?? "");
  if (!row) {
    fail(response, 401, "登录已失效，请重新登录");
    return;
  }
  const session = getSession(row.id);
  if (!session) {
    fail(response, 401, "服务已重启，请重新登录");
    return;
  }
  const admin = resolveAdminForMailbox(row.mailbox);
  if (!admin) {
    fail(response, 403, "没有管理员权限");
    return;
  }
  request.mail = { sessionRow: row, session };
  request.admin = { sessionRow: row, admin, role: admin.role };
  next();
}

export function hasAdminSession(request: Request): boolean {
  const cookies = parseCookies(request);
  const row = findMailSession(cookies[MAIL_COOKIE] ?? "");
  if (!row || !getSession(row.id)) return false;
  return Boolean(resolveAdminForMailbox(row.mailbox));
}

export function requirePermission(code: string) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const context = request.admin;
    if (!context) {
      fail(response, 401, "需要管理员登录");
      return;
    }
    if (!hasPermission(context.role, code)) {
      fail(response, 403, "当前角色没有该权限");
      return;
    }
    next();
  };
}
