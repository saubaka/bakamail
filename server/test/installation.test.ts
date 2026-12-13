import assert from "node:assert/strict";
import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import test from "node:test";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "bakamail-installation-test-"));
process.env.NODE_ENV = "test";
process.env.SECRET_KEY = "isolated-installation-secret-for-tests";
process.env.COOKIE_SECURE = "0";
process.env.PUBLIC_ORIGIN = "https://mail.example.test";
process.env.MADDY_RUNNER = "disabled";
process.env.BOOTSTRAP_ADMIN_BAKAID_SUB = "";

const { createApp } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const { default: request } = await import("./support/loopback-request.ts");
const installation = await import("../src/admin/installation.ts");
const { findAdminByBakaId } = await import("../src/admin/accounts.ts");
const { readBakaId } = await import("../src/bakaid/settings.ts");
const { setFetcher } = await import("../src/bakaid/oidc.ts");

const ISSUER = "https://id.example.test";
const CLIENT_ID = "app_setup01";
const SECRET = `bid_cs_${"K".repeat(49)}`;
const OWNER = { sub: "owner_sub_0001_aaaaaaaaaa", username: "owner", name: "Owner" };
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWK = { ...publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" };
const codes = new Map<string, { nonce: string; challenge: string; redirect: string }>();
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function signJwt(claims: Record<string, unknown>): string {
  const head = b64({ alg: "RS256", kid: "k1", typ: "JWT" });
  const payload = b64(claims);
  const sig = createSign("RSA-SHA256").update(`${head}.${payload}`).sign(privateKey).toString("base64url");
  return `${head}.${payload}.${sig}`;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
setFetcher(async (input, init) => {
  const url = new URL(String(input));
  if (url.origin !== ISSUER) throw new Error("unexpected host");
  const auth = String((init?.headers as Record<string, string> | undefined)?.authorization ?? "");
  const clientOk = auth === `Basic ${Buffer.from(`${CLIENT_ID}:${SECRET}`).toString("base64")}`;
  switch (url.pathname) {
    case "/.well-known/openid-configuration":
      return json(200, {
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/oauth/authorize`,
        token_endpoint: `${ISSUER}/oauth/token`,
        userinfo_endpoint: `${ISSUER}/oauth/userinfo`,
        jwks_uri: `${ISSUER}/oauth/jwks`,
        revocation_endpoint: `${ISSUER}/oauth/revoke`,
        code_challenge_methods_supported: ["S256"],
      });
    case "/oauth/jwks":
      return json(200, { keys: [JWK] });
    case "/oauth/token": {
      if (!clientOk) return json(401, { error: "invalid_client" });
      const form = new URLSearchParams(String(init?.body ?? ""));
      const entry = codes.get(form.get("code") ?? "");
      if (!entry) return json(400, { error: "invalid_grant" });
      codes.delete(form.get("code")!);
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (challenge !== entry.challenge || form.get("redirect_uri") !== entry.redirect) return json(400, { error: "invalid_grant" });
      const now = Math.floor(Date.now() / 1000);
      return json(200, {
        access_token: `bid_at_${randomBytes(8).toString("hex")}`,
        token_type: "Bearer",
        expires_in: 3600,
        scope: "openid username name",
        id_token: signJwt({ iss: ISSUER, aud: CLIENT_ID, sub: OWNER.sub, iat: now, exp: now + 600, auth_time: now - 5, nonce: entry.nonce }),
      });
    }
    case "/oauth/userinfo":
      return json(200, { sub: OWNER.sub, preferred_username: OWNER.username, name: OWNER.name });
    case "/oauth/revoke":
      return clientOk ? json(200, {}) : json(401, { error: "invalid_client" });
    default:
      return json(404, { error: "not_found" });
  }
});

const logs: string[] = [];
const app = createApp({ log: (line) => logs.push(line) });
const token = readFileSync(installation.setupKeyPath, "utf8");
const origin = process.env.PUBLIC_ORIGIN!;
const body = { setupToken: token, issuer: ISSUER, clientId: CLIENT_ID, secret: SECRET };
test.afterEach(() => db.exec("delete from security_budgets; delete from security_leases"));

test("新安装不自动生成管理员或日志明文密钥，仅建立受限且稳定的初始化密钥", () => {
  assert.equal(db.prepare("select count(*) as n from admin_users").get()!.n, 0);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(statSync(installation.setupKeyPath).mode & 0o777, 0o600);
  createApp({ log: () => undefined });
  assert.equal(readFileSync(installation.setupKeyPath, "utf8"), token);
  assert.ok(logs.some((line) => line.includes("setup.key")));
  assert.ok(logs.every((line) => !line.includes(token) && !line.includes(SECRET)));
});

test("公开初始化状态只返回是否初始化、默认 Baka ID 地址与回调地址，不含私钥或旧入口字段", async () => {
  const result = await request(app).get("/api/installation");
  assert.equal(result.status, 200);
  assert.equal(result.body.data.initialized, false);
  assert.equal(result.body.data.callbackUrl, "https://mail.example.test/api/bakaid/callback");
  assert.equal("entry" in result.body.data, false);
  assert.equal(result.headers["cache-control"], "no-store");
});

test("同源边界在密钥校验和 JSON 读取之前拒绝跨站初始化", async () => {
  for (const headers of [{ Origin: "https://evil.test" }, { Origin: origin, "Sec-Fetch-Site": "cross-site" }, { Origin: "null" }]) {
    assert.equal((await request(app).post("/api/installation").set(headers).send(body)).status, 403);
  }
  assert.equal(installation.installationInitialized(), false);
});

test("未知参数、类型混淆、缺失参数、无效密钥和无效 Baka ID 地址均被拒绝", async () => {
  const invalid: [Record<string, unknown>, number][] = [
    [{ ...body, surprise: true }, 400],
    [{ ...body, issuer: "http://id.example.test" }, 400],
    [{ ...body, issuer: `${ISSUER}/extra` }, 400],
    [{ ...body, clientId: "" }, 400],
    [{ ...body, secret: "" }, 400],
    [{ ...body, setupToken: "wrong" }, 403],
    [{ ...body, secret: "bid_cs_wrong" }, 400],
  ];
  for (const [input, status] of invalid) {
    db.exec("delete from security_budgets");
    assert.equal((await request(app).post("/api/installation").set("Origin", origin).send(input)).status, status);
    assert.equal(installation.installationInitialized(), false);
  }
});

test("初始化请求体严格有界，来源请求预算及重试时间生效", async () => {
  assert.equal((await request(app).post("/api/installation").set("Origin", origin).send({ ...body, setupToken: "x".repeat(5000) })).status, 413);
  db.exec("delete from security_budgets");
  for (let i = 0; i < 5; i++) {
    assert.equal((await request(app).post("/api/installation").set("Origin", origin).send({ ...body, setupToken: "invalid" })).status, 403);
  }
  const limited = await request(app).post("/api/installation").set("Origin", origin).send(body);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers["retry-after"]) > 0);
  assert.equal(installation.installationInitialized(), false);
});

test("Baka ID 初始化端到端流程：校验配置 → 跳转授权 → 回调绑定首位超级管理员并清除 setup.key", async () => {
  const browser = request.agent(app);
  const start = await browser.post("/api/installation").set("Origin", origin).send(body);
  assert.equal(start.status, 200);
  const authorize = new URL(start.body.data.url);
  assert.equal(authorize.origin + authorize.pathname, `${ISSUER}/oauth/authorize`);
  assert.equal(authorize.searchParams.get("client_id"), CLIENT_ID);
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");

  const code = `bid_ac_${randomBytes(12).toString("hex")}`;
  codes.set(code, {
    nonce: authorize.searchParams.get("nonce")!,
    challenge: authorize.searchParams.get("code_challenge")!,
    redirect: authorize.searchParams.get("redirect_uri")!,
  });
  const state = authorize.searchParams.get("state")!;
  const callback = await browser.get(`/api/bakaid/callback?${new URLSearchParams({ code, state, iss: ISSUER })}`);
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.location, "/login?bakaid=setup-done");

  assert.equal(installation.installationInitialized(), true);
  assert.equal(existsSync(installation.setupKeyPath), false);
  const admin = findAdminByBakaId(ISSUER, OWNER.sub);
  assert.ok(admin);
  assert.equal(admin.username, OWNER.username);
  assert.equal(admin.role, "superadmin");
  const rawAdmin = db.prepare("select password_hash from admin_users where id = ?").get(admin.id) as { password_hash: string };
  assert.equal(rawAdmin.password_hash, "");
  const savedBakaId = readBakaId();
  assert.equal(savedBakaId.issuer, ISSUER);
  assert.equal(savedBakaId.clientId, CLIENT_ID);
  assert.equal(savedBakaId.enabled, true);
  assert.ok(savedBakaId.verifiedAt);
  assert.equal(db.prepare("select count(*) as n from audit_logs where action='installation.complete'").get()!.n, 1);
});

test("完成后不能重放初始化，旧独立入口与入口设置接口全部失效", async () => {
  assert.equal((await request(app).post("/api/installation").set("Origin", origin).send(body)).status, 409);
  assert.deepEqual((await request(app).get("/api/installation")).body.data, { initialized: true });
  for (const path of ["/bakaadmin", "/bakaadmin/overview", "/admin", "/admin/overview"]) {
    assert.equal((await request(app).get(path)).status, 404, path);
  }
  for (const path of ["/api/admin/entry-settings", "/api/admin/human-check", "/api/admin/auth/login"]) {
    assert.equal((await request(app).get(path)).status, 401, path);
  }
  assert.equal((await request(app).post("/api/admin/auth/login").send({})).status, 401);
  const { createTestAdminSession } = await import("./support/admin-session.ts");
  const session = createTestAdminSession({ username: OWNER.username, sub: OWNER.sub, issuer: ISSUER, role: "superadmin" });
  for (const path of ["/api/admin/entry-settings", "/api/admin/human-check", "/api/admin/auth/login", "/api/admin/auth/totp"]) {
    assert.equal((await request(app).get(path).set("Cookie", session.cookie)).status, 404, path);
  }
  assert.equal((await request(app).post("/api/admin/auth/login").set("Cookie", session.cookie).set("x-csrf-token", session.csrf).send({})).status, 404);
  createApp({ log: () => undefined });
  assert.equal(existsSync(installation.setupKeyPath), false);
});

test("即使管理员全部被删除，永久初始化标记也不会重新开放建号", async () => {
  db.exec("delete from admin_users");
  assert.equal(installation.installationInitialized(), true);
  createApp({ log: () => undefined });
  assert.equal(existsSync(installation.setupKeyPath), false);
  assert.equal((await request(app).post("/api/installation").set("Origin", origin).send(body)).status, 409);
});

test("旧库升级：迁移 legacy bakaid_links(kind='admin')，清空旧密码与旧后台会话，不重开 setup.key", () => {
  const dir = mkdtempSync(join(tmpdir(), "bakamail-upgrade-test-"));
  const code = `
    import { DatabaseSync } from "node:sqlite";
    import { join } from "node:path";
    const raw = new DatabaseSync(join(process.env.DATA_DIR, "bakamail.db"));
    raw.exec(\`
      create table admin_users (
        id integer primary key autoincrement,
        username text not null unique,
        display_name text not null,
        password_hash text not null,
        role text not null,
        is_active integer not null default 1,
        created_at text not null,
        last_login_at text
      );
      create table admin_sessions (
        id text primary key,
        token_hash text not null unique,
        admin_id integer not null,
        csrf_token text not null,
        ip text not null,
        user_agent text not null,
        created_at text not null,
        last_seen_at text not null,
        expires_at text not null,
        revoked_at text
      );
      create table bakaid_links (
        id integer primary key autoincrement,
        kind text not null,
        issuer text not null,
        sub text not null,
        mailbox text,
        admin_id integer,
        username text not null default '',
        display_name text not null default '',
        password_sealed text not null default '',
        password_state text not null default 'ok',
        created_at text not null,
        updated_at text not null,
        last_login_at text
      );
      insert into admin_users(id, username, display_name, password_hash, role, is_active, created_at)
        values (2, 'legacy_owner', 'Legacy Owner', 'scrypt$oldhash', 'superadmin', 1, '2026-01-01T00:00:00.000Z');
      insert into admin_sessions(id, token_hash, admin_id, csrf_token, ip, user_agent, created_at, last_seen_at, expires_at)
        values ('old-sess', 'hash1', 2, 'csrf1', '127.0.0.1', 'ua', '2026-01-01', '2026-01-01', '2099-01-01');
      insert into bakaid_links(kind, issuer, sub, admin_id, username, display_name, created_at, updated_at)
        values ('admin', 'https://id.example.test', 'migrated_sub_01', 2, 'legacy_owner', 'Legacy Owner', '2026-01-01', '2026-01-01');
    \`);
    raw.close();
    const { createApp } = await import("./server/src/app.ts");
    const { db } = await import("./server/src/db.ts");
    const m = await import("./server/src/admin/installation.ts");
    createApp({ log: () => undefined });
    console.log(JSON.stringify({
      initialized: m.installationInitialized(),
      admin: db.prepare("select id, username, password_hash, bakaid_issuer, bakaid_sub, role from admin_users where id = 2").get(),
      activeLegacySessions: db.prepare("select count(*) as n from admin_sessions where revoked_at is null").get().n,
      legacyAdminLinks: db.prepare("select count(*) as n from bakaid_links where kind = 'admin'").get().n,
    }));
    db.close();
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd: new URL("../../", import.meta.url),
    env: { ...process.env, DATA_DIR: dir, SECRET_KEY: "upgrade-test-secret" },
    encoding: "utf8",
  });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout.trim()), {
    initialized: true,
    admin: {
      id: 2,
      username: "legacy_owner",
      password_hash: "",
      bakaid_issuer: "https://id.example.test",
      bakaid_sub: "migrated_sub_01",
      role: "superadmin",
    },
    activeLegacySessions: 0,
    legacyAdminLinks: 0,
  });
  assert.equal(existsSync(join(dir, "setup.key")), false);
});

test("运维脚本 bind-bakaid-admin.mjs 可在独立库绑定管理员并替换旧记录", () => {
  const dir = mkdtempSync(join(tmpdir(), "bakamail-bind-cli-"));
  const seed = `
    const { db } = await import("./server/src/db.ts");
    db.prepare("insert into admin_users(username, display_name, password_hash, role, is_active, created_at) values ('old_admin', 'Old', '', 'superadmin', 1, '2026-01-01')").run();
    db.prepare("insert into admin_users(username, display_name, password_hash, role, is_active, created_at, bakaid_issuer, bakaid_sub) values ('other', 'Other', '', 'admin', 1, '2026-01-01', 'https://id.example.test', 'other_sub')").run();
    db.close();
  `;
  const seeded = spawnSync(process.execPath, ["--input-type=module", "-e", seed], {
    cwd: new URL("../../", import.meta.url),
    env: { ...process.env, DATA_DIR: dir, SECRET_KEY: "bind-cli-secret" },
    encoding: "utf8",
  });
  assert.equal(seeded.status, 0, seeded.stderr);

  const bound = spawnSync(process.execPath, [
    "scripts/bind-bakaid-admin.mjs",
    "--issuer", "https://id.example.test",
    "--sub", "sole_sub_9999",
    "--username", "sole_owner",
    "--display-name", "Sole Owner",
    "--role", "superadmin",
    "--replace-legacy", "old_admin",
    "--exclusive",
    "--json",
  ], {
    cwd: new URL("../../", import.meta.url),
    env: { ...process.env, DATA_DIR: dir, SECRET_KEY: "bind-cli-secret" },
    encoding: "utf8",
  });
  assert.equal(bound.status, 0, bound.stderr);
  const output = JSON.parse(bound.stdout.trim());
  assert.equal(output.ok, true);
  assert.equal(output.admin.username, "sole_owner");
  assert.equal(output.admin.bakaidSub, "sole_sub_9999");
  assert.equal(output.removedOthers, 1);
});
