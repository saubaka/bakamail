#!/usr/bin/env node
/**
 * 服务端运维工具：将指定 Baka ID 身份绑定为 BakaMail 管理员（不写入密码、无独立入口）。
 * 用法：
 *   node scripts/bind-bakaid-admin.mjs --issuer https://id.example.com --sub <sub标识> --username <用户名> [--display-name <显示名>] [--role superadmin|admin|auditor] [--replace-legacy <旧账号名>] [--exclusive]
 */
import { rmSync } from "node:fs";
import { db } from "../server/src/db.ts";
import { bindBakaIdAdmin, normalizeRole } from "../server/src/admin/accounts.ts";
import { setupKeyPath } from "../server/src/admin/installation.ts";
import { DEFAULT_ISSUER, normalizeIssuer, readBakaId } from "../server/src/bakaid/settings.ts";
import { recordAudit } from "../server/src/security/audit.ts";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    if (key === "exclusive" || key === "json") { out[key] = true; continue; }
    out[key] = argv[i + 1] ?? "";
    i += 1;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const issuerInput = args.issuer || readBakaId().issuer || DEFAULT_ISSUER;
const issuerCheck = normalizeIssuer(issuerInput);
if (!issuerCheck.ok) {
  console.error(`错误：${issuerCheck.error}`);
  process.exit(1);
}
const sub = String(args.sub ?? "").trim();
const username = String(args.username ?? "").trim();
const displayName = String(args["display-name"] ?? username).trim();
const role = normalizeRole(String(args.role ?? "superadmin"));
const replaceLegacy = String(args["replace-legacy"] ?? "").trim();

if (!sub || !username) {
  console.error("用法：node scripts/bind-bakaid-admin.mjs --sub <sub标识> --username <用户名> [--issuer <Baka ID 地址>] [--display-name <显示名>] [--role superadmin|admin|auditor] [--replace-legacy <旧账号名>] [--exclusive]");
  process.exit(1);
}

db.exec("begin immediate");
try {
  const bound = bindBakaIdAdmin({
    issuer: issuerCheck.issuer,
    sub,
    username,
    displayName,
    role,
    replaceLegacyUsername: replaceLegacy || undefined,
  });
  let removedOthers = 0;
  if (args.exclusive) {
    removedOthers = Number(db.prepare("delete from admin_users where id <> ?").run(bound.id).changes ?? 0);
  }
  db.prepare("update installation set initialized = 1, admin_base = '/admin' where id = 1").run();
  recordAudit({
    actorType: "system",
    actor: "cli",
    action: "admin.bakaid.bind-cli",
    targetType: "admin",
    targetId: String(bound.id),
    summary: `命令行绑定 Baka ID 管理员 @${bound.username}（角色 ${bound.role}${args.exclusive ? "，唯一管理员" : ""}）`,
  });
  db.exec("commit");
  try { rmSync(setupKeyPath, { force: true }); } catch { /* ignore */ }
  if (args.json) {
    console.log(JSON.stringify({
      ok: true,
      admin: { id: bound.id, username: bound.username, displayName: bound.display_name, role: bound.role, issuer: bound.bakaid_issuer, bakaidSub: bound.bakaid_sub },
      removedOthers,
    }));
  } else {
    console.log(`已绑定 Baka ID 管理员：id=${bound.id} username=${bound.username} role=${bound.role} issuer=${bound.bakaid_issuer}${args.exclusive ? ` removedOthers=${removedOthers}` : ""}`);
  }
} catch (error) {
  db.exec("rollback");
  console.error("绑定失败：", error instanceof Error ? error.message : String(error));
  process.exit(1);
}
