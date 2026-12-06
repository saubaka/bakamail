import { timingSafeEqual } from "node:crypto";
import { db, nowIso } from "../db.ts";
import { hashToken, randomToken } from "../security/identity.ts";
import { openWith, sealWith } from "../security/secretBox.ts";

// 三张表：
// bakaid_flows   一次跳转到 Baka ID 的过程（state、PKCE、nonce），10 分钟内有效，只能用一次，并且绑定发起它的浏览器
// bakaid_pending 用 Baka ID 登录了、但还没关联邮箱的身份，30 分钟内用邮箱密码登录即可关联
// bakaid_links   关联关系：邮箱或后台管理员 ↔ Baka ID 的 sub；邮箱的关联里加密保存邮箱密码，用来代替用户登录邮局

export const FLOW_TTL_MS = 10 * 60_000;
export const PENDING_TTL_MS = 30 * 60_000;
const VERIFIER_CONTEXT = "bakamail-bakaid-verifier-v1";
const FLOW_PASSWORD_CONTEXT = "bakamail-bakaid-flow-password-v1";

export type FlowPurpose = "login" | "link" | "admin-login" | "admin-link" | "register";

export type FlowRow = {
  id: number;
  purpose: FlowPurpose;
  verifier: string;
  nonce: string;
  issuer: string;
  client_id: string;
  redirect_uri: string;
  mailbox: string;
  admin_id: number | null;
  password: string;
  return_to: string;
  identity_hash: string;
};

function cleanupExpired(): void {
  const now = Date.now();
  db.prepare("delete from bakaid_flows where expires_ms < ?").run(now - 60_000);
  db.prepare("delete from bakaid_pending where expires_ms < ?").run(now);
}

export function createFlow(input: {
  purpose: FlowPurpose; binding: string; issuer: string; clientId: string; redirectUri: string;
  mailbox?: string; adminId?: number; password?: string; returnTo?: string; identityHash?: string;
}): { state: string; verifier: string; nonce: string } {
  cleanupExpired();
  const state = randomToken(24);
  const verifier = randomToken(48);
  const nonce = randomToken(18);
  const now = Date.now();
  db.prepare(
    `insert into bakaid_flows (state_hash, binding_hash, purpose, verifier_sealed, nonce, issuer, client_id, redirect_uri,
       mailbox, admin_id, password_sealed, return_to, identity_hash, created_ms, expires_ms)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    hashToken(`bakaid-state|${state}`), hashToken(`bakaid-binding|${input.binding}`), input.purpose,
    sealWith(VERIFIER_CONTEXT, verifier), nonce, input.issuer, input.clientId, input.redirectUri,
    input.mailbox ?? "", input.adminId ?? null,
    input.password ? sealWith(`${FLOW_PASSWORD_CONTEXT}|${input.mailbox ?? ""}`, input.password) : "",
    input.returnTo ?? "", input.identityHash ?? "", now, now + FLOW_TTL_MS,
  );
  return { state, verifier, nonce };
}

/** 取出并作废一次过程：state 与浏览器绑定都要对上，没有过期，也没有用过 */
export function consumeFlow(state: string, binding: string): FlowRow | null {
  if (!state || !binding || state.length > 256 || binding.length > 256) return null;
  const row = db.prepare(
    `select id, binding_hash, purpose, verifier_sealed, nonce, issuer, client_id, redirect_uri, mailbox, admin_id,
            password_sealed, return_to, identity_hash, expires_ms
     from bakaid_flows where state_hash = ? and consumed_at is null limit 1`,
  ).get(hashToken(`bakaid-state|${state}`)) as (Omit<FlowRow, "verifier" | "password"> & {
    binding_hash: string; verifier_sealed: string; password_sealed: string; expires_ms: number;
  }) | undefined;
  if (!row) return null;
  const expected = Buffer.from(row.binding_hash);
  const actual = Buffer.from(hashToken(`bakaid-binding|${binding}`));
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  const claimed = db.prepare("update bakaid_flows set consumed_at = ? where id = ? and consumed_at is null").run(nowIso(), row.id);
  if (Number(claimed.changes ?? 0) !== 1 || row.expires_ms < Date.now()) return null;
  let verifier = "", password = "";
  try {
    verifier = openWith(VERIFIER_CONTEXT, row.verifier_sealed);
    if (row.password_sealed) password = openWith(`${FLOW_PASSWORD_CONTEXT}|${row.mailbox}`, row.password_sealed);
  } catch { return null; }
  return {
    id: row.id, purpose: row.purpose, verifier, nonce: row.nonce, issuer: row.issuer, client_id: row.client_id,
    redirect_uri: row.redirect_uri, mailbox: row.mailbox, admin_id: row.admin_id, password, return_to: row.return_to,
    identity_hash: row.identity_hash,
  };
}

/** 只核对，不作废：用于判断回调属于哪种过程（失败时回到对应的页面） */
export function peekFlowPurpose(state: string, binding: string): { purpose: FlowPurpose; returnTo: string } | null {
  if (!state || !binding || state.length > 256 || binding.length > 256) return null;
  const row = db.prepare("select binding_hash, purpose, return_to from bakaid_flows where state_hash = ? limit 1")
    .get(hashToken(`bakaid-state|${state}`)) as { binding_hash: string; purpose: FlowPurpose; return_to: string } | undefined;
  if (!row || row.binding_hash !== hashToken(`bakaid-binding|${binding}`)) return null;
  return { purpose: row.purpose, returnTo: row.return_to };
}

export type Identity = { issuer: string; sub: string; username: string; name: string };

export function createPending(identity: Identity): string {
  cleanupExpired();
  const token = randomToken(32);
  const now = Date.now();
  db.prepare(
    `insert into bakaid_pending (token_hash, issuer, sub, username, display_name, created_ms, expires_ms)
     values (?, ?, ?, ?, ?, ?, ?)`,
  ).run(hashToken(`bakaid-pending|${token}`), identity.issuer, identity.sub, identity.username, identity.name, now, now + PENDING_TTL_MS);
  return token;
}

export function readPending(token: string): (Identity & { expiresMs: number }) | null {
  if (!token || token.length > 256) return null;
  const row = db.prepare(
    "select issuer, sub, username, display_name, expires_ms from bakaid_pending where token_hash = ? limit 1",
  ).get(hashToken(`bakaid-pending|${token}`)) as { issuer: string; sub: string; username: string; display_name: string; expires_ms: number } | undefined;
  if (!row || row.expires_ms < Date.now()) return null;
  return { issuer: row.issuer, sub: row.sub, username: row.username, name: row.display_name, expiresMs: row.expires_ms };
}

export function dropPending(token: string): void {
  if (!token || token.length > 256) return;
  db.prepare("delete from bakaid_pending where token_hash = ?").run(hashToken(`bakaid-pending|${token}`));
}

// ---------- 关联 ----------

const passwordContext = (mailbox: string, issuer: string, sub: string) => `bakamail-bakaid-mailbox-v1|${mailbox}|${issuer}|${sub}`;

export type MailboxLink = {
  mailbox: string; issuer: string; sub: string; username: string; name: string;
  passwordState: "ok" | "stale"; createdAt: string; lastLoginAt: string;
};

type LinkRow = {
  id: number; kind: "mailbox" | "admin"; mailbox: string; admin_id: number | null; issuer: string; sub: string;
  username: string; display_name: string; password_sealed: string; password_state: "ok" | "stale";
  created_at: string; last_login_at: string | null;
};

const asMailboxLink = (row: LinkRow): MailboxLink => ({
  mailbox: row.mailbox, issuer: row.issuer, sub: row.sub, username: row.username, name: row.display_name,
  passwordState: row.password_sealed ? row.password_state : "stale", createdAt: row.created_at, lastLoginAt: row.last_login_at ?? "",
});

export function mailboxLink(mailbox: string): MailboxLink | null {
  const row = db.prepare("select * from bakaid_links where kind = 'mailbox' and mailbox = ? limit 1").get(mailbox) as LinkRow | undefined;
  return row ? asMailboxLink(row) : null;
}

export function mailboxLinkBySub(issuer: string, sub: string): MailboxLink | null {
  const row = db.prepare("select * from bakaid_links where kind = 'mailbox' and issuer = ? and sub = ? limit 1").get(issuer, sub) as LinkRow | undefined;
  return row ? asMailboxLink(row) : null;
}

/** 关联邮箱（同一个邮箱只保留一个 Baka ID）。这个 Baka ID 已关联其他邮箱时返回 "taken" */
export function linkMailbox(mailbox: string, identity: Identity, password: string): "linked" | "taken" {
  const other = mailboxLinkBySub(identity.issuer, identity.sub);
  if (other && other.mailbox !== mailbox) return "taken";
  db.exec("begin immediate");
  try {
    db.prepare("delete from bakaid_links where kind = 'mailbox' and mailbox = ?").run(mailbox);
    db.prepare(
      `insert into bakaid_links (kind, mailbox, admin_id, issuer, sub, username, display_name, password_sealed, password_state, created_at)
       values ('mailbox', ?, null, ?, ?, ?, ?, ?, 'ok', ?)`,
    ).run(mailbox, identity.issuer, identity.sub, identity.username, identity.name,
      sealWith(passwordContext(mailbox, identity.issuer, identity.sub), password), nowIso());
    db.exec("commit");
  } catch (error) { db.exec("rollback"); throw error; }
  return "linked";
}

export function unlinkMailbox(mailbox: string): boolean {
  return Number(db.prepare("delete from bakaid_links where kind = 'mailbox' and mailbox = ?").run(mailbox).changes ?? 0) > 0;
}

/** 取出保存的邮箱密码；没有或已失效时返回空字符串 */
export function mailboxPassword(link: MailboxLink): string {
  const row = db.prepare("select password_sealed, password_state from bakaid_links where kind = 'mailbox' and mailbox = ? and issuer = ? and sub = ? limit 1")
    .get(link.mailbox, link.issuer, link.sub) as { password_sealed: string; password_state: string } | undefined;
  if (!row?.password_sealed || row.password_state !== "ok") return "";
  try { return openWith(passwordContext(link.mailbox, link.issuer, link.sub), row.password_sealed); } catch { return ""; }
}

/** 邮箱密码被管理员重置、或保存的密码已经登录不了时：删掉保存的密码，等下次用密码登录时再保存 */
export function markMailboxPasswordStale(mailbox: string): boolean {
  return Number(db.prepare("update bakaid_links set password_sealed = '', password_state = 'stale' where kind = 'mailbox' and mailbox = ?").run(mailbox).changes ?? 0) > 0;
}

/** 用密码登录成功后，更新保存的密码（之前失效的关联由此恢复） */
export function resealMailboxPassword(mailbox: string, password: string): boolean {
  const link = mailboxLink(mailbox);
  if (!link) return false;
  if (link.passwordState === "ok" && mailboxPassword(link) === password) return false;
  db.prepare("update bakaid_links set password_sealed = ?, password_state = 'ok' where kind = 'mailbox' and mailbox = ?")
    .run(sealWith(passwordContext(mailbox, link.issuer, link.sub), password), mailbox);
  return true;
}

export function touchMailboxLink(mailbox: string, identity: Pick<Identity, "username" | "name">): void {
  db.prepare("update bakaid_links set last_login_at = ?, username = coalesce(nullif(?, ''), username), display_name = coalesce(nullif(?, ''), display_name) where kind = 'mailbox' and mailbox = ?")
    .run(nowIso(), identity.username, identity.name, mailbox);
}

export function listMailboxLinks(): Map<string, MailboxLink> {
  const rows = db.prepare("select * from bakaid_links where kind = 'mailbox' order by mailbox").all() as LinkRow[];
  return new Map(rows.map((row) => [row.mailbox, asMailboxLink(row)]));
}

export type AdminLink = { adminId: number; issuer: string; sub: string; username: string; name: string; createdAt: string; lastLoginAt: string };

const asAdminLink = (row: LinkRow): AdminLink => ({
  adminId: row.admin_id ?? 0, issuer: row.issuer, sub: row.sub, username: row.username, name: row.display_name,
  createdAt: row.created_at, lastLoginAt: row.last_login_at ?? "",
});

export function adminLink(adminId: number): AdminLink | null {
  const row = db.prepare("select * from bakaid_links where kind = 'admin' and admin_id = ? limit 1").get(adminId) as LinkRow | undefined;
  return row ? asAdminLink(row) : null;
}

export function adminLinkBySub(issuer: string, sub: string): AdminLink | null {
  const row = db.prepare("select * from bakaid_links where kind = 'admin' and issuer = ? and sub = ? limit 1").get(issuer, sub) as LinkRow | undefined;
  return row ? asAdminLink(row) : null;
}

export function linkAdmin(adminId: number, identity: Identity): "linked" | "taken" {
  const other = adminLinkBySub(identity.issuer, identity.sub);
  if (other && other.adminId !== adminId) return "taken";
  db.exec("begin immediate");
  try {
    db.prepare("delete from bakaid_links where kind = 'admin' and admin_id = ?").run(adminId);
    db.prepare(
      `insert into bakaid_links (kind, mailbox, admin_id, issuer, sub, username, display_name, created_at)
       values ('admin', '', ?, ?, ?, ?, ?, ?)`,
    ).run(adminId, identity.issuer, identity.sub, identity.username, identity.name, nowIso());
    db.exec("commit");
  } catch (error) { db.exec("rollback"); throw error; }
  return "linked";
}

export function unlinkAdmin(adminId: number): boolean {
  return Number(db.prepare("delete from bakaid_links where kind = 'admin' and admin_id = ?").run(adminId).changes ?? 0) > 0;
}

export function touchAdminLink(adminId: number, identity: Pick<Identity, "username" | "name">): void {
  db.prepare("update bakaid_links set last_login_at = ?, username = coalesce(nullif(?, ''), username), display_name = coalesce(nullif(?, ''), display_name) where kind = 'admin' and admin_id = ?")
    .run(nowIso(), identity.username, identity.name, adminId);
}

export function linkCounts(issuer: string): { mailboxes: number; admins: number; otherIssuer: number } {
  const count = (sql: string, ...args: (string | number)[]) => (db.prepare(sql).get(...args) as { n: number }).n;
  return {
    mailboxes: count("select count(*) as n from bakaid_links where kind = 'mailbox' and issuer = ?", issuer),
    admins: count("select count(*) as n from bakaid_links where kind = 'admin' and issuer = ?", issuer),
    otherIssuer: count("select count(*) as n from bakaid_links where issuer <> ?", issuer),
  };
}
