import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";

// Baka ID 登录：用一个进程内的假 Baka ID（真实的 RS256 签名）走完整的授权码 + PKCE 流程。
const here = dirname(fileURLToPath(import.meta.url));
const stateDir = mkdtempSync(join(tmpdir(), "bakamail-bakaid-state-"));
const dataDir = mkdtempSync(join(tmpdir(), "bakamail-bakaid-data-"));
Object.assign(process.env, {
  DATA_DIR: dataDir, NODE_ENV: "test", SECRET_KEY: "test-secret-key-for-bakaid-tests",
  BOOTSTRAP_ADMIN: "admin", BOOTSTRAP_ADMIN_PASSWORD: "baka-mail-test-2026", HUMAN_CHECK_TEST_MODE: "1",
  COOKIE_SECURE: "0", MADDY_RUNNER: "local", MADDY_BIN: join(here, "fixtures", "fake-maddy.sh"), MADDY_DATA_DIR: stateDir,
  FAKE_MADDY_STATE: stateDir, MAIL_DOMAIN: "example.test", MAIL_HOST: "127.0.0.1", MAIL_IMAP_PORT: "1", PUBLIC_ORIGIN: "https://mail.example.test",
});

const { createApp } = await import("../src/app.ts");
const { MailboxSession } = await import("../src/mail/session.ts");
const { db } = await import("../src/db.ts");
const { setFetcher } = await import("../src/bakaid/oidc.ts");
const { entrySettings } = await import("../src/admin/installation.ts");
const { base32Decode, totpAt, TOTP_PERIOD } = await import("../src/admin/totp.ts");
const { default: request } = await import("./support/loopback-request.ts");

// ---------- 邮局：密码表代替 IMAP ----------
const mailPasswords = new Map<string, string>([["luna@example.test", "Correct-Horse-91-Battery"], ["mars@example.test", "Second-Mailbox-55-Lamp"]]);
MailboxSession.prototype.ping = async function (this: InstanceType<typeof MailboxSession>) {
  if (mailPasswords.get(this.mailbox) !== this.revealPassword()) throw Object.assign(new Error("Invalid credentials (Failure)"), { authenticationFailed: true, responseStatus: "NO" });
};
MailboxSession.prototype.startIdle = function () { };

// ---------- 假 Baka ID ----------
const ISSUER = "https://id.example.test";
const CLIENT_ID = "app_bakamail01";
const SECRET = `bid_cs_${"S".repeat(49)}`;
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWK = { ...publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" };
type User = { sub: string; username: string; name: string };
const LUNA: User = { sub: "k3f0x7m2p9q4r8s1t6v5w0yz", username: "luna", name: "Luna" };
const MARS: User = { sub: "m4r5m4r5m4r5m4r5m4r5m4r5", username: "mars", name: "Mars" };
const provider = {
  codes: new Map<string, { user: User; nonce: string; challenge: string; redirect: string; authTime: number }>(),
  revoked: [] as string[],
  tamper: "" as "" | "signature" | "nonce" | "aud" | "iss",
};
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function signJwt(claims: Record<string, unknown>): string {
  const head = b64({ alg: "RS256", kid: "k1", typ: "JWT" }), body = b64(claims);
  const signature = createSign("RSA-SHA256").update(`${head}.${body}`).sign(privateKey).toString("base64url");
  return `${head}.${body}.${provider.tamper === "signature" ? signature.slice(0, -4) + "AAAA" : signature}`;
}
/** 模拟用户在 Baka ID 上点了「允许」：返回授权码 */
function consent(authorize: string, user: User, authAgo = 5): { code: string; state: string } {
  const url = new URL(authorize);
  assert.equal(url.origin + url.pathname, `${ISSUER}/oauth/authorize`);
  assert.equal(url.searchParams.get("client_id"), CLIENT_ID);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("redirect_uri"), "https://mail.example.test/api/bakaid/callback");
  const code = `bid_ac_${randomBytes(12).toString("hex")}`;
  provider.codes.set(code, { user, nonce: url.searchParams.get("nonce")!, challenge: url.searchParams.get("code_challenge")!,
    redirect: url.searchParams.get("redirect_uri")!, authTime: Math.floor(Date.now() / 1000) - authAgo });
  return { code, state: url.searchParams.get("state")! };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
setFetcher(async (input, init) => {
  const url = new URL(String(input));
  if (url.origin !== ISSUER) throw new Error("unexpected host");
  const auth = String((init?.headers as Record<string, string> | undefined)?.authorization ?? "");
  const clientOk = auth === `Basic ${Buffer.from(`${CLIENT_ID}:${SECRET}`).toString("base64")}`;
  switch (url.pathname) {
    case "/.well-known/openid-configuration":
      return json(200, { issuer: ISSUER, authorization_endpoint: `${ISSUER}/oauth/authorize`, token_endpoint: `${ISSUER}/oauth/token`,
        userinfo_endpoint: `${ISSUER}/oauth/userinfo`, jwks_uri: `${ISSUER}/oauth/jwks`, revocation_endpoint: `${ISSUER}/oauth/revoke`,
        code_challenge_methods_supported: ["S256"] });
    case "/oauth/jwks": return json(200, { keys: [JWK] });
    case "/oauth/token": {
      if (!clientOk) return json(401, { error: "invalid_client" });
      const form = new URLSearchParams(String(init?.body ?? ""));
      const entry = provider.codes.get(form.get("code") ?? "");
      if (!entry) return json(400, { error: "invalid_grant" });
      provider.codes.delete(form.get("code")!);
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (challenge !== entry.challenge || form.get("redirect_uri") !== entry.redirect) return json(400, { error: "invalid_grant" });
      const now = Math.floor(Date.now() / 1000);
      return json(200, { access_token: `bid_at_${randomBytes(8).toString("hex")}`, token_type: "Bearer", expires_in: 3600, scope: "openid username name",
        id_token: signJwt({ iss: provider.tamper === "iss" ? "https://evil.example" : ISSUER, aud: provider.tamper === "aud" ? "app_other" : CLIENT_ID,
          sub: entry.user.sub, iat: now, exp: now + 600, auth_time: entry.authTime, nonce: provider.tamper === "nonce" ? "other" : entry.nonce }) });
    }
    case "/oauth/userinfo": {
      const user = lastUser.sub === lastSub ? lastUser : lastSub === MARS.sub ? MARS : LUNA;
      return json(200, { sub: user.sub, preferred_username: user.username, name: user.name });
    }
    case "/oauth/revoke": {
      if (!clientOk) return json(401, { error: "invalid_client" });
      provider.revoked.push(new URLSearchParams(String(init?.body ?? "")).get("token") ?? "");
      return json(200, {});
    }
  }
  return json(404, { error: "not_found" });
});
let lastSub = LUNA.sub;
let lastUser: User = LUNA;

const app = createApp({ bootstrapAdmin: true, log: () => undefined });
test.afterEach(() => { db.exec("delete from security_budgets"); provider.tamper = ""; });

const admin = request.agent(app);
let adminCsrf = "";
async function adminLogin(agent = admin, extra: Record<string, string> = {}) {
  const challenge = await request(app).get("/api/admin/human-check");
  const response = await agent.post("/api/admin/auth/login").set("origin", "https://mail.example.test")
    .send({ username: "admin", password: "baka-mail-test-2026", humanNonce: challenge.body.data.nonce, humanAnswer: "ABCD", ...extra });
  return response;
}
const adminCall = (method: "get" | "put" | "post" | "delete", path: string) => admin[method](path).set("x-csrf-token", adminCsrf);

/** 浏览器：从开始地址跳到 Baka ID，同意后带着授权码回来；返回回调的去向 */
async function roundTrip(agent: ReturnType<typeof request.agent>, startUrl: string | Promise<string>, user: User,
  options: { tamperQuery?: Record<string, string>; authAgo?: number } = {}) {
  lastSub = user.sub;
  lastUser = user;
  const authorize = await startUrl;
  const { code, state } = consent(authorize, user, options.authAgo);
  const query = new URLSearchParams({ code, state, iss: ISSUER, ...options.tamperQuery });
  const callback = await agent.get(`/api/bakaid/callback?${query}`);
  assert.equal(callback.status, 302);
  return { location: String(callback.headers.location), cookies: ([] as string[]).concat(callback.headers["set-cookie"] ?? []) };
}
async function startLogin(agent: ReturnType<typeof request.agent>, query = ""): Promise<string> {
  const response = await agent.get(`/api/bakaid/start${query}`);
  assert.equal(response.status, 302);
  return String(response.headers.location);
}

test("设置：检查连接通过前不能启用；密钥不对时检查失败；通过后才对外开放", async () => {
  const login = await adminLogin();
  assert.equal(login.status, 200);
  adminCsrf = login.body.data.csrfToken;
  assert.deepEqual((await request(app).get("/api/bakaid/config")).body.data, { login: false, adminLogin: false });
  const view = await adminCall("get", "/api/admin/bakaid");
  assert.equal(view.body.data.callbackUrl, "https://mail.example.test/api/bakaid/callback");
  assert.equal(view.body.data.startUrl, "https://mail.example.test/api/bakaid/start");
  assert.equal((await adminCall("put", "/api/admin/bakaid").send({ issuer: "http://id.example.test" })).status, 400);
  assert.equal((await adminCall("put", "/api/admin/bakaid").send({ issuer: `${ISSUER}/path` })).status, 400);
  assert.equal((await adminCall("put", "/api/admin/bakaid").send({ unknown: 1 })).status, 400);
  const saved = await adminCall("put", "/api/admin/bakaid").send({ issuer: ISSUER, clientId: CLIENT_ID, secret: "bid_cs_wrong-secret-value" });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.hasSecret, true);
  assert.doesNotMatch(JSON.stringify(saved.body), /bid_cs_/);
  assert.equal((await adminCall("put", "/api/admin/bakaid").send({ enabled: true })).status, 409);
  const bad = await adminCall("post", "/api/admin/bakaid/check");
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /应用 ID 或密钥/);
  await adminCall("put", "/api/admin/bakaid").send({ secret: SECRET });
  const good = await adminCall("post", "/api/admin/bakaid/check");
  assert.equal(good.status, 200);
  assert.equal(good.body.data.verified, true);
  const enabled = await adminCall("put", "/api/admin/bakaid").send({ enabled: true });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.data.active, true);
  assert.deepEqual((await request(app).get("/api/bakaid/config")).body.data, { login: true, adminLogin: false });
  // 改了密钥，之前的检查不再算数，功能随之停用
  await adminCall("put", "/api/admin/bakaid").send({ secret: `${SECRET}x` });
  assert.equal((await request(app).get("/api/bakaid/config")).body.data.login, false);
  await adminCall("put", "/api/admin/bakaid").send({ secret: SECRET });
  assert.equal((await adminCall("post", "/api/admin/bakaid/check")).status, 200);
  assert.equal((await adminCall("put", "/api/admin/bakaid").send({ enabled: true })).body.data.active, true);
});

test("还没关联的 Baka ID：记住身份，用邮箱密码登录后自动关联；之后可以直接用 Baka ID 登录", async () => {
  const browser = request.agent(app);
  const start = await startLogin(browser, "?redirect=/mail/settings");
  const authorize = new URL(start);
  assert.equal(authorize.searchParams.get("scope"), "openid username name");
  assert.ok(authorize.searchParams.get("nonce"));
  const first = await roundTrip(browser, start, LUNA);
  assert.equal(first.location, "/login?bakaid=unlinked");
  assert.ok(first.cookies.some((cookie) => cookie.startsWith("bm_bakaid_pending=") && /HttpOnly/.test(cookie)));
  const pending = await browser.get("/api/bakaid/pending");
  assert.equal(pending.body.data.pending.username, "luna");
  assert.ok(provider.revoked.length > 0, "用完的访问令牌被撤销");

  const login = await browser.post("/api/auth/login").set("origin", "https://mail.example.test")
    .send({ account: "luna", password: "Correct-Horse-91-Battery" });
  assert.equal(login.status, 200);
  assert.deepEqual(login.body.data.bakaidLinked, { username: "luna", name: "Luna" });
  assert.equal((await browser.get("/api/bakaid/pending")).body.data.pending, null);
  const row = db.prepare("select password_sealed from bakaid_links where mailbox = 'luna@example.test'").get() as { password_sealed: string };
  assert.ok(row.password_sealed.startsWith("v1."));
  assert.doesNotMatch(row.password_sealed, /Correct-Horse/);

  const other = request.agent(app);
  const second = await roundTrip(other, startLogin(other, "?redirect=/mail/settings"), LUNA);
  assert.equal(second.location, "/mail/settings");
  assert.ok(second.cookies.some((cookie) => cookie.startsWith("bm_session=")));
  const me = await other.get("/api/auth/me");
  assert.equal(me.body.data.mailbox, "luna@example.test");
  const link = await other.get("/api/bakaid/link");
  assert.equal(link.body.data.link.username, "luna");
  assert.ok(link.body.data.link.lastLoginAt);
});

test("回调的检查：state、浏览器绑定、iss、nonce、签名、aud 任何一项不对都不会登录", async () => {
  // 别的浏览器拿到的回调地址
  const victim = request.agent(app), attacker = request.agent(app);
  const authorize = await startLogin(victim);
  const { code, state } = consent(authorize, LUNA);
  const stolen = await attacker.get(`/api/bakaid/callback?${new URLSearchParams({ code, state, iss: ISSUER })}`);
  assert.equal(stolen.headers.location, "/login?bakaid=expired");
  // 同一个 state 只能用一次
  const once = await victim.get(`/api/bakaid/callback?${new URLSearchParams({ code, state, iss: ISSUER })}`);
  assert.equal(once.headers.location, "/mail");
  const again = await victim.get(`/api/bakaid/callback?${new URLSearchParams({ code, state, iss: ISSUER })}`);
  assert.equal(again.headers.location, "/login?bakaid=expired");
  for (const [tamper, query] of [["", { iss: "https://evil.example" }], ["nonce", {}], ["signature", {}], ["aud", {}], ["iss", {}]] as const) {
    const browser = request.agent(app);
    provider.tamper = tamper;
    const result = await roundTrip(browser, startLogin(browser), LUNA, { tamperQuery: query });
    assert.equal(result.location, "/login?bakaid=failed", `${tamper || "iss 参数"} 被改动时应失败`);
    assert.ok(!result.cookies.some((cookie) => cookie.startsWith("bm_session=")));
  }
  provider.tamper = "";
  const cancelled = request.agent(app);
  const cancelState = new URL(await startLogin(cancelled)).searchParams.get("state")!;
  const denied = await cancelled.get(`/api/bakaid/callback?${new URLSearchParams({ error: "access_denied", state: cancelState, iss: ISSUER })}`);
  assert.equal(denied.headers.location, "/login?bakaid=cancelled");
  // 由 Baka ID 发起登录时带的 iss 必须是设置的地址
  assert.equal((await request(app).get("/api/bakaid/start?iss=https%3A%2F%2Fevil.example")).headers.location, "/login?bakaid=failed");
  assert.match(String((await request(app).get(`/api/bakaid/start?iss=${encodeURIComponent(ISSUER)}`)).headers.location), /^https:\/\/id\.example\.test\/oauth\/authorize\?/);
  // 回到站外地址的请求被改成邮箱首页
  const open = request.agent(app);
  assert.equal((await roundTrip(open, startLogin(open, "?redirect=https://evil.example/x"), LUNA)).location, "/mail");
});

test("管理员重置了邮箱密码：Baka ID 登录先提示用新密码登录一次，之后恢复", async () => {
  assert.equal((await adminCall("post", "/api/admin/accounts/password")
    .send({ account: "luna@example.test", password: "Brand-New-Mailbox-77-Kite", confirm: true })).status, 404);
  // 假邮局里没有凭据，直接把账号写进去再重置
  const { appendFileSync } = await import("node:fs");
  appendFileSync(join(stateDir, "credentials"), "luna@example.test|x\n");
  appendFileSync(join(stateDir, "accounts"), "luna@example.test\n");
  const reset = await adminCall("post", "/api/admin/accounts/password").send({ account: "luna@example.test", password: "Brand-New-Mailbox-77-Kite", confirm: true });
  assert.equal(reset.status, 200);
  mailPasswords.set("luna@example.test", "Brand-New-Mailbox-77-Kite");
  const accounts = await adminCall("get", "/api/admin/accounts");
  assert.equal(accounts.body.data.accounts.find((row: { mailbox: string }) => row.mailbox === "luna@example.test").bakaid.passwordState, "stale");
  const browser = request.agent(app);
  assert.equal((await roundTrip(browser, startLogin(browser), LUNA)).location, "/login?bakaid=stale");
  const login = await browser.post("/api/auth/login").set("origin", "https://mail.example.test").send({ account: "luna", password: "Brand-New-Mailbox-77-Kite" });
  assert.equal(login.status, 200);
  const later = request.agent(app);
  assert.equal((await roundTrip(later, startLogin(later), LUNA)).location, "/mail");
  // 密码在别处被改：保存的密码登录不了时同样回到「用新密码登录一次」
  mailPasswords.set("luna@example.test", "Changed-Elsewhere-31-Moss");
  const third = request.agent(app);
  assert.equal((await roundTrip(third, startLogin(third), LUNA)).location, "/login?bakaid=stale");
  mailPasswords.set("luna@example.test", "Brand-New-Mailbox-77-Kite");
  await request.agent(app).post("/api/auth/login").set("origin", "https://mail.example.test").send({ account: "luna", password: "Brand-New-Mailbox-77-Kite" });
});

test("在设置里关联：要输入邮箱密码；同一个 Baka ID 不能关联两个邮箱；可以解除", async () => {
  const mars = request.agent(app);
  const login = await mars.post("/api/auth/login").set("origin", "https://mail.example.test").send({ account: "mars", password: "Second-Mailbox-55-Lamp" });
  assert.equal(login.status, 200);
  const csrf = login.body.data.csrfToken;
  const post = (body: object) => mars.post("/api/bakaid/link").set("origin", "https://mail.example.test").set("x-csrf-token", csrf).send(body);
  assert.equal((await post({ password: "wrong" })).status, 401);
  assert.equal((await mars.post("/api/bakaid/link").set("x-csrf-token", csrf).set("sec-fetch-site", "cross-site").send({ password: "Second-Mailbox-55-Lamp" })).status, 403);
  // luna 的 Baka ID 已经关联了 luna@，不能再关联 mars@
  const taken = await roundTrip(mars, post({ password: "Second-Mailbox-55-Lamp" }).then((r) => r.body.data.url), LUNA);
  assert.equal(taken.location, "/mail/settings?bakaid=taken");
  const linked = await roundTrip(mars, post({ password: "Second-Mailbox-55-Lamp" }).then((r) => r.body.data.url), MARS);
  assert.equal(linked.location, "/mail/settings?bakaid=linked");
  assert.equal((await mars.get("/api/bakaid/link")).body.data.link.username, "mars");
  const other = request.agent(app);
  assert.equal((await roundTrip(other, startLogin(other), MARS)).location, "/mail");
  assert.equal((await other.get("/api/auth/me")).body.data.mailbox, "mars@example.test");
  const removed = await mars.delete("/api/bakaid/link").set("origin", "https://mail.example.test").set("x-csrf-token", csrf);
  assert.equal(removed.body.data.unlinked, true);
  assert.equal(db.prepare("select count(*) as n from bakaid_links where mailbox = 'mars@example.test'").get()!.n, 0);
  const after = request.agent(app);
  assert.equal((await roundTrip(after, startLogin(after), MARS)).location, "/login?bakaid=unlinked");
});

test("后台：入口不对时与不存在的接口一样；关联后可用 Baka ID 登录，开启二步验证时仍要动态码", async () => {
  const base = entrySettings().adminBase;
  const anonymous = request.agent(app);
  const start = (entry: string) => anonymous.post("/api/admin/auth/bakaid/start").set("origin", "https://mail.example.test").send({ entry });
  assert.equal((await start("/not-the-entry")).status, 404);
  assert.equal((await start(base)).status, 409, "没开后台登录时不能用");
  await adminCall("put", "/api/admin/bakaid").send({ adminLogin: true });
  assert.deepEqual((await request(app).get("/api/bakaid/config")).body.data, { login: true, adminLogin: true });
  const notLinked = await roundTrip(anonymous, start(base).then((r) => r.body.data.url), LUNA);
  assert.equal(notLinked.location, `${base}?bakaid=unlinked`);
  const maxAge = new URL((await start(base)).body.data.url).searchParams.get("max_age");
  assert.equal(maxAge, "900");

  // 管理员在后台关联自己的 Baka ID：要后台密码
  assert.equal((await adminCall("post", "/api/admin/auth/bakaid/link").send({ password: "wrong" })).status, 401);
  const link = await adminCall("post", "/api/admin/auth/bakaid/link").send({ password: "baka-mail-test-2026" });
  const linked = await roundTrip(admin, link.body.data.url, LUNA);
  assert.equal(linked.location, `${base}/security?bakaid=linked`);
  assert.equal((await adminCall("get", "/api/admin/auth/bakaid")).body.data.link.username, "luna");

  // 没开二步验证：直接进入后台
  const fresh = request.agent(app);
  const direct = await roundTrip(fresh, fresh.post("/api/admin/auth/bakaid/start").set("origin", "https://mail.example.test").send({ entry: base }).then((r) => r.body.data.url), LUNA);
  assert.equal(direct.location, `${base}/overview`);
  assert.equal((await fresh.get("/api/admin/auth/me")).body.data.username, "admin");
  // Baka ID 上次登录太久之前：要求重新登录
  const stale = request.agent(app);
  const old = await roundTrip(stale, stale.post("/api/admin/auth/bakaid/start").set("origin", "https://mail.example.test").send({ entry: base }).then((r) => r.body.data.url), LUNA, { authAgo: 3600 });
  assert.equal(old.location, `${base}?bakaid=reauth`);

  // 开启二步验证后：Baka ID 之后还要动态码
  const setup = await adminCall("post", "/api/admin/auth/totp/setup");
  const secret = base32Decode(setup.body.data.secret);
  const step = Math.floor(Date.now() / 1000 / TOTP_PERIOD);
  assert.equal((await adminCall("post", "/api/admin/auth/totp/enable").send({ code: totpAt(secret, step) })).status, 200);
  const twoStep = request.agent(app);
  const pendingTotp = await roundTrip(twoStep, twoStep.post("/api/admin/auth/bakaid/start").set("origin", "https://mail.example.test").send({ entry: base }).then((r) => r.body.data.url), LUNA);
  const match = /^(.*)\?bakaid=totp#bakaid-ticket=([A-Za-z0-9_-]+)$/.exec(pendingTotp.location);
  assert.ok(match, pendingTotp.location);
  assert.equal(match[1], base);
  assert.ok(!pendingTotp.cookies.some((cookie) => cookie.startsWith("bm_admin=")));
  assert.equal((await twoStep.get("/api/admin/auth/me")).status, 401);
  const verified = await twoStep.post("/api/admin/auth/login/totp").set("origin", "https://mail.example.test").send({ ticket: match[2], code: totpAt(secret, step + 1) });
  assert.equal(verified.status, 200);
  assert.equal((await twoStep.get("/api/admin/auth/me")).body.data.username, "admin");

  assert.equal((await adminCall("delete", "/api/admin/auth/bakaid")).body.data.unlinked, true);
  const gone = request.agent(app);
  assert.equal((await roundTrip(gone, gone.post("/api/admin/auth/bakaid/start").set("origin", "https://mail.example.test").send({ entry: base }).then((r) => r.body.data.url), LUNA)).location, `${base}?bakaid=unlinked`);
});

test("后台解除某个邮箱的关联；删除邮箱时关联一并清理", async () => {
  assert.equal((await adminCall("post", "/api/admin/accounts/bakaid/unlink").send({ account: "luna@example.test" })).status, 400);
  assert.equal((await adminCall("post", "/api/admin/accounts/bakaid/unlink").send({ account: "luna@example.test", confirm: true })).status, 200);
  assert.equal((await adminCall("post", "/api/admin/accounts/bakaid/unlink").send({ account: "luna@example.test", confirm: true })).status, 404);
  const browser = request.agent(app);
  assert.equal((await roundTrip(browser, startLogin(browser), LUNA)).location, "/login?bakaid=unlinked");
  await browser.post("/api/auth/login").set("origin", "https://mail.example.test").send({ account: "luna", password: "Brand-New-Mailbox-77-Kite" });
  assert.equal(db.prepare("select count(*) as n from bakaid_links where mailbox = 'luna@example.test'").get()!.n, 1);
  const removed = await adminCall("post", "/api/admin/accounts/remove").send({ account: "luna@example.test", confirm: true });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.data.purged.bakaid_links, 1);
  assert.equal(db.prepare("select count(*) as n from bakaid_links where mailbox = 'luna@example.test'").get()!.n, 0);
});

test("注册模式「仅 Baka ID」：先在 Baka ID 验证，再填账号名与密码；邮箱自动连接，注册后直接登录；同一个 Baka ID 只开通一个邮箱", async () => {
  const NOVA: User = { sub: "n0v4n0v4n0v4n0v4n0v4n0v4", username: "nova", name: "Nova" };
  const security = (body: Record<string, unknown>) => admin.patch("/api/admin/security").set("x-csrf-token", adminCsrf).send(body);
  const register = (agent: ReturnType<typeof request.agent>, body: Record<string, unknown>) =>
    agent.post("/api/auth/register").set("origin", "https://mail.example.test").send(body);
  assert.equal((await request(app).get("/api/auth/registration").set("origin", "https://mail.example.test")).body.data.mode, "invite");
  assert.equal((await request(app).get("/api/bakaid/register")).headers.location, "/register?bakaid=register-off");
  assert.equal((await security({ registrationMode: "other" })).status, 400);
  assert.equal((await security({ registrationMode: "bakaid", registerMaxPerHour: 20 })).status, 200);
  assert.equal((await adminCall("get", "/api/admin/security")).body.data.registrationMode, "bakaid");
  assert.equal((await request(app).get("/api/auth/registration").set("origin", "https://mail.example.test")).body.data.mode, "bakaid");

  // 没有经过 Baka ID 验证：不能注册（邀请码也不行）
  const stranger = request.agent(app);
  const refused = await register(stranger, { inviteCode: "anything", account: "nova", password: "Nova-Mailbox-88-Comet", confirmPassword: "Nova-Mailbox-88-Comet" });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.code, "bakaid_required");

  const browser = request.agent(app);
  const start = await browser.get("/api/bakaid/register");
  assert.equal(start.status, 302);
  const verified = await roundTrip(browser, String(start.headers.location), NOVA);
  assert.equal(verified.location, "/register?bakaid=verified");
  assert.equal((await browser.get("/api/bakaid/pending")).body.data.pending.username, "nova");
  assert.equal((await register(browser, { account: "nova", password: "short", confirmPassword: "short" })).status, 400);
  assert.equal(db.prepare("select count(*) as n from bakaid_links where sub = ?").get(NOVA.sub)!.n, 0);

  mailPasswords.set("nova@example.test", "Nova-Mailbox-88-Comet");
  const created = await register(browser, { account: "nova", password: "Nova-Mailbox-88-Comet", confirmPassword: "Nova-Mailbox-88-Comet" });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.deepEqual(created.body.data, { mailbox: "nova@example.test", created: true, bakaid: true, signedIn: true });
  assert.equal((await browser.get("/api/auth/me")).body.data.mailbox, "nova@example.test");
  assert.equal((await browser.get("/api/bakaid/pending")).body.data.pending, null);
  const row = db.prepare("select mailbox, username, password_sealed from bakaid_links where kind = 'mailbox' and sub = ?").get(NOVA.sub) as { mailbox: string; username: string; password_sealed: string };
  assert.equal(row.mailbox, "nova@example.test");
  assert.equal(row.username, "nova");
  assert.doesNotMatch(row.password_sealed, /Nova-Mailbox/);
  assert.match(JSON.stringify(db.prepare("select summary from audit_logs where action = 'mailbox.create' order by id desc limit 1").get()), /通过 Baka ID 注册（@nova）/);

  // 同一个 Baka ID 再走注册：直接登录已有的邮箱，不会再开一个
  const again = request.agent(app);
  const second = await roundTrip(again, String((await again.get("/api/bakaid/register")).headers.location), NOVA);
  assert.equal(second.location, "/mail");
  assert.equal((await again.get("/api/auth/me")).body.data.mailbox, "nova@example.test");
  assert.equal((await register(again, { account: "nova2", password: "Nova-Mailbox-88-Comet", confirmPassword: "Nova-Mailbox-88-Comet" })).body.code, "bakaid_required");
});

test("停用后：按钮消失，开始与回调都回到登录页", async () => {
  await adminCall("put", "/api/admin/bakaid").send({ enabled: false });
  assert.deepEqual((await request(app).get("/api/bakaid/config")).body.data, { login: false, adminLogin: false });
  assert.equal((await request(app).get("/api/bakaid/start")).headers.location, "/login?bakaid=off");
  // 选了仅 Baka ID、Baka ID 又停用：注册实际关闭；停用期间不能再改成仅 Baka ID
  assert.equal((await request(app).get("/api/auth/registration").set("origin", "https://mail.example.test")).body.data.mode, "closed");
  assert.equal((await request(app).get("/api/bakaid/register")).headers.location, "/register?bakaid=register-off");
  const security = (body: Record<string, unknown>) => admin.patch("/api/admin/security").set("x-csrf-token", adminCsrf).send(body);
  assert.equal((await security({ registrationMode: "invite" })).status, 200);
  const blocked = await security({ registrationMode: "bakaid" });
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /Baka ID 登录还没有开启/);
});
