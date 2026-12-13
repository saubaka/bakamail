import assert from "node:assert/strict";
import test from "node:test";
import {
  changeAdminRole, grantAdminUser, listAdminUsers, removeAdminUser, setAdminUserActive,
} from "../src/api/admin.ts";
import { setCsrfToken } from "../src/api/client.ts";

test("管理员账号请求只走统一客户端，变更携带统一会话 CSRF", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ path: string; method: string; body: unknown; csrf: string | null }> = [];
  setCsrfToken("unified-session-csrf");
  globalThis.fetch = async (input, options) => {
    calls.push({
      path: String(input),
      method: options?.method ?? "GET",
      body: options?.body ? JSON.parse(String(options.body)) : null,
      csrf: new Headers(options?.headers).get("x-csrf-token"),
    });
    return Response.json({ ok: true, data: { admins: [], candidates: [], issuer: "https://id.example.test", currentRole: "superadmin", currentAdminId: 1, id: 2 }, error: "" });
  };
  try {
    await listAdminUsers();
    await grantAdminUser({ mailbox: "alice@example.test", role: "auditor" });
    await changeAdminRole(2, "admin");
    await setAdminUserActive(2, false);
    await removeAdminUser(2);
    assert.deepEqual(calls.map(({ path, method }) => [path, method]), [
      ["/api/admin/admins", "GET"],
      ["/api/admin/admins", "POST"],
      ["/api/admin/admins/2", "PATCH"],
      ["/api/admin/admins/2", "PATCH"],
      ["/api/admin/admins/2", "DELETE"],
    ]);
    assert.equal(calls[0]?.csrf, null);
    assert.deepEqual(calls.slice(1).map(({ csrf }) => csrf), Array(4).fill("unified-session-csrf"));
    assert.deepEqual(calls[1]?.body, { mailbox: "alice@example.test", role: "auditor" });
    assert.deepEqual(calls[2]?.body, { role: "admin" });
    assert.deepEqual(calls[3]?.body, { active: false });
  } finally {
    setCsrfToken("");
    globalThis.fetch = originalFetch;
  }
});

test("无效管理员 ID 在发出请求前被拒绝", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("不应发出网络请求"); };
  try {
    for (const id of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
      assert.throws(() => changeAdminRole(id, "auditor"), TypeError);
      assert.throws(() => setAdminUserActive(id, false), TypeError);
      assert.throws(() => removeAdminUser(id), TypeError);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
