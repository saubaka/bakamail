import { Router, type Request, type Response } from "express";
import { accountFailure, type AccountOperation } from "../mail/accountFailure.ts";
import { appVersion, config } from "../config.ts";
import { db, getIntSetting, getSetting, nowIso, setSetting } from "../db.ts";
import {
  clearCookie,
  fail,
  ok,
  readJson,
  requestId,
  sendJson,
} from "../http/kit.ts";
import {
  ADMIN_COOKIE,
  listAdminSessions,
  revokeAdminSession,
  revokeAdminSessionsFor,
} from "../http/session.ts";
import { requireAdmin, requireCsrf, requirePermission } from "../http/auth.ts";
import { issueHumanCheck } from "../security/humanCheck.ts";
import { clientAddress, fingerprint } from "../security/identity.ts";
import {
  blockIdentity,
  globalFailureCount,
  globalAttemptCount,
  listBlockedIdentities,
  listLoginLogs,
  loginRiskBackoff,
  completeLoginAttempt,
  reserveLoginAttempt,
  failureLimit,
  isIdentityBlocked,
  limitWindowMs,
  loginLimitState,
  recordLoginAttempt,
  unblockIdentity,
} from "../security/rateLimit.ts";
import { listAuditLogs, recordAudit } from "../security/audit.ts";
import {
  countAdmins,
  createAdmin,
  findAdminById,
  type AdminRole,
  type AdminUser,
  hasPermission,
  listAdmins,
  permissionList,
  setAdminActive,
  setAdminPassword,
  setAdminRole,
  normalizeRole,
  verifyAdminCredentials,
} from "../admin/accounts.ts";
import { checkInvite, createInvite, listInvites, revokeInvite } from "../admin/invites.ts";
import { beginTotpSetup, checkTicket, confirmTotpSetup, consumeTicket, disableTotp, issueLoginTicket, TICKET_TTL_MS,
  totpEnabled, totpState, verifySecondFactor } from "../admin/totp.ts";
import { mailboxStats, queueEntries, statsAvailable } from "../admin/mailstats.ts";
import { hasLocalMailboxData, localMailboxOwners, purgeLocalMailboxData } from "../admin/accountCleanup.ts";
import { domainCheck } from "../admin/domainCheck.ts";
import { parseLogLimit, readMailLogSnapshot, readDockerMailLogs } from "../admin/mailLogs.ts";
import {
  changeMailboxPassword,
  createMailbox,
  listAccounts,
  listCredentials,
  maddyRunnerReady,
  removeMailbox,
  repairMailbox,
  runMaddy,
} from "../mail/accounts.ts";
import { dropSessionsForMailbox } from "../mail/registry.ts";
import { listMailboxLinks, markMailboxPasswordStale } from "../bakaid/store.ts";
import { activeBakaId } from "../bakaid/settings.ts";
import { bakaidAdminAuthRouter, bakaidAdminRouter } from "./bakaidAdmin.ts";
import { beginAdminSession } from "../admin/sessionStart.ts";
import { revokeMailSessionsFor } from "../http/session.ts";
import { isManageableLocalAccount, isValidLocalAccount, normalizeMailboxAccount } from "../mail/session.ts";

const unmanageableAccount = () => `这个地址不是本站邮件域名 @${config.mail.domain} 下的邮箱，后台不能直接管理`;
import { passwordProblem } from "../security/passwords.ts";
import { REGISTRATION_MODES, registrationLimits, registrationMode } from "../security/registration.ts";
import { admitLogin, rejectLoginBusy } from "../security/loginGuard.ts";
import { humanVerificationRouter } from "./humanVerification.ts";
import { seoRouter } from "./seo.ts";
import { railBadges } from "../admin/navBadges.ts";
import { anonymousRequestBudget, enforceBudget } from "../security/abuse.ts";
import { appearanceRouter } from "./appearance.ts";
import { inviteLimitsProblem } from '../../../shared/invitePolicy.ts';

export const adminRouter = Router();

const ADMIN_LOGIN_PURPOSE = "admin-login";

adminRouter.get("/human-check", (request, response) => {
  const address = clientAddress(
    request.headers as Record<string, unknown>,
    request.socket.remoteAddress,
  );
  const identity = fingerprint(ADMIN_LOGIN_PURPOSE, address);
  const challenge = issueHumanCheck(ADMIN_LOGIN_PURPOSE, identity, fingerprint("auth-source", address));
  ok(response, {
    nonce: challenge.nonce,
    image: challenge.imageData,
    expiresIn: challenge.expiresIn,
  });
});

function startAdminSession(request: Request, response: Response, admin: AdminUser, identity: string,
  method: "password" | "totp" | "recovery"): void {
  const created = beginAdminSession(request, response, admin, identity, method);
  ok(response, {
    username: admin.username,
    role: admin.role,
    permissions: permissionList(admin.role),
    csrfToken: created.csrfToken,
    expiresAt: created.expiresAt,
  });
}

adminRouter.post("/auth/login", anonymousRequestBudget("admin-login"), async (request, response) => {
  const body = await readJson<{
    username?: string;
    password?: string;
    humanNonce?: string;
    humanAnswer?: string;
  }>(request);
  const address = clientAddress(
    request.headers as Record<string, unknown>,
    request.socket.remoteAddress,
  );
  const identity = fingerprint(ADMIN_LOGIN_PURPOSE, address);
  const username = String(body.username ?? "").trim().toLowerCase().slice(0, 200);
  if (!(await admitLogin(ADMIN_LOGIN_PURPOSE, identity, username, fingerprint("auth-source", address),
    String(body.humanNonce ?? ""), String(body.humanAnswer ?? ""), response))) return;
  const password = String(body.password ?? "");
  if (!username || !password || password.length > 200) { fail(response, 400, "请输入有效的账号名和密码"); return; }
  const attemptId = reserveLoginAttempt(ADMIN_LOGIN_PURPOSE, identity, username);
  if (attemptId === null) { rejectLoginBusy(response); return; }
  let success = false, attemptFinished = false;
  try {
  await loginRiskBackoff(ADMIN_LOGIN_PURPOSE, identity, username);
  const verified = await verifyAdminCredentials(username, password);
  if (!verified.ok) {
    completeLoginAttempt(attemptId, false, "bad-credentials");
    if (globalFailureCount(15 * 60_000) >= getIntSetting("global_failure_alert", config.security.globalFailureAlert)) {
      recordAudit({
        actorType: "system",
        action: "admin-login.global-threshold",
        summary: "后台登录失败全局阈值告警",
        identityHash: identity,
      });
    }
    fail(response, 401, verified.reason);
    return;
  }

  if (totpEnabled(verified.admin.id)) {
    completeLoginAttempt(attemptId, false, "totp-pending");
    attemptFinished = true;
    ok(response, { totpRequired: true, ticket: issueLoginTicket(verified.admin.id, identity), expiresInSeconds: TICKET_TTL_MS / 1000 });
    return;
  }
  success = true;
  startAdminSession(request, response, verified.admin, identity, "password");
  } finally { if (!attemptFinished) completeLoginAttempt(attemptId, success, success ? "ok" : "interrupted"); }
});

adminRouter.post("/auth/login/totp", anonymousRequestBudget("admin-login"), async (request, response) => {
  const body = await readJson<{ ticket?: string; code?: string }>(request, { maxBytes: 2048 });
  const address = clientAddress(request.headers as Record<string, unknown>, request.socket.remoteAddress);
  const identity = fingerprint(ADMIN_LOGIN_PURPOSE, address);
  if (isIdentityBlocked(identity)) {
    sendJson(response, 403, { ok: false, code: "source_blocked", data: null, error: "该来源已被禁止登录，请联系管理员" });
    return;
  }
  const state = loginLimitState(ADMIN_LOGIN_PURPOSE, identity);
  if (state.limited) {
    response.setHeader("retry-after", String(state.retryAfterSeconds));
    sendJson(response, 429, { ok: false, code: "login_cooldown", error: "失败次数过多，请等待冷却结束后再试",
      data: { retryAfterSeconds: state.retryAfterSeconds } });
    return;
  }
  const ticket = checkTicket(String(body.ticket ?? ""), identity);
  if (!ticket.ok) {
    fail(response, 401, "登录已超时或已失效，请重新输入账号和密码");
    return;
  }
  const admin = findAdminById(ticket.adminId);
  if (!admin || !admin.is_active) {
    consumeTicket(ticket.id);
    fail(response, 401, "管理员账号不可用");
    return;
  }
  const method = verifySecondFactor(admin.id, String(body.code ?? ""));
  if (!method) {
    recordLoginAttempt(ADMIN_LOGIN_PURPOSE, identity, admin.username, false, "bad-totp");
    fail(response, 401, "验证码不正确，请核对验证器应用中的 6 位数字，或使用恢复码");
    return;
  }
  if (!consumeTicket(ticket.id)) {
    fail(response, 401, "登录已失效，请重新输入账号和密码");
    return;
  }
  recordLoginAttempt(ADMIN_LOGIN_PURPOSE, identity, admin.username, true, "ok");
  startAdminSession(request, response, admin, identity, method);
});

adminRouter.post("/auth/logout", requireAdmin, requireCsrf, (request, response) => {
  const context = request.admin;
  if (context) revokeAdminSession(context.sessionRow.id);
  clearCookie(response, ADMIN_COOKIE);
  ok(response, { loggedOut: true });
});

adminRouter.get("/auth/me", requireAdmin, (request, response) => {
  const context = request.admin;
  if (!context) return;
  ok(response, {
    username: context.admin.username,
    displayName: context.admin.display_name,
    role: context.role,
    permissions: permissionList(context.role),
    csrfToken: context.sessionRow.csrf_token,
    runner: config.maddy.runner,
    statsAvailable: statsAvailable(),
  });
});

adminRouter.use(bakaidAdminAuthRouter);

adminRouter.use(requireAdmin, requireCsrf);
adminRouter.use(bakaidAdminRouter);
adminRouter.use(appearanceRouter);
adminRouter.use(humanVerificationRouter);
adminRouter.use(seoRouter);

adminRouter.get("/nav-badges", (request, response) => { ok(response, railBadges(request.admin!.admin.role as AdminRole)); });

function totpBudget(request: Request): void {
  enforceBudget("admin-totp", fingerprint("admin-totp", clientAddress(request.headers as Record<string, unknown>, request.socket.remoteAddress)));
}

adminRouter.get("/auth/totp", (request, response) => {
  ok(response, totpState(request.admin!.admin.id));
});

adminRouter.post("/auth/totp/setup", (request, response) => {
  totpBudget(request);
  const admin = request.admin!.admin;
  const setup = beginTotpSetup(admin.id, admin.username);
  if (!setup) { fail(response, 409, "二步验证已经启用；如需重新绑定，请先停用再重新启用"); return; }
  recordAudit({ actorType: "admin", actor: admin.username, action: "admin.totp.setup-started", targetType: "admin",
    targetId: String(admin.id), requestId: requestId(request) });
  ok(response, setup);
});

adminRouter.post("/auth/totp/enable", async (request, response) => {
  totpBudget(request);
  const admin = request.admin!.admin;
  const body = await readJson<{ code?: string }>(request, { maxBytes: 1024 });
  const recoveryCodes = confirmTotpSetup(admin.id, String(body.code ?? "").trim());
  if (!recoveryCodes) { fail(response, 400, "验证码不正确，请核对验证器应用中的 6 位数字和手机时间后重试"); return; }
  recordAudit({ actorType: "admin", actor: admin.username, action: "admin.totp.enabled", targetType: "admin",
    targetId: String(admin.id), requestId: requestId(request) });
  ok(response, { recoveryCodes });
});

adminRouter.post("/auth/totp/disable", async (request, response) => {
  totpBudget(request);
  const admin = request.admin!.admin;
  const body = await readJson<{ password?: string; code?: string }>(request, { maxBytes: 2048 });
  const password = String(body.password ?? "");
  const checked = password && password.length <= 200 ? await verifyAdminCredentials(admin.username, password) : { ok: false as const };
  if (!checked.ok) { fail(response, 401, "密码不正确"); return; }
  if (!verifySecondFactor(admin.id, String(body.code ?? ""))) { fail(response, 401, "验证码不正确"); return; }
  disableTotp(admin.id);
  recordAudit({ actorType: "admin", actor: admin.username, action: "admin.totp.disabled", targetType: "admin",
    targetId: String(admin.id), requestId: requestId(request) });
  ok(response, { disabled: true });
});

adminRouter.get("/overview", requirePermission("mail.account.read"), async (_request, response) => {
  const stats = mailboxStats();
  const queue = queueEntries();
  ok(response, {
    accounts: stats.length,
    messages: stats.reduce((sum, item) => sum + item.messages, 0),
    unseen: stats.reduce((sum, item) => sum + item.unseen, 0),
    queueLength: queue.length,
    recentFailures: globalFailureCount(24 * 60 * 60 * 1000),
    loginFailures15m: globalFailureCount(15 * 60 * 1000),
    failureAlertThreshold: config.security.globalFailureAlert,
    statsAvailable: statsAvailable(),
    maddyRunner: config.maddy.runner,
  });
});

adminRouter.get("/accounts", requirePermission("mail.account.read"), async (_request, response) => {
  let credentials: string[];
  let accounts: string[];
  try {
    [credentials, accounts] = await Promise.all([listCredentials(), listAccounts()]);
  } catch {
    fail(response, 502, "无法读取邮局账号列表，请稍后重试；现有账号未发生变化");
    return;
  }
  const stats = new Map(mailboxStats().map((item) => [item.mailbox, item]));
  const rows = [] as {
    mailbox: string;
    manageable: boolean;
    hasCredential: boolean;
    hasMailbox: boolean;
    messages: number;
    unseen: number;
    folders: number;
    broken: boolean;
    needsCleanup: boolean;
    bakaid: { username: string; name: string; passwordState: "ok" | "stale"; linkedAt: string; lastLoginAt: string } | null;
  }[];
  const localOwners = new Set(localMailboxOwners());
  const links = listMailboxLinks();
  const all = new Set([...credentials, ...accounts, ...localOwners]);
  for (const mailbox of [...all].sort()) {
    const stat = stats.get(mailbox);
    const manageable = isManageableLocalAccount(mailbox, config.mail.domain);
    const hasCredential = credentials.includes(mailbox);
    const hasMailbox = accounts.includes(mailbox);
    const needsCleanup = !hasCredential && !hasMailbox && localOwners.has(mailbox);
    rows.push({
      mailbox,
      manageable,
      hasCredential,
      hasMailbox,
      messages: stat?.messages ?? 0,
      unseen: stat?.unseen ?? 0,
      folders: stat?.folders.length ?? 0,
      broken: hasCredential !== hasMailbox || needsCleanup,
      needsCleanup,
      bakaid: (() => {
        const link = links.get(mailbox);
        return link ? { username: link.username, name: link.name, passwordState: link.passwordState,
          linkedAt: link.createdAt, lastLoginAt: link.lastLoginAt } : null;
      })(),
    });
  }
  ok(response, { accounts: rows, statsAvailable: statsAvailable() });
});

function reportAccountFailure(request: Request, response: Response, operation: AccountOperation,
  account: string, error: unknown, revokedSessions?: number): void {
  const failure = accountFailure(operation, error);
  recordAudit({
    actorType: "admin", actor: request.admin?.admin.username ?? "",
    action: `admin.account.${operation}-failed`, targetType: "mailbox", targetId: account,
    summary: `${failure.code}; outcome=${failure.outcome}${revokedSessions === undefined ? "" : `; revoked=${revokedSessions}`}`,
    requestId: requestId(request),
  });
  sendJson(response, 502, { ok: false, code: failure.code, error: failure.message,
    data: { account, outcome: failure.outcome, requiresAdminReview: true,
      ...(revokedSessions === undefined ? {} : { revokedSessions }) } });
}

adminRouter.post("/accounts", requirePermission("mail.account.write"), async (request, response) => {
  const body = await readJson<{ account?: string; password?: string }>(request);
  const account = normalizeMailboxAccount(String(body.account ?? ""), config.mail.domain);
  const password = String(body.password ?? "");
  if (!isValidLocalAccount(account, config.mail.domain)) {
    fail(response, 400, `账号名需为 3-50 位小写字母、数字、下划线、点或短横线，域名 ${config.mail.domain}`);
    return;
  }
  const weak = passwordProblem(password);
  if (weak) {
    fail(response, 400, weak);
    return;
  }
  try {
    await createMailbox(account, password);
  } catch (error) {
    reportAccountFailure(request, response, "create", account, error);
    return;
  }
  recordAudit({
    actorType: "admin",
    actor: request.admin?.admin.username ?? "",
    action: "admin.account.create",
    targetType: "mailbox",
    targetId: account,
    requestId: requestId(request),
  });
  ok(response, { created: account });
});

adminRouter.post(
  "/accounts/repair",
  requirePermission("mail.account.write"),
  async (request, response) => {
    const body = await readJson<{ account?: string; password?: string; confirm?: boolean }>(request);
    const account = normalizeMailboxAccount(String(body.account ?? ""), config.mail.domain);
    if (body.confirm !== true) {
      fail(response, 400, "修复账号需要先确认");
      return;
    }
    if (!isManageableLocalAccount(account, config.mail.domain)) {
      fail(response, 400, unmanageableAccount());
      return;
    }
    let credentials: string[], accounts: string[];
    try {
      [credentials, accounts] = await Promise.all([listCredentials(), listAccounts()]);
    } catch (error) {
      reportAccountFailure(request, response, "repair", account, error);
      return;
    }
    const missingCredential = !credentials.includes(account);
    const missingMailbox = !accounts.includes(account);
    if (!missingCredential && !missingMailbox) {
      ok(response, { account, repaired: [] as string[] });
      return;
    }
    if (missingCredential) {
      const weak = passwordProblem(String(body.password ?? ""));
      if (weak) {
        fail(response, 400, weak);
        return;
      }
    }
    try {
      const result = await repairMailbox(account, String(body.password ?? ""));
      recordAudit({
        actorType: "admin",
        actor: request.admin?.admin.username ?? "",
        action: "admin.account.repair",
        targetType: "mailbox",
        targetId: account,
        summary: `补建 ${result.repaired.join(", ") || "无需修复"}`,
        requestId: requestId(request),
      });
      ok(response, { account, ...result });
    } catch (error) {
      reportAccountFailure(request, response, "repair", account, error);
    }
  },
);

adminRouter.post(
  "/accounts/password",
  requirePermission("mail.account.write"),
  async (request, response) => {
    const body = await readJson<{ account?: string; password?: string; confirm?: boolean }>(request);
    const account = String(body.account ?? "").trim().toLowerCase();
    if (body.confirm !== true) {
      fail(response, 400, "重置密码需要先确认");
      return;
    }
    if (!isManageableLocalAccount(account, config.mail.domain)) {
      fail(response, 400, unmanageableAccount());
      return;
    }
    const weak = passwordProblem(String(body.password ?? ""));
    if (weak) {
      fail(response, 400, weak);
      return;
    }
    let existing: string[];
    try {
      existing = await listCredentials();
    } catch {
      fail(response, 502, "无法读取邮局账号列表，请稍后重试；密码没有改动");
      return;
    }
    if (!existing.includes(account)) {
      fail(response, 404, "这个账号不存在或缺少登录凭据，请刷新账号列表后再试");
      return;
    }
    try {
      await changeMailboxPassword(account, String(body.password ?? ""));
    } catch (error) {
      const revoked = revokeMailSessionsFor(account);
      await dropSessionsForMailbox(account);
      reportAccountFailure(request, response, "password", account, error, revoked);
      return;
    }
    const revoked = revokeMailSessionsFor(account);
    await dropSessionsForMailbox(account);
    const bakaidStale = markMailboxPasswordStale(account);
    recordAudit({
      actorType: "admin",
      actor: request.admin?.admin.username ?? "",
      action: "admin.account.password",
      targetType: "mailbox",
      targetId: account,
      summary: `已重置密码并强制下线 ${revoked} 个会话${bakaidStale ? "；Baka ID 登录需先用新密码登录一次" : ""}`,
      requestId: requestId(request),
    });
    ok(response, { account, revokedSessions: revoked });
  },
);

adminRouter.post(
  "/accounts/remove",
  requirePermission("mail.account.write"),
  async (request, response) => {
    const body = await readJson<{ account?: string; confirm?: boolean }>(request);
    const account = String(body.account ?? "").trim().toLowerCase();
    if (body.confirm !== true) {
      fail(response, 400, "删除账号需要先确认");
      return;
    }
    if (!isManageableLocalAccount(account, config.mail.domain)) {
      fail(response, 400, unmanageableAccount());
      return;
    }
    let revoked = 0;
    let alreadyAbsent = false;
    try {
      const [beforeCredentials, beforeAccounts] = await Promise.all([listCredentials(), listAccounts()]);
      alreadyAbsent = !beforeCredentials.includes(account) && !beforeAccounts.includes(account);
      if (alreadyAbsent && !hasLocalMailboxData(account)) {
        fail(response, 404, "账号及关联数据不存在");
        return;
      }
      revoked = revokeMailSessionsFor(account);
      await dropSessionsForMailbox(account);
      if (!alreadyAbsent) {
        await new Promise((done) => setTimeout(done, 300));
        await removeMailbox(account);
      }
      const [afterCredentials, afterAccounts] = await Promise.all([listCredentials(), listAccounts()]);
      if (afterCredentials.includes(account) || afterAccounts.includes(account)) {
        throw new Error("邮局仍有该账号，禁止清理 BFF 数据");
      }
    } catch (error) {
      reportAccountFailure(request, response, "remove", account, error, revoked);
      return;
    }
    let purged: Record<string, number>;
    try {
      purged = purgeLocalMailboxData(account);
    } catch {
      try {
        recordAudit({
          actorType: "admin", actor: request.admin?.admin.username ?? "",
          action: "admin.account.remove-data-failed", targetType: "mailbox", targetId: account,
          summary: "邮局账号已不存在；BFF 关联数据清理未确认，需要按原地址重试删除",
          requestId: requestId(request),
        });
      } catch { }
      sendJson(response, 502, { ok: false, code: "account_data_cleanup_failed",
        error: "邮局账号已移除，但关联数据清理未确认；请刷新列表后对原地址重试删除",
        data: { account, outcome: "mailbox_removed_data_pending", requiresAdminReview: true,
          revokedSessions: revoked } });
      return;
    }
    recordAudit({
      actorType: "admin",
      actor: request.admin?.admin.username ?? "",
      action: "admin.account.remove",
      targetType: "mailbox",
      targetId: account,
      summary: `强制下线 ${revoked} 个会话；清理 BFF 关联数据 ${Object.values(purged).reduce((a, b) => a + b, 0)} 行`,
      requestId: requestId(request),
    });
    ok(response, { removed: account, alreadyAbsent, purged });
  },
);

adminRouter.get("/invites", requirePermission("mail.invite.read"), (_request, response) => {
  ok(response, { invites: listInvites() });
});

adminRouter.post("/invites", requirePermission("mail.invite.write"), async (request, response) => {
  const body = await readJson<{
    boundAddress?: string;
    boundDomain?: string;
    note?: string;
    ttlHours?: number | null;
    maxUses?: number | null;
  }>(request);
  const problem = inviteLimitsProblem(body);
  if (problem) { fail(response, 400, problem); return; }
  const boundAddress = normalizeMailboxAccount(String(body.boundAddress ?? ""), config.mail.domain);
  const invite = createInvite({
    boundAddress: String(body.boundAddress ?? "").trim() ? boundAddress : "",
    boundDomain: String(body.boundDomain ?? "").trim().toLowerCase(),
    note: String(body.note ?? ""),
    createdBy: request.admin?.admin.username ?? "",
    ttlHours: body.ttlHours,
    maxUses: body.maxUses,
  });
  recordAudit({
    actorType: "admin",
    actor: request.admin?.admin.username ?? "",
    action: "invite.create",
    targetType: "invite",
    targetId: String(invite.id),
    summary: `${boundAddress ? `绑定 ${boundAddress}` : '未绑定地址'}；次数=${invite.maxUses ?? '无限制'}；有效期=${body.ttlHours === null ? '无限制' : `${body.ttlHours ?? 72}小时`}`,
    requestId: requestId(request),
  });
  ok(response, invite);
});

adminRouter.post(
  "/invites/:id/revoke",
  requirePermission("mail.invite.write"),
  (request, response) => {
    if (!revokeInvite(Number(request.params.id))) {
      fail(response, 404, "邀请码不存在或已不可撤销");
      return;
    }
    recordAudit({
      actorType: "admin",
      actor: request.admin?.admin.username ?? "",
      action: "invite.revoke",
      targetType: "invite",
      targetId: String(request.params.id),
      requestId: requestId(request),
    });
    ok(response, { revoked: request.params.id });
  },
);

adminRouter.post(
  "/invites/check",
  requirePermission("mail.invite.read"),
  async (request, response) => {
    const body = await readJson<{ code?: string; account?: string }>(request);
    const result = checkInvite(
      String(body.code ?? ""),
      normalizeMailboxAccount(String(body.account ?? ""), config.mail.domain),
    );
    if (!result.ok) { ok(response, result); return; }
    const { code_hash: _hash, ...invite } = result.invite;
    ok(response, { ok: true, invite });
  },
);

adminRouter.get("/queue", requirePermission("mail.queue.read"), (_request, response) => {
  ok(response, { entries: queueEntries(), statsAvailable: statsAvailable() });
});

adminRouter.get("/logs/mail", requirePermission("mail.queue.read"), async (request, response) => {
  const lines = parseLogLimit(request.query.lines);
  if (lines === null) { fail(response, 400, "日志条数须为 10–2000 的整数"); return; }
  if (config.maddy.logSnapshotPath) {
    try { ok(response, await readMailLogSnapshot(config.maddy.logSnapshotPath, config.maddy.container, lines)); }
    catch { fail(response, 502, "日志快照读取失败，请检查服务器采集任务与快照文件"); }
    return;
  }
  if (config.maddy.runner !== "docker-exec") {
    ok(response, {
      available: false,
      hint: "尚未配置邮局日志快照，请由服务器部署日志采集任务。",
      lines: [] as string[],
    });
    return;
  }
  try { ok(response, await readDockerMailLogs(config.maddy.container, lines)); }
  catch { fail(response, 502, "邮局容器日志读取失败"); }
});

adminRouter.get(
  "/domain-check",
  requirePermission("mail.domain.check"),
  async (_request, response) => {
    ok(response, { checks: await domainCheck(), statsAvailable: statsAvailable() });
  },
);

adminRouter.get("/audit-logs", requirePermission("system.audit.read"), (request, response) => {
  const limit = Math.min(Number(request.query.limit ?? 100), 500);
  const offset = Math.max(Number(request.query.offset ?? 0), 0);
  ok(response, { logs: listAuditLogs(limit, offset) });
});

adminRouter.get("/login-logs", requirePermission("system.audit.read"), (request, response) => {
  const limit = Math.min(Number(request.query.limit ?? 100), 500);
  const offset = Math.max(Number(request.query.offset ?? 0), 0);
  ok(response, { logs: listLoginLogs(limit, offset) });
});

adminRouter.post(
  "/login-logs/block",
  requirePermission("system.security.write"),
  async (request, response) => {
    const body = await readJson<{ identityHash?: string; reason?: string }>(request);
    const identityHash = String(body.identityHash ?? "");
    if (!/^[a-f0-9]{32}$/.test(identityHash)) {
      fail(response, 400, "无效的来源指纹");
      return;
    }
    blockIdentity(identityHash, String(body.reason ?? "管理员手动封禁"), request.admin?.admin.username ?? "");
    recordAudit({
      actorType: "admin",
      actor: request.admin?.admin.username ?? "",
      action: "security.block-identity",
      targetType: "identity",
      targetId: identityHash,
      requestId: requestId(request),
    });
    ok(response, { blocked: identityHash });
  },
);

adminRouter.get("/blocked-identities", requirePermission("system.audit.read"), (_request, response) => {
  ok(response, { identities: listBlockedIdentities() });
});

adminRouter.post(
  "/blocked-identities/unblock",
  requirePermission("system.security.write"),
  async (request, response) => {
    const body = await readJson<{ identityHash?: string }>(request);
    const identityHash = String(body.identityHash ?? "");
    if (!/^[a-f0-9]{32}$/.test(identityHash)) {
      fail(response, 400, "无效的来源指纹");
      return;
    }
    if (!unblockIdentity(identityHash)) {
      fail(response, 404, "封禁记录不存在或已解除");
      return;
    }
    recordAudit({
      actorType: "admin",
      actor: request.admin?.admin.username ?? "",
      action: "security.unblock-identity",
      targetType: "identity",
      targetId: identityHash,
      requestId: requestId(request),
    });
    ok(response, { unblocked: identityHash });
  },
);

adminRouter.get("/security", requirePermission("system.audit.read"), (_request, response) => {
  ok(response, {
    loginMaxFailures: failureLimit("mail-login"),
    loginLockMinutes: limitWindowMs("mail-login") / 60_000,
    adminLoginMaxFailures: failureLimit("admin-login"),
    adminLoginLockMinutes: limitWindowMs("admin-login") / 60_000,
    registerMaxPerHour: registrationLimits().perHour,
    registerMaxPerDay: registrationLimits().perDay,
    globalFailureAlert: getIntSetting(
      "global_failure_alert",
      config.security.globalFailureAlert,
    ),
    registrationMode: registrationMode(),
    bakaidAvailable: Boolean(activeBakaId()),
    recentRegisterAttempts: globalAttemptCount("register", 60 * 60 * 1000),
    recentDailyRegisterAttempts: globalAttemptCount("register", 24 * 60 * 60 * 1000),
  });
});

adminRouter.patch(
  "/security",
  requirePermission("system.security.write"),
  async (request, response) => {
    const body = await readJson<Record<string, unknown>>(request);
    const numeric: [string, string, number, number][] = [
      ["loginMaxFailures", "login_max_failures", 3, 20],
      ["loginLockMinutes", "login_lock_minutes", 1, 180],
      ["adminLoginMaxFailures", "admin_login_max_failures", 3, 20],
      ["adminLoginLockMinutes", "admin_login_lock_minutes", 1, 180],
      ["registerMaxPerHour", "register_max_per_hour", 1, 100],
      ["registerMaxPerDay", "register_max_per_day", 1, 1000],
      ["globalFailureAlert", "global_failure_alert", 5, 10_000],
    ];
    const allowed = new Set([...numeric.map(([name]) => name), "registrationMode"]);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !allowed.has(key))) {
      fail(response, 400, "安全策略包含不支持的字段");
      return;
    }
    for (const [name, , min, max] of numeric) {
      if (!(name in body)) continue;
      const value = body[name];
      if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
        fail(response, 400, `${name} 必须是 ${min}–${max} 范围内的整数`);
        return;
      }
    }
    if ("registrationMode" in body && !(REGISTRATION_MODES as readonly unknown[]).includes(body.registrationMode)) {
      fail(response, 400, "注册模式必须为 invite、bakaid 或 closed");
      return;
    }
    if (body.registrationMode === "bakaid" && registrationMode() !== "bakaid" && !activeBakaId()) {
      fail(response, 409, "Baka ID 登录还没有开启：先在「Baka ID 登录」里检查连接并启用，再选仅 Baka ID");
      return;
    }
    db.exec("begin immediate");
    try {
      for (const [name, key] of numeric) if (name in body) setSetting(key, String(body[name]));
      if ("registrationMode" in body) setSetting("registration_mode", String(body.registrationMode));
      db.exec("commit");
    } catch (error) { db.exec("rollback"); throw error; }
    recordAudit({
      actorType: "admin",
      actor: request.admin?.admin.username ?? "",
      action: "security.update",
      summary: JSON.stringify(body).slice(0, 200),
      requestId: requestId(request),
    });
    ok(response, { saved: true });
  },
);

adminRouter.get("/sessions", requirePermission("system.audit.read"), (_request, response) => {
  ok(response, { sessions: listAdminSessions() });
});

adminRouter.post(
  "/sessions/:id/revoke",
  requirePermission("system.security.write"),
  (request, response) => {
    if (!revokeAdminSession(String(request.params.id))) {
      fail(response, 404, "会话不存在或已下线");
      return;
    }
    recordAudit({
      actorType: "admin",
      actor: request.admin?.admin.username ?? "",
      action: "admin.session.revoke",
      targetType: "admin-session",
      targetId: String(request.params.id),
      requestId: requestId(request),
    });
    ok(response, { revoked: request.params.id });
  },
);

adminRouter.get("/admins", requirePermission("system.admin.write"), (request, response) => {
  ok(response, {
    admins: listAdmins(),
    currentRole: request.admin?.role ?? "auditor",
  });
});

adminRouter.post("/admins", requirePermission("system.admin.write"), async (request, response) => {
  const body = await readJson<{
    username?: string;
    password?: string;
    role?: string;
    displayName?: string;
  }>(request);
  if (body.role && !["superadmin", "admin", "auditor"].includes(body.role)) {
    fail(response, 400, "未知管理员角色");
    return;
  }
  const created = createAdmin(
    String(body.username ?? ""),
    String(body.password ?? ""),
    normalizeRole(String(body.role ?? "auditor")),
    String(body.displayName ?? ""),
  );
  if (!created.ok) {
    fail(response, 400, created.error);
    return;
  }
  recordAudit({
    actorType: "admin",
    actor: request.admin?.admin.username ?? "",
    action: "admin.create",
    targetType: "admin",
    targetId: String(body.username ?? ""),
    summary: `角色 ${body.role ?? "auditor"}`,
    requestId: requestId(request),
  });
  ok(response, { id: created.id });
});

adminRouter.patch(
  "/admins/:id",
  requirePermission("system.admin.write"),
  async (request, response) => {
    const id = Number(request.params.id);
    const body = await readJson<{ role?: string; active?: boolean; password?: string; resetTotp?: boolean }>(request);
    const target = findAdminById(id);
    if (!target) {
      fail(response, 404, "管理员不存在");
      return;
    }
    if (body.role && !["superadmin", "admin", "auditor"].includes(body.role)) {
      fail(response, 400, "未知管理员角色");
      return;
    }
    if (body.password) {
      const problem = passwordProblem(String(body.password));
      if (problem) {
        fail(response, 400, problem);
        return;
      }
    }
    const removesLastSuperadmin =
      target.role === "superadmin" &&
      target.is_active === 1 &&
      countAdmins("superadmin") <= 1 &&
      (body.active === false || (body.role !== undefined && body.role !== "superadmin"));
    if (removesLastSuperadmin) {
      fail(response, 409, "不能停用或降权最后一个超级管理员");
      return;
    }
    if (body.resetTotp === true) {
      if (id === request.admin?.admin.id) { fail(response, 400, "请在“我的二步验证”里停用自己的二步验证"); return; }
      disableTotp(id);
      revokeAdminSessionsFor(id);
    }
    if (body.role) setAdminRole(id, normalizeRole(body.role));
    if (typeof body.active === "boolean") {
      setAdminActive(id, body.active);
      if (!body.active) revokeAdminSessionsFor(id);
    }
    if (body.password) {
      setAdminPassword(id, String(body.password));
      revokeAdminSessionsFor(id);
    }
    recordAudit({
      actorType: "admin",
      actor: request.admin?.admin.username ?? "",
      action: "admin.update",
      targetType: "admin",
      targetId: String(id),
      summary: JSON.stringify({ role: body.role, active: body.active, password: Boolean(body.password), resetTotp: body.resetTotp === true }),
      requestId: requestId(request),
    });
    ok(response, { updated: id });
  },
);

adminRouter.get(
  "/site-settings",
  requirePermission("system.admin.write"),
  (_request, response) => {
    ok(response, {
      settings: {
        siteName: getSetting("site_name", "BakaMail"),
        announcement: getSetting("announcement", ""),
        registrationMode: registrationMode(),
        welcomeMail: getSetting("welcome_mail", "off"),
      },
      domain: config.mail.domain,
      mailHost: config.mail.host,
    });
  },
);

adminRouter.patch(
  "/site-settings",
  requirePermission("system.admin.write"),
  async (request, response) => {
    const body = await readJson<Record<string, string>>(request);
    const allowed: Record<string, string> = {
      siteName: "site_name",
      announcement: "announcement",
      welcomeMail: "welcome_mail",
    };
    for (const [key, column] of Object.entries(allowed)) {
      if (typeof body[key] === "string") setSetting(column, String(body[key]).slice(0, 500));
    }
    recordAudit({
      actorType: "admin",
      actor: request.admin?.admin.username ?? "",
      action: "settings.update",
      summary: JSON.stringify(body).slice(0, 200),
      requestId: requestId(request),
    });
    ok(response, { saved: true });
  },
);

adminRouter.get("/backup", requirePermission("system.admin.write"), (request, response) => {
  const dump = {
    generatedAt: nowIso(),
    admins: db
      .prepare("select id, username, display_name, role, is_active, created_at, last_login_at from admin_users")
      .all(),
    invites: listInvites(1000),
    auditLogs: listAuditLogs(1000, 0),
    loginLogs: listLoginLogs(1000, 0),
    settings: db.prepare("select key, value, updated_at from app_settings").all(),
    contacts: db.prepare("select * from contact_entries").all(),
  };
  recordAudit({
    actorType: "admin",
    actor: request.admin?.admin.username ?? "",
    action: "system.backup",
    requestId: requestId(request),
  });
  response.setHeader("content-type", "application/json");
  response.setHeader("cache-control", "no-store");
  response.setHeader("x-backup-generated-at", dump.generatedAt);
  response.setHeader(
    "content-disposition",
    `attachment; filename="bakamail-backup-${dump.generatedAt.slice(0, 10)}.json"`,
  );
  response.end(JSON.stringify(dump, null, 2));
});

adminRouter.get("/permissions", requireAdmin, (request, response) => {
  const role = request.admin?.role ?? "auditor";
  ok(response, { role, permissions: permissionList(role), has: (code: string) => hasPermission(role, code) });
});

adminRouter.get("/runner-status", requirePermission("mail.account.read"), (_request, response) => {
  ok(response, {
    runner: config.maddy.runner,
    ready: maddyRunnerReady(),
    serviceVersion: appVersion,
    nodeVersion: process.version,
  });
});
