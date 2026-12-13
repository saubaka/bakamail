import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryHistory, createRouter } from "vue-router";
import { ADMIN_BASE, ADMIN_PAGE_PATHS, isAdminPath, isLegacyAdminPath, safeAdminDestination } from "../../shared/adminPaths.ts";
import { adminRoutes } from "../src/auth/adminRoutes.ts";

test("管理后台路径固定收归 /admin/*，不再保留 /bakaadmin 独立入口", () => {
  assert.equal(ADMIN_BASE, "/admin");
  assert.equal(isAdminPath("/admin"), true);
  assert.equal(isAdminPath("/admin/overview"), true);
  assert.equal(isAdminPath("/mail"), false);
  assert.equal(isAdminPath("/administrator"), false);

  assert.equal(isLegacyAdminPath("/bakaadmin"), true);
  assert.equal(isLegacyAdminPath("/bakaadmin/system"), true);
  assert.equal(isLegacyAdminPath("/BAKAADMIN/overview"), true);
  assert.equal(isLegacyAdminPath("/admin/overview"), false);
});

test("后台路由保留名称和权限，独立登录页和旧路径均归为 404", () => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [...adminRoutes, { path: "/:pathMatch(.*)*", name: "not-found", component: {} }],
  });
  assert.equal(router.hasRoute("admin-login"), false);
  for (const path of Object.values(ADMIN_PAGE_PATHS)) {
    const resolved = router.resolve(path);
    assert.equal(resolved.meta.auth, "admin", path);
    assert.ok(resolved.meta.permission, path);
    assert.equal(safeAdminDestination(path), path);
  }
  assert.equal(router.resolve({ name: "admin-system" }).path, "/admin/system");
  assert.equal(router.resolve("/bakaadmin").name, "not-found");
  assert.equal(router.resolve("/bakaadmin/system").name, "not-found");
  assert.equal(safeAdminDestination("/bakaadmin/system"), ADMIN_PAGE_PATHS.overview);
  assert.equal(safeAdminDestination("/admin/system?tab=theme#display"), "/admin/system?tab=theme#display");
  assert.equal(safeAdminDestination("/admin/%73ystem"), ADMIN_PAGE_PATHS.overview);
});
