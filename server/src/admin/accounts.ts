import { config } from "../config.ts";
import { db, nowIso } from "../db.ts";
import { DEFAULT_ISSUER, readBakaId } from "../bakaid/settings.ts";
import { mailboxLink } from "../bakaid/store.ts";

export type AdminRole = "superadmin" | "admin" | "auditor";

export type AdminUser = {
  id: number;
  username: string;
  display_name: string;
  role: AdminRole;
  is_active: number;
  bakaid_issuer: string;
  bakaid_sub: string;
  created_at: string;
  last_login_at: string | null;
};

export type AdminListRow = AdminUser & {
  linked_mailbox: string;
};

export type AdminCandidate = {
  mailbox: string;
  issuer: string;
  sub: string;
  username: string;
  display_name: string;
};

const ROLE_PERMISSIONS: Record<AdminRole, string[]> = {
  superadmin: ["*"],
  admin: [
    "mail.account.read",
    "mail.account.write",
    "mail.invite.read",
    "mail.invite.write",
    "mail.queue.read",
    "mail.queue.retry",
    "mail.domain.check",
    "system.audit.read",
  ],
  auditor: [
    "mail.account.read",
    "mail.invite.read",
    "mail.queue.read",
    "mail.domain.check",
    "system.audit.read",
  ],
};

export function normalizeRole(value: string): AdminRole {
  if (value === "superadmin" || value === "auditor" || value === "admin") return value;
  return "auditor";
}

export function hasPermission(role: AdminRole, code: string): boolean {
  const grants = ROLE_PERMISSIONS[role] ?? [];
  return grants.includes("*") || grants.includes(code);
}

export function permissionList(role: AdminRole): string[] {
  return [...(ROLE_PERMISSIONS[role] ?? [])];
}

export function listAdmins(): AdminListRow[] {
  return db
    .prepare(
      `select a.id, a.username, a.display_name, a.role, a.is_active,
              a.bakaid_issuer, a.bakaid_sub, a.created_at, a.last_login_at,
              coalesce((select l.mailbox from bakaid_links l
                        where l.kind = 'mailbox' and l.issuer = a.bakaid_issuer and l.sub = a.bakaid_sub
                        limit 1), '') as linked_mailbox
       from admin_users a
       where a.bakaid_sub <> ''
       order by a.id`,
    )
    .all() as AdminListRow[];
}

export function listAdminCandidates(issuer = readBakaId().issuer): AdminCandidate[] {
  return db
    .prepare(
      `select l.mailbox, l.issuer, l.sub, l.username, l.display_name
       from bakaid_links l
       where l.kind = 'mailbox' and l.issuer = ?
         and not exists (
           select 1 from admin_users a
           where a.bakaid_issuer = l.issuer and a.bakaid_sub = l.sub
         )
       order by l.mailbox`,
    )
    .all(issuer) as AdminCandidate[];
}

export function findAdminById(id: number): AdminUser | undefined {
  return db
    .prepare(
      `select id, username, display_name, role, is_active, bakaid_issuer, bakaid_sub, created_at, last_login_at
       from admin_users where id = ? limit 1`,
    )
    .get(id) as AdminUser | undefined;
}

export function findAdminByUsername(username: string): AdminUser | undefined {
  return db
    .prepare(
      `select id, username, display_name, role, is_active, bakaid_issuer, bakaid_sub, created_at, last_login_at
       from admin_users where username = ? limit 1`,
    )
    .get(username.trim().toLowerCase()) as AdminUser | undefined;
}

export function findAdminByBakaId(issuer: string, sub: string): AdminUser | undefined {
  if (!issuer || !sub) return undefined;
  return db
    .prepare(
      `select id, username, display_name, role, is_active, bakaid_issuer, bakaid_sub, created_at, last_login_at
       from admin_users where bakaid_issuer = ? and bakaid_sub = ? limit 1`,
    )
    .get(issuer, sub) as AdminUser | undefined;
}

export function countAdmins(role?: AdminRole): number {
  const row = role
    ? (db
        .prepare("select count(*) as n from admin_users where role = ? and is_active = 1 and bakaid_sub <> ''")
        .get(role) as { n: number })
    : (db.prepare("select count(*) as n from admin_users where bakaid_sub <> ''").get() as { n: number });
  return row?.n ?? 0;
}

function uniqueAdminUsername(preferred: string, sub: string, excludeId?: number): string {
  const base = preferred.trim().toLowerCase().replace(/[^a-z0-9_.-]/g, "") || `bakaid_${sub.slice(0, 12).toLowerCase()}`;
  const candidate = base.slice(0, 50);
  const hit = db.prepare("select id from admin_users where username = ? limit 1").get(candidate) as { id: number } | undefined;
  if (!hit || hit.id === excludeId) return candidate;
  const suffix = `_${sub.slice(0, 8).toLowerCase()}`;
  return `${candidate.slice(0, Math.max(1, 50 - suffix.length))}${suffix}`;
}

export type CreateAdminResult = { ok: true; id: number } | { ok: false; error: string };

export function grantBakaIdAdmin(input: {
  issuer: string;
  sub: string;
  username: string;
  displayName?: string;
  role: AdminRole;
}): CreateAdminResult {
  const issuer = input.issuer.trim();
  const sub = input.sub.trim();
  if (!issuer || !sub || sub.length > 128) return { ok: false, error: "Baka ID 身份标识无效" };
  if (findAdminByBakaId(issuer, sub)) return { ok: false, error: "该 Baka ID 已具备管理员身份" };
  const username = uniqueAdminUsername(input.username, sub);
  const displayName = (input.displayName ?? input.username ?? "").trim().slice(0, 80);
  const result = db
    .prepare(
      `insert into admin_users (username, display_name, password_hash, role, is_active, bakaid_issuer, bakaid_sub, created_at)
       values (?, ?, '', ?, 1, ?, ?, ?)`,
    )
    .run(username, displayName, input.role, issuer, sub, nowIso());
  return { ok: true, id: Number(result.lastInsertRowid) };
}

/** 绑定或新建管理员记录（用于初始化与运维绑定命令） */
export function bindBakaIdAdmin(input: {
  issuer: string;
  sub: string;
  username: string;
  displayName?: string;
  role?: AdminRole;
  replaceLegacyUsername?: string;
}): AdminUser {
  const issuer = input.issuer.trim();
  const sub = input.sub.trim();
  const role = input.role ?? "superadmin";
  const displayName = (input.displayName ?? input.username ?? "").trim().slice(0, 80);
  const existing = findAdminByBakaId(issuer, sub);
  if (existing) {
    const username = uniqueAdminUsername(input.username || existing.username, sub, existing.id);
    db.prepare(
      "update admin_users set username = ?, display_name = ?, role = ?, is_active = 1, password_hash = '' where id = ?",
    ).run(username, displayName || existing.display_name, role, existing.id);
    return findAdminById(existing.id)!;
  }
  const legacyTarget = input.replaceLegacyUsername
    ? findAdminByUsername(input.replaceLegacyUsername)
    : undefined;
  if (legacyTarget && !legacyTarget.bakaid_sub) {
    const username = uniqueAdminUsername(input.username || legacyTarget.username, sub, legacyTarget.id);
    db.prepare(
      `update admin_users
         set username = ?, display_name = ?, role = ?, is_active = 1, password_hash = '',
             bakaid_issuer = ?, bakaid_sub = ?
       where id = ?`,
    ).run(username, displayName || legacyTarget.display_name, role, issuer, sub, legacyTarget.id);
    return findAdminById(legacyTarget.id)!;
  }
  const created = grantBakaIdAdmin({ issuer, sub, username: input.username, displayName, role });
  if (!created.ok) throw new Error(created.error);
  return findAdminById(created.id)!;
}

export function setAdminActive(id: number, active: boolean): void {
  db.prepare("update admin_users set is_active = ? where id = ?").run(active ? 1 : 0, id);
}

export function setAdminRole(id: number, role: AdminRole): void {
  db.prepare("update admin_users set role = ? where id = ?").run(role, id);
}

export function removeAdmin(id: number): boolean {
  const result = db.prepare("delete from admin_users where id = ?").run(id);
  return Number(result.changes ?? 0) > 0;
}

export function markAdminLogin(id: number): void {
  db.prepare("update admin_users set last_login_at = ? where id = ?").run(nowIso(), id);
}

/** 按邮箱关联的 Baka ID 解析当前生效的管理员身份（邮箱密码登录与 Baka ID 登录均生效） */
export function resolveAdminForMailbox(mailbox: string): AdminUser | null {
  if (!mailbox) return null;
  const link = mailboxLink(mailbox);
  if (!link) return null;
  const configuredIssuer = readBakaId().issuer || DEFAULT_ISSUER;
  if (link.issuer !== configuredIssuer) return null;
  const admin = findAdminByBakaId(link.issuer, link.sub);
  if (!admin || !admin.is_active) return null;
  const nextUsername = link.username ? uniqueAdminUsername(link.username, link.sub, admin.id) : admin.username;
  const nextDisplay = (link.name || link.username || admin.display_name).slice(0, 80);
  if (nextUsername !== admin.username || nextDisplay !== admin.display_name) {
    db.prepare("update admin_users set username = ?, display_name = ? where id = ?").run(nextUsername, nextDisplay, admin.id);
    return { ...admin, username: nextUsername, display_name: nextDisplay };
  }
  return admin;
}

export function ensureBootstrapAdmin(log: (message: string) => void): void {
  if (countAdmins() > 0) return;
  if (process.env.NODE_ENV !== "test" || !config.bootstrap.adminBakaIdSub) return;
  const admin = bindBakaIdAdmin({
    issuer: config.bootstrap.adminBakaIdIssuer || readBakaId().issuer || DEFAULT_ISSUER,
    sub: config.bootstrap.adminBakaIdSub,
    username: config.bootstrap.admin || "admin",
    displayName: "测试管理员",
    role: "superadmin",
  });
  log(`已创建测试引导管理员 ${admin.username}`);
}
