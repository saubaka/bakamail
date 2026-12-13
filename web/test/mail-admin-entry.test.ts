import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createPinia, setActivePinia } from "pinia";
import { useSessionStore } from "../src/stores/session.ts";
import { useAdminSessionStore } from "../src/stores/adminSession.ts";

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("邮箱侧栏只在绑定 Baka ID 管理员身份生效时展示后台入口，后台侧栏提供返回邮箱入口", () => {
  const workspace = source("components/MailWorkspace.vue");
  assert.match(workspace, /v-if="session\.isAdmin"/);
  assert.match(workspace, /class="dock-admin-entry"/);
  assert.match(workspace, /router\.push\("\/admin\/overview"\)/);
  const workspaceCss = source("styles/workspace.css");
  assert.match(workspaceCss, /\.dock-admin-bar\b/);
  assert.match(workspaceCss, /\.dock-admin-entry\b/);
  assert.doesNotMatch(workspaceCss.slice(workspaceCss.indexOf(".dock-admin-bar")), /#[\da-f]{3,8}\b|rgba?\(/i);

  const rail = source("components/admin/AdminRail.vue");
  assert.match(rail, /<router-link class="admin-rail__back" to="\/mail"/);
  assert.match(rail, /返回邮箱/);

  const shell = source("views/admin/AdminShell.vue");
  assert.match(shell, /mailSession\.clear\(\)/);
  assert.match(shell, /router\.replace\("\/"\)/);
});

test("邮箱 Baka ID 绑定与解绑会立即刷新统一会话，管理员权限与侧栏入口实时同步", () => {
  const card = source("components/BakaIdMailboxCard.vue");
  assert.match(card, /session\.restore\(true\)/);
  const admins = source("views/admin/AdminsView.vue");
  assert.match(admins, /Baka ID 管理员/);
  assert.match(admins, /授予管理员/);
  assert.doesNotMatch(admins, /TotpSettings|passwordProblem|重置密码/);
  const security = source("views/admin/SecurityView.vue");
  assert.doesNotMatch(security, /TotpSettings|BakaIdAdminCard|adminLoginMaxFailures/);
  const system = source("views/admin/SystemView.vue");
  assert.doesNotMatch(system, /AdminEntrySettings/);
  const bakaid = source("views/admin/BakaIdView.vue");
  assert.doesNotMatch(bakaid, /adminLogin|管理员登录/);
  const setup = source("views/SetupView.vue");
  assert.match(setup, /前往 Baka ID 绑定超级管理员/);
  assert.doesNotMatch(setup, /adminPath|adminBase|后台入口地址/);
});

test("统一会话 store 同步维护管理员身份并在退出或降权时清理后台状态", async () => {
  const originalFetch = globalThis.fetch;
  setActivePinia(createPinia());
  const session = useSessionStore();
  const adminSession = useAdminSessionStore();
  let mode: "admin" | "plain" = "admin";
  globalThis.fetch = async (input) => {
    const path = String(input);
    if (path === "/api/auth/me") {
      return Response.json({
        ok: true,
        data: {
          email: "owner@example.test",
          csrfToken: "tok-1",
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          admin: mode === "admin"
            ? { id: 1, username: "owner", displayName: "Owner", role: "superadmin", permissions: ["*"] }
            : null,
        },
        error: "",
      });
    }
    if (path === "/api/admin/auth/me") {
      return Response.json({
        ok: true,
        data: {
          id: 1,
          username: "owner",
          displayName: "Owner",
          mailbox: "owner@example.test",
          role: "superadmin",
          permissions: ["*"],
          csrfToken: "tok-1",
          runner: "stub",
          statsAvailable: false,
        },
        error: "",
      });
    }
    return Response.json({ ok: true, data: {}, error: "" });
  };
  try {
    await session.restore(true);
    assert.equal(session.isAdmin, true);
    assert.equal(session.admin?.role, "superadmin");

    await adminSession.restore(true);
    assert.equal(adminSession.me?.mailbox, "owner@example.test");
    assert.equal(adminSession.can("system.admin.write"), true);

    mode = "plain";
    await session.restore(true);
    assert.equal(session.isAdmin, false);
    assert.equal(session.admin, null);
    assert.equal(adminSession.me, null);
  } finally {
    session.clear();
    adminSession.clear();
    globalThis.fetch = originalFetch;
  }
});
