import { Router, type Request } from "express";
import { config } from "../config.ts";
import { fail, ok, readJson, requestId } from "../http/kit.ts";
import { requirePermission } from "../http/auth.ts";
import { requireSameOrigin } from "../security/origin.ts";
import { clientAddress, fingerprint } from "../security/identity.ts";
import { enforceBudget } from "../security/abuse.ts";
import { recordAudit } from "../security/audit.ts";
import { verifyAdminCredentials } from "../admin/accounts.ts";
import { resolveAdminEntry, entrySettings } from "../admin/installation.ts";
import { totpEnabled, verifySecondFactor } from "../admin/totp.ts";
import { isManageableLocalAccount } from "../mail/session.ts";
import {
  CLIENT_ID_PATTERN, DEFAULT_ISSUER, SECRET_PATTERN, activeBakaId, callbackUrl, clearBakaId, clientSecret, isVerified,
  normalizeIssuer, readBakaId, sealClientSecret, settingFingerprint, startUrl, writeBakaId,
} from "../bakaid/settings.ts";
import { BakaIdError, checkClient, discover, type Discovery } from "../bakaid/oidc.ts";
import { resolveOrigin } from "../admin/seo.ts";
import { adminLink, createFlow, linkCounts, mailboxLink, unlinkAdmin, unlinkMailbox } from "../bakaid/store.ts";
import { ADMIN_MAX_AGE_S, authorizeUrl, ensureBinding } from "./bakaid.ts";

const addressOf = (request: Request) => clientAddress(request.headers as Record<string, unknown>, request.socket.remoteAddress);

// ---------- 后台登录页（未登录） ----------

export const bakaidAdminAuthRouter = Router();

/**
 * 后台登录页的「使用 Baka ID 登录」。需要带上当前的后台入口路径：
 * 不知道入口的人得到的回应与不存在的接口一样，也就无法借回调找到后台入口。
 */
bakaidAdminAuthRouter.post("/auth/bakaid/start", requireSameOrigin, async (request, response) => {
  enforceBudget("bakaid-admin", fingerprint("bakaid-admin-start", addressOf(request)));
  const body = await readJson<{ entry?: string }>(request, { maxBytes: 1024 });
  const entry = resolveAdminEntry(body.entry);
  if (!entry) { fail(response, 404, "接口不存在"); return; }
  const active = activeBakaId();
  if (!active?.adminLogin) { fail(response, 409, "后台没有开启 Baka ID 登录"); return; }
  let discovery: Discovery;
  try { discovery = await discover(active.issuer); } catch (error) {
    fail(response, 503, error instanceof BakaIdError ? error.message : "暂时连不上 Baka ID，请稍后再试");
    return;
  }
  const binding = ensureBinding(request, response);
  const redirectUri = callbackUrl(request);
  const flow = createFlow({ purpose: "admin-login", binding, issuer: active.issuer, clientId: active.clientId, redirectUri,
    returnTo: entry.adminBase, identityHash: fingerprint("admin-login", addressOf(request)) });
  ok(response, { url: authorizeUrl(discovery, active, flow, redirectUri, { max_age: String(ADMIN_MAX_AGE_S) }) });
});

// ---------- 已登录后台 ----------

export const bakaidAdminRouter = Router();
const settingsGuard = requirePermission("system.bakaid.write");

function adminLinkView(adminId: number) {
  const link = adminLink(adminId);
  return link ? { username: link.username, name: link.name, linkedAt: link.createdAt, lastLoginAt: link.lastLoginAt } : null;
}

/** 当前管理员自己的 Baka ID 关联 */
bakaidAdminRouter.get("/auth/bakaid", (request, response) => {
  const active = activeBakaId();
  ok(response, { available: Boolean(active), adminLogin: Boolean(active?.adminLogin), totpRequired: totpEnabled(request.admin!.admin.id),
    link: adminLinkView(request.admin!.admin.id) });
});

/** 关联：输入后台密码（开启了二步验证的还要动态码）后跳转到 Baka ID */
bakaidAdminRouter.post("/auth/bakaid/link", async (request, response) => {
  const admin = request.admin!.admin;
  enforceBudget("bakaid-admin", fingerprint("bakaid-admin-link", String(admin.id)));
  const body = await readJson<{ password?: string; code?: string }>(request, { maxBytes: 2048 });
  const active = activeBakaId();
  if (!active) { fail(response, 409, "还没有开启 Baka ID 登录"); return; }
  const password = String(body.password ?? "");
  const checked = password && password.length <= 200 ? await verifyAdminCredentials(admin.username, password) : { ok: false as const };
  if (!checked.ok) { fail(response, 401, "后台密码不正确"); return; }
  if (totpEnabled(admin.id) && !verifySecondFactor(admin.id, String(body.code ?? ""))) { fail(response, 401, "动态码不正确"); return; }
  let discovery: Discovery;
  try { discovery = await discover(active.issuer); } catch (error) {
    fail(response, 503, error instanceof BakaIdError ? error.message : "暂时连不上 Baka ID，请稍后再试");
    return;
  }
  const binding = ensureBinding(request, response);
  const redirectUri = callbackUrl(request);
  const flow = createFlow({ purpose: "admin-link", binding, issuer: active.issuer, clientId: active.clientId, redirectUri,
    adminId: admin.id, returnTo: entrySettings().adminBase, identityHash: fingerprint("admin-login", addressOf(request)) });
  ok(response, { url: authorizeUrl(discovery, active, flow, redirectUri, { max_age: String(ADMIN_MAX_AGE_S) }) });
});

bakaidAdminRouter.delete("/auth/bakaid", (request, response) => {
  const admin = request.admin!.admin;
  const removed = unlinkAdmin(admin.id);
  if (removed) {
    recordAudit({ actorType: "admin", actor: admin.username, action: "admin.bakaid.unlinked", targetType: "admin",
      targetId: String(admin.id), summary: "断开了自己的 Baka ID", requestId: requestId(request) });
  }
  ok(response, { unlinked: removed });
});

// ---------- 设置（只有超级管理员） ----------

function settingsView(request: Request) {
  const stored = readBakaId();
  const secret = clientSecret(stored);
  const verified = isVerified(stored);
  return {
    enabled: stored.enabled,
    issuer: stored.issuer,
    defaultIssuer: DEFAULT_ISSUER,
    clientId: stored.clientId,
    hasSecret: Boolean(secret),
    adminLogin: stored.adminLogin,
    verified,
    verifiedAt: verified ? stored.verifiedAt : "",
    updatedAt: stored.updatedAt,
    active: Boolean(activeBakaId(stored)),
    callbackUrl: callbackUrl(request),
    startUrl: startUrl(request),
    originConfigured: resolveOrigin().source !== "none",
    links: linkCounts(stored.issuer),
  };
}

bakaidAdminRouter.get("/bakaid", settingsGuard, (request, response) => { ok(response, settingsView(request)); });

bakaidAdminRouter.put("/bakaid", settingsGuard, async (request, response) => {
  enforceBudget("bakaid-admin", fingerprint("bakaid-admin-settings", String(request.admin!.admin.id)));
  const body = await readJson<Record<string, unknown>>(request, { maxBytes: 4096 });
  const allowed = new Set(["enabled", "issuer", "clientId", "secret", "adminLogin"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) { fail(response, 400, "Baka ID 设置包含不支持的字段"); return; }
  const stored = readBakaId();
  const next = { ...stored };
  const changes: string[] = [];
  if ("issuer" in body) {
    const issuer = normalizeIssuer(body.issuer);
    if (!issuer.ok) { fail(response, 400, issuer.error); return; }
    if (issuer.issuer !== stored.issuer) { next.issuer = issuer.issuer; changes.push("地址"); }
  }
  if ("clientId" in body) {
    const clientId = typeof body.clientId === "string" ? body.clientId.trim() : "";
    if (clientId && !CLIENT_ID_PATTERN.test(clientId)) { fail(response, 400, "应用 ID 只能包含字母、数字、下划线和短横线"); return; }
    if (clientId !== stored.clientId) { next.clientId = clientId; changes.push("应用 ID"); }
  }
  if ("secret" in body) {
    const secret = typeof body.secret === "string" ? body.secret.trim() : "";
    if (secret && !SECRET_PATTERN.test(secret)) { fail(response, 400, "应用密钥格式不正确，请从 Baka ID 的应用里重新复制"); return; }
    if (secret) { next.secretSealed = sealClientSecret(secret); changes.push("应用密钥"); }
  }
  if ("adminLogin" in body) {
    if (typeof body.adminLogin !== "boolean") { fail(response, 400, "后台登录开关格式不正确"); return; }
    if (body.adminLogin !== stored.adminLogin) { next.adminLogin = body.adminLogin; changes.push(body.adminLogin ? "开启后台登录" : "关闭后台登录"); }
  }
  if ("enabled" in body) {
    if (typeof body.enabled !== "boolean") { fail(response, 400, "启用开关格式不正确"); return; }
    if (body.enabled !== stored.enabled) { next.enabled = body.enabled; changes.push(body.enabled ? "启用" : "停用"); }
  }
  // 从关闭到开启时必须已经检查通过；已开启时改了地址、应用 ID 或密钥，会暂停到重新检查通过为止
  if (next.enabled && !stored.enabled && !isVerified(next)) {
    fail(response, 409, "请先填写地址、应用 ID 与密钥，并通过「检查连接」，再启用");
    return;
  }
  if (changes.length) {
    writeBakaId(next);
    recordAudit({ actorType: "admin", actor: request.admin!.admin.username, action: "admin.bakaid.settings",
      summary: `更改了 Baka ID 登录设置：${changes.join("、")}`, requestId: requestId(request) });
  }
  ok(response, settingsView(request));
});

/** 检查连接：发现文件、公钥，以及应用 ID 与密钥能否被 Baka ID 认可（不会产生登录） */
bakaidAdminRouter.post("/bakaid/check", settingsGuard, async (request, response) => {
  enforceBudget("bakaid-admin", fingerprint("bakaid-admin-check", String(request.admin!.admin.id)));
  const stored = readBakaId();
  const secret = clientSecret(stored);
  if (!stored.issuer || !stored.clientId || !secret) { fail(response, 400, "请先填写地址、应用 ID 与密钥"); return; }
  try {
    const result = await checkClient({ issuer: stored.issuer, clientId: stored.clientId, secret, redirectUri: callbackUrl(request) });
    writeBakaId({ ...stored, verifiedFingerprint: settingFingerprint(stored.issuer, stored.clientId, secret), verifiedAt: new Date().toISOString() });
    recordAudit({ actorType: "admin", actor: request.admin!.admin.username, action: "admin.bakaid.checked",
      summary: `Baka ID 连接检查通过（公钥 ${result.keys} 个）`, requestId: requestId(request) });
    ok(response, { ...settingsView(request), check: { ok: true, keys: result.keys } });
  } catch (error) {
    const message = error instanceof BakaIdError ? error.message : "检查失败，请稍后再试";
    writeBakaId({ ...stored, verifiedFingerprint: "", verifiedAt: "", enabled: false });
    recordAudit({ actorType: "admin", actor: request.admin!.admin.username, action: "admin.bakaid.check-failed",
      summary: error instanceof BakaIdError ? error.code : "unclassified", requestId: requestId(request) });
    fail(response, 400, `${message}${stored.enabled ? "；Baka ID 登录已暂停，修正后重新检查并启用" : ""}`);
  }
});

bakaidAdminRouter.delete("/bakaid", settingsGuard, (request, response) => {
  clearBakaId();
  recordAudit({ actorType: "admin", actor: request.admin!.admin.username, action: "admin.bakaid.cleared",
    summary: "清除了 Baka ID 登录设置（已有的连接保留）", requestId: requestId(request) });
  ok(response, settingsView(request));
});

// ---------- 账号管理里解除某个邮箱的关联 ----------

bakaidAdminRouter.post("/accounts/bakaid/unlink", requirePermission("mail.account.write"), async (request, response) => {
  const body = await readJson<{ account?: string; confirm?: boolean }>(request, { maxBytes: 1024 });
  const account = String(body.account ?? "").trim().toLowerCase();
  if (body.confirm !== true) { fail(response, 400, "断开 Baka ID 需要先确认"); return; }
  if (!isManageableLocalAccount(account, config.mail.domain)) { fail(response, 400, `这个地址不是本站邮件域名 @${config.mail.domain} 下的邮箱`); return; }
  if (!mailboxLink(account)) { fail(response, 404, "这个邮箱没有连接 Baka ID"); return; }
  unlinkMailbox(account);
  recordAudit({ actorType: "admin", actor: request.admin!.admin.username, action: "admin.account.bakaid-unlinked",
    targetType: "mailbox", targetId: account, summary: "断开了邮箱的 Baka ID，删除了保存的邮箱密码", requestId: requestId(request) });
  ok(response, { account, unlinked: true });
});
