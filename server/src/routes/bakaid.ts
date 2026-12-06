import { createHash, timingSafeEqual } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { appendCookie, buildCookie, clearCookie, fail, ok, parseCookies, readJson, requestId } from "../http/kit.ts";
import { requireCsrf, requireMail } from "../http/auth.ts";
import { requireSameOrigin } from "../security/origin.ts";
import { clientAddress, fingerprint, randomToken } from "../security/identity.ts";
import { enforceBudget } from "../security/abuse.ts";
import { recordAudit } from "../security/audit.ts";
import { recordLoginAttempt } from "../security/rateLimit.ts";
import { findAdminById } from "../admin/accounts.ts";
import { entrySettings } from "../admin/installation.ts";
import { issueLoginTicket, totpEnabled } from "../admin/totp.ts";
import { beginAdminSession } from "../admin/sessionStart.ts";
import { openMailboxSession } from "./auth.ts";
import { activeBakaId, callbackUrl, type ActiveBakaId } from "../bakaid/settings.ts";
import { BakaIdError, discover, exchangeCode, readUserinfo, revokeToken, verifyIdToken, pkcePair, type Discovery } from "../bakaid/oidc.ts";
import {
  FLOW_TTL_MS, adminLinkBySub, consumeFlow, createFlow, createPending, dropPending, linkAdmin, linkMailbox, mailboxLink,
  mailboxLinkBySub, mailboxPassword, markMailboxPasswordStale, peekFlowPurpose, readPending, touchAdminLink, touchMailboxLink,
  unlinkMailbox, type FlowPurpose, type Identity,
} from "../bakaid/store.ts";
import { BINDING_COOKIE, BINDING_PATH, clearPendingCookie, pendingToken, setPendingCookie } from "../bakaid/mailbox.ts";
import { effectiveRegistrationMode } from "../security/registration.ts";

// Baka ID 登录（OAuth 2.0 授权码 + PKCE + OpenID Connect）。
// 回调来自 Baka ID 的页面跳转（跨站的顶层 GET），所以这组接口不放在 /api/auth 下面（那里拒绝跨站请求），
// 由 state、浏览器绑定 cookie、PKCE、nonce 与 iss 共同保证这次回调属于发起它的浏览器与这次登录。
export const bakaidRouter = Router();

const SCOPE = "openid username name";
/** 后台登录要求 Baka ID 在 15 分钟内确认过身份 */
export const ADMIN_MAX_AGE_S = 15 * 60;

const addressOf = (request: Request) => clientAddress(request.headers as Record<string, unknown>, request.socket.remoteAddress);

function noStoreRedirect(response: Response, location: string): void {
  response.setHeader("cache-control", "no-store");
  response.redirect(302, location);
}

/** 浏览器绑定：随机值放在只给 /api/bakaid 用的 cookie 里，回调时与这次过程核对 */
export function ensureBinding(request: Request, response: Response): string {
  const existing = parseCookies(request)[BINDING_COOKIE] ?? "";
  const binding = /^[A-Za-z0-9_-]{43}$/.test(existing) ? existing : randomToken(32);
  appendCookie(response, buildCookie(BINDING_COOKIE, binding, { path: BINDING_PATH, maxAgeSeconds: Math.floor(FLOW_TTL_MS / 1000), httpOnly: true, sameSite: "Lax" }));
  return binding;
}

export function authorizeUrl(discovery: Discovery, active: ActiveBakaId, flow: { state: string; verifier: string; nonce: string },
  redirectUri: string, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams({
    response_type: "code", client_id: active.clientId, redirect_uri: redirectUri, scope: SCOPE,
    state: flow.state, nonce: flow.nonce, code_challenge: pkcePair(flow.verifier), code_challenge_method: "S256", ...extra,
  });
  return `${discovery.authorization_endpoint}?${query}`;
}

/** 登录后只允许回到邮箱里的页面 */
export function safeMailReturn(value: unknown): string {
  if (typeof value !== "string") return "/mail";
  return /^\/mail(?:\/(?:search|drafts|contacts|settings))?(?:\?[A-Za-z0-9=&%._~+-]{0,500})?$/.test(value) ? value : "/mail";
}

function sameSecret(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right) && a.length === b.length;
}

// ---------- 公开 ----------

bakaidRouter.get("/config", (_request, response) => {
  const active = activeBakaId();
  ok(response, { login: Boolean(active), adminLogin: Boolean(active?.adminLogin) });
});

/**
 * 开始用 Baka ID 登录邮箱。登录页的按钮直接打开这个地址；
 * 也可以登记为 Baka ID 应用的「发起登录地址」，那时会带上 iss，需要与设置的地址一致。
 */
bakaidRouter.get("/start", async (request, response) => {
  const address = addressOf(request);
  enforceBudget("bakaid", fingerprint("bakaid-start", address));
  const active = activeBakaId();
  if (!active) { noStoreRedirect(response, "/login?bakaid=off"); return; }
  if (request.query.iss !== undefined && request.query.iss !== active.issuer) { noStoreRedirect(response, "/login?bakaid=failed"); return; }
  let discovery: Discovery;
  try { discovery = await discover(active.issuer); } catch { noStoreRedirect(response, "/login?bakaid=unavailable"); return; }
  const binding = ensureBinding(request, response);
  const redirectUri = callbackUrl(request);
  const flow = createFlow({ purpose: "login", binding, issuer: active.issuer, clientId: active.clientId, redirectUri,
    returnTo: safeMailReturn(request.query.redirect), identityHash: fingerprint("mail-login", address) });
  noStoreRedirect(response, authorizeUrl(discovery, active, flow, redirectUri));
});

/**
 * 用 Baka ID 注册（注册模式为「仅 Baka ID」时）：先到 Baka ID 确认身份，回来后在注册页填账号名与密码。
 * 这个 Baka ID 已经有邮箱时直接登录那个邮箱。
 */
bakaidRouter.get("/register", async (request, response) => {
  const address = addressOf(request);
  enforceBudget("bakaid", fingerprint("bakaid-start", address));
  const active = activeBakaId();
  if (!active || effectiveRegistrationMode() !== "bakaid") { noStoreRedirect(response, "/register?bakaid=register-off"); return; }
  let discovery: Discovery;
  try { discovery = await discover(active.issuer); } catch { noStoreRedirect(response, "/register?bakaid=unavailable"); return; }
  const binding = ensureBinding(request, response);
  const redirectUri = callbackUrl(request);
  const flow = createFlow({ purpose: "register", binding, issuer: active.issuer, clientId: active.clientId, redirectUri,
    identityHash: fingerprint("mail-login", address) });
  noStoreRedirect(response, authorizeUrl(discovery, active, flow, redirectUri));
});

/** 刚用 Baka ID 登录、还没关联邮箱的身份（登录页据此提示「登录后会自动关联」） */
bakaidRouter.get("/pending", (request, response) => {
  const pending = readPending(pendingToken(request));
  const active = activeBakaId();
  ok(response, { pending: pending && active && pending.issuer === active.issuer
    ? { username: pending.username, name: pending.name, expiresAt: new Date(pending.expiresMs).toISOString() } : null });
});

bakaidRouter.delete("/pending", requireSameOrigin, (request, response) => {
  dropPending(pendingToken(request));
  clearPendingCookie(response);
  ok(response, { cleared: true });
});

// ---------- 邮箱里的关联 ----------

function linkView(mailbox: string) {
  const link = mailboxLink(mailbox);
  return link ? { username: link.username, name: link.name, passwordState: link.passwordState, linkedAt: link.createdAt, lastLoginAt: link.lastLoginAt } : null;
}

bakaidRouter.get("/link", requireMail, (request, response) => {
  ok(response, { available: Boolean(activeBakaId()), link: linkView(request.mail!.sessionRow.mailbox) });
});

/** 关联 Baka ID：先输入邮箱密码确认是本人，再跳转到 Baka ID */
bakaidRouter.post("/link", requireSameOrigin, requireMail, requireCsrf, async (request, response) => {
  const mailbox = request.mail!.sessionRow.mailbox;
  enforceBudget("bakaid-link", fingerprint("bakaid-link", mailbox));
  const body = await readJson<{ password?: string }>(request, { maxBytes: 2048 });
  const active = activeBakaId();
  if (!active) { fail(response, 409, "管理员还没有开启 Baka ID 登录"); return; }
  const password = String(body.password ?? "");
  if (!password || password.length > 200 || !sameSecret(password, request.mail!.session.revealPassword())) {
    fail(response, 401, "邮箱密码不正确");
    return;
  }
  let discovery: Discovery;
  try { discovery = await discover(active.issuer); } catch (error) {
    fail(response, 503, error instanceof BakaIdError ? error.message : "暂时连不上 Baka ID，请稍后再试");
    return;
  }
  const binding = ensureBinding(request, response);
  const redirectUri = callbackUrl(request);
  const flow = createFlow({ purpose: "link", binding, issuer: active.issuer, clientId: active.clientId, redirectUri,
    mailbox, password, identityHash: fingerprint("mail-login", addressOf(request)) });
  ok(response, { url: authorizeUrl(discovery, active, flow, redirectUri) });
});

bakaidRouter.delete("/link", requireSameOrigin, requireMail, requireCsrf, (request, response) => {
  const mailbox = request.mail!.sessionRow.mailbox;
  const removed = unlinkMailbox(mailbox);
  if (removed) {
    recordAudit({ actorType: "mailbox", actor: mailbox, action: "mailbox.bakaid.unlinked",
      summary: "断开了 Baka ID，删除了保存的邮箱密码", requestId: requestId(request) });
  }
  ok(response, { unlinked: removed });
});

// ---------- 回调 ----------

function errorTarget(purpose: FlowPurpose | null, returnTo: string): string {
  if (purpose === "link") return "/mail/settings";
  if (purpose === "admin-login") return returnTo || entrySettings().adminBase;
  if (purpose === "admin-link") return `${returnTo || entrySettings().adminBase}/security`;
  if (purpose === "register") return "/register";
  return "/login";
}

function withResult(path: string, result: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}bakaid=${encodeURIComponent(result)}`;
}

bakaidRouter.get("/callback", async (request, response) => {
  const address = addressOf(request);
  enforceBudget("bakaid", fingerprint("bakaid-callback", address));
  const state = typeof request.query.state === "string" ? request.query.state : "";
  const binding = parseCookies(request)[BINDING_COOKIE] ?? "";
  const peek = peekFlowPurpose(state, binding);
  const flow = consumeFlow(state, binding);
  clearCookie(response, BINDING_COOKIE, BINDING_PATH);
  if (!flow) { noStoreRedirect(response, withResult(errorTarget(peek?.purpose ?? null, peek?.returnTo ?? ""), "expired")); return; }
  const back = (result: string) => noStoreRedirect(response, withResult(errorTarget(flow.purpose, flow.return_to), result));

  if (typeof request.query.error === "string") { back(request.query.error === "access_denied" ? "cancelled" : "failed"); return; }
  // 授权回应必须带 iss，并且就是发起时的那个 Baka ID（防止被换成别的服务的回应）
  if (request.query.iss !== flow.issuer) { back("failed"); return; }
  const active = activeBakaId();
  if (!active || active.issuer !== flow.issuer || active.clientId !== flow.client_id) { back("off"); return; }
  const code = typeof request.query.code === "string" ? request.query.code : "";
  if (!code || code.length > 512) { back("failed"); return; }

  let identity: Identity & { authTime: number };
  try {
    const discovery = await discover(flow.issuer);
    const tokens = await exchangeCode(discovery, { clientId: active.clientId, secret: active.secret, code, verifier: flow.verifier, redirectUri: flow.redirect_uri });
    const claims = await verifyIdToken(tokens.idToken, { issuer: flow.issuer, clientId: active.clientId, nonce: flow.nonce, jwksUri: discovery.jwks_uri });
    const info = claims.username || claims.name ? { username: claims.username, name: claims.name } : await readUserinfo(discovery, tokens.accessToken, claims.sub);
    void revokeToken(discovery, { clientId: active.clientId, secret: active.secret, token: tokens.accessToken });
    identity = { issuer: flow.issuer, sub: claims.sub, username: info.username, name: info.name, authTime: claims.authTime };
  } catch (error) {
    const code = error instanceof BakaIdError ? error.code : "unclassified";
    recordAudit({ actorType: "system", action: "bakaid.callback-failed", summary: `${flow.purpose}: ${code}`, requestId: requestId(request),
      identityHash: flow.identity_hash });
    back(code === "unreachable" ? "unavailable" : "failed");
    return;
  }

  if (flow.purpose === "login") { await finishMailboxLogin(request, response, flow.return_to, flow.identity_hash, identity); return; }
  if (flow.purpose === "register") {
    // 已经有邮箱的 Baka ID 直接登录；没有的记下身份，回注册页填账号名与密码
    if (mailboxLinkBySub(identity.issuer, identity.sub)) { await finishMailboxLogin(request, response, "/mail", flow.identity_hash, identity); return; }
    if (effectiveRegistrationMode() !== "bakaid") { back("register-off"); return; }
    dropPending(pendingToken(request));
    setPendingCookie(response, createPending(identity));
    noStoreRedirect(response, "/register?bakaid=verified");
    return;
  }
  if (flow.purpose === "link") {
    const result = linkMailbox(flow.mailbox, identity, flow.password);
    if (result === "taken") { back("taken"); return; }
    recordAudit({ actorType: "mailbox", actor: flow.mailbox, action: "mailbox.bakaid.linked",
      summary: `连接了 Baka ID${identity.username ? ` @${identity.username}` : ""}`, requestId: requestId(request) });
    noStoreRedirect(response, withResult("/mail/settings", "linked"));
    return;
  }
  if (flow.purpose === "admin-link") {
    const admin = flow.admin_id ? findAdminById(flow.admin_id) : undefined;
    if (!admin || !admin.is_active) { back("failed"); return; }
    if (linkAdmin(admin.id, identity) === "taken") { back("taken"); return; }
    recordAudit({ actorType: "admin", actor: admin.username, action: "admin.bakaid.linked", targetType: "admin", targetId: String(admin.id),
      summary: `连接了 Baka ID${identity.username ? ` @${identity.username}` : ""}`, requestId: requestId(request) });
    noStoreRedirect(response, withResult(`${flow.return_to || entrySettings().adminBase}/security`, "linked"));
    return;
  }
  await finishAdminLogin(request, response, flow.return_to, identity);
});

async function finishMailboxLogin(request: Request, response: Response, returnTo: string, identityHash: string,
  identity: Identity): Promise<void> {
  const link = mailboxLinkBySub(identity.issuer, identity.sub);
  if (!link) {
    // 还没关联：记住这个身份，用邮箱密码登录一次就会关联
    dropPending(pendingToken(request));
    setPendingCookie(response, createPending(identity));
    noStoreRedirect(response, "/login?bakaid=unlinked");
    return;
  }
  const password = mailboxPassword(link);
  if (!password) { noStoreRedirect(response, "/login?bakaid=stale"); return; }
  const result = await openMailboxSession(request, response, link.mailbox, password, identityHash,
    `通过 Baka ID 登录${identity.username ? `（@${identity.username}）` : ""}`);
  if (result === "unavailable") { noStoreRedirect(response, "/login?bakaid=mail-unavailable"); return; }
  if (result === "bad-credentials") {
    // 邮箱密码在别处改过：删掉保存的密码，请用户用新密码登录一次
    markMailboxPasswordStale(link.mailbox);
    recordAudit({ actorType: "mailbox", actor: link.mailbox, action: "mailbox.bakaid.password-stale",
      summary: "保存的邮箱密码已经登录不了，需要用新密码登录一次", requestId: requestId(request), identityHash });
    noStoreRedirect(response, "/login?bakaid=stale");
    return;
  }
  touchMailboxLink(link.mailbox, identity);
  recordLoginAttempt("mail-login", identityHash, link.mailbox, true, "bakaid");
  dropPending(pendingToken(request));
  clearPendingCookie(response);
  noStoreRedirect(response, safeMailReturn(returnTo));
}

async function finishAdminLogin(request: Request, response: Response, base: string, identity: Identity & { authTime: number }): Promise<void> {
  const entry = entrySettings().adminBase;
  const loginPage = base === entry ? base : entry;
  const now = Math.floor(Date.now() / 1000);
  if (!identity.authTime || now - identity.authTime > ADMIN_MAX_AGE_S + 60) { noStoreRedirect(response, withResult(loginPage, "reauth")); return; }
  const active = activeBakaId();
  if (!active?.adminLogin) { noStoreRedirect(response, withResult(loginPage, "off")); return; }
  const link = adminLinkBySub(identity.issuer, identity.sub);
  const admin = link ? findAdminById(link.adminId) : undefined;
  if (!link || !admin || !admin.is_active) {
    recordAudit({ actorType: "system", action: "admin.bakaid.login-unlinked",
      summary: `没有连接后台账号的 Baka ID 尝试登录后台${identity.username ? `（@${identity.username}）` : ""}`, requestId: requestId(request) });
    noStoreRedirect(response, withResult(loginPage, "unlinked"));
    return;
  }
  const loginIdentity = fingerprint("admin-login", addressOf(request));
  touchAdminLink(admin.id, identity);
  if (totpEnabled(admin.id)) {
    // 开启了二步验证的管理员，Baka ID 之后仍要输入动态码；票据放在地址的 # 后面，不会发给服务器或写进日志
    recordAudit({ actorType: "admin", actor: admin.username, action: "admin.bakaid.login-totp",
      summary: "Baka ID 确认身份，等待二步验证", requestId: requestId(request), identityHash: loginIdentity });
    noStoreRedirect(response, `${loginPage}?bakaid=totp#bakaid-ticket=${issueLoginTicket(admin.id, loginIdentity)}`);
    return;
  }
  beginAdminSession(request, response, admin, loginIdentity, "bakaid");
  recordLoginAttempt("admin-login", loginIdentity, admin.username, true, "bakaid");
  noStoreRedirect(response, `${entry}/overview`);
}
