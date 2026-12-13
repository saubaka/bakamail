import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryHistory, createRouter } from "vue-router";
import { ADMIN_BASE, ADMIN_PAGE_PATHS, isAdminPath, isLegacyAdminPath, safeAdminDestination } from "../../shared/adminPaths.ts";
import { adminRoutes } from "../src/auth/adminRoutes.ts";
import { adminNotFoundDestination, adminSessionExpiredDestination, checkAdminEntry } from "../src/auth/adminEntryGate.ts";
import { ApiError } from "../src/api/client.ts";
import { SessionSupersededError } from "../src/auth/sessionRequests.ts";

const matcher = createRouter({ history: createMemoryHistory(), routes: [
  ...adminRoutes,
  { path: "/:pathMatch(.*)*", name: "not-found", component: {} },
] });

test("统一后台子页收归 /admin/* 且全部要求管理员鉴权，不再有独立登录页", () => {
  assert.equal(matcher.hasRoute("admin-login"), false);
  const indexMatch = matcher.resolve(ADMIN_BASE);
  assert.equal(indexMatch.meta.auth, "admin");
  assert.deepEqual(indexMatch.matched.at(-1)?.redirect, { name: "admin-overview" });
  for (const path of Object.values(ADMIN_PAGE_PATHS)) {
    const result = matcher.resolve(path);
    assert.equal(result.meta.auth, "admin", path);
    assert.equal(result.matched.length, 2, path);
    assert.ok(result.meta.permission, path);
  }
  assert.equal(matcher.resolve({ name: "admin-system" }).path, ADMIN_PAGE_PATHS.system);
});

test("旧独立入口 /bakaadmin 与未知后台子路径全部落入 not-found", () => {
  for (const path of ["/bakaadmin", "/bakaadmin/login", "/bakaadmin/overview", "/admin/login", "/admin/unknown"]) {
    const result = matcher.resolve(path);
    assert.equal(result.name, "not-found", path);
    assert.equal(result.meta.auth, undefined);
    assert.equal(result.redirectedFrom, undefined);
  }
});

test("后台回跳只接受已登记 /admin/* 路径，保留合法查询与锚点", () => {
  for (const path of Object.values(ADMIN_PAGE_PATHS)) assert.equal(safeAdminDestination(path), path);
  const deep = `${ADMIN_PAGE_PATHS.security}?tab=sessions#active`;
  assert.equal(safeAdminDestination(deep), deep);
  assert.equal(safeAdminDestination(ADMIN_BASE), ADMIN_PAGE_PATHS.overview);
});

test("拒绝外站、旧入口、未知页、编码路径、点段、控制字符和非字符串回跳", () => {
  for (const value of [
    "https://evil.test/admin/system", "//evil.test", "/bakaadmin/system", "/administrator/system",
    "/admin/login", "/admin/unknown", "/admin/overview/", "/admin//overview",
    "/admin/%6fverview", "/admin/../mail", "/admin/overview?bad=%ZZ",
    "/admin/overview?bad=%0A", "/admin/overview?bad=%5c", "/admin/overview\\evil",
    "/admin/overview\n", ["/admin/system"], null, undefined,
  ]) assert.equal(safeAdminDestination(value), ADMIN_PAGE_PATHS.overview, String(value));
});

test("路径识别区分 /admin、已停用的 /bakaadmin 与普通路径", () => {
  for (const value of ["/admin", "/admin/overview", "/admin/system?q=1"]) assert.equal(isAdminPath(value), true, value);
  for (const value of ["/api/admin/auth/me", "/administrator", "/mail", "/bakaadmin"]) assert.equal(isAdminPath(value), false, value);
  for (const value of ["/bakaadmin", "/bakaadmin/system", "/BAKAADMIN/overview"]) assert.equal(isLegacyAdminPath(value), true, value);
  for (const value of ["/admin/overview", "/mail"]) assert.equal(isLegacyAdminPath(value), false, value);
});

test("直接未授权访问返回 404，后台内会话失效才返回登录页，非管理员 403 返回 404", async () => {
  let cleared = 0;
  const destination = `${ADMIN_PAGE_PATHS.system}?tab=theme`;
  assert.deepEqual(
    await checkAdminEntry(async () => { throw new ApiError("未登录", 401, null); }, () => { cleared++; }, false, destination),
    adminNotFoundDestination(destination),
  );
  assert.equal(cleared, 1);

  assert.deepEqual(
    await checkAdminEntry(async () => { throw new ApiError("会话过期", 401, null); }, () => { cleared++; }, true, destination),
    adminSessionExpiredDestination(),
  );
  assert.equal(cleared, 2);

  assert.deepEqual(
    await checkAdminEntry(async () => { throw new ApiError("无权限", 403, null); }, () => { cleared++; }, true, destination),
    adminNotFoundDestination(destination),
  );
  assert.equal(cleared, 3);
});

test("后台会话成功、故障和被新会话取代分开处理", async () => {
  const clear = () => { throw Error("不得清除现有会话"); };
  assert.equal(await checkAdminEntry(async () => ({}), clear, false, ADMIN_PAGE_PATHS.accounts), true);
  for (const status of [0, 429, 503]) {
    assert.deepEqual(await checkAdminEntry(async () => { throw new ApiError("暂不可用", status, null); }, clear, false, ADMIN_PAGE_PATHS.accounts), {
      name: "unavailable", query: { redirect: ADMIN_PAGE_PATHS.accounts },
    });
  }
  assert.equal(await checkAdminEntry(async () => { throw new SessionSupersededError(); }, clear, false, ADMIN_PAGE_PATHS.accounts), false);
});

test("邮箱侧栏包含管理员专属后台入口，后台路由不再引用旧 /bakaadmin 或 AdminLoginView", () => {
  const workspace = readFileSync(new URL("../src/components/MailWorkspace.vue", import.meta.url), "utf8");
  assert.match(workspace, /v-if="session\.isAdmin"/);
  assert.match(workspace, /router\.push\("\/admin\/overview"\)/);
  const router = readFileSync(new URL("../src/router.ts", import.meta.url), "utf8");
  assert.doesNotMatch(router, /AdminLoginView|bakaadmin|installAdminRoutes/);
  assert.match(router, /if \(!mailSession\.isAdmin\)/);
  assert.match(router, /checkAdminEntry\(\(\) => adminSession\.restore\(true\)/);
});
