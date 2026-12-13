import { constants, openSync, closeSync, readFileSync, writeFileSync, fsyncSync, fstatSync, fchmodSync, linkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "../config.ts";
import { db } from "../db.ts";
import { bindBakaIdAdmin } from "./accounts.ts";
import { recordAudit, type AuditInput } from "../security/audit.ts";
import type { Identity } from "../bakaid/store.ts";

type InstallationRow = { initialized: number };
export const setupKeyPath = join(config.dataDir, "setup.key");

db.exec(`create table if not exists installation (
  id integer primary key check(id=1), initialized integer not null check(initialized in (0,1)),
  admin_base text not null, revision integer not null check(revision>=0), retired text not null
)`);
db.prepare("insert or ignore into installation(id,initialized,admin_base,revision,retired) values(1,0,'/admin',0,'[]')").run();

function readRow(): InstallationRow {
  const row = db.prepare("select initialized from installation where id=1").get() as InstallationRow | undefined;
  if (!row || (row.initialized !== 0 && row.initialized !== 1)) throw new Error("Invalid installation settings");
  return row;
}

export function installationInitialized(): boolean {
  db.prepare(`update installation set initialized=1 where id=1 and initialized=0
    and exists(select 1 from admin_users where bakaid_sub <> '' and is_active = 1)`).run();
  return readRow().initialized === 1;
}

function setupToken(): string {
  const fd = openSync(setupKeyPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("Invalid setup key file");
    if (stat.mode & 0o077) fchmodSync(fd, 0o600);
    const token = readFileSync(fd, "utf8").trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("Invalid setup key");
    return token;
  } finally { closeSync(fd); }
}

export function prepareInstallation(log: (message: string) => void): void {
  if (installationInitialized()) return;
  const temporary = join(config.dataDir, `.setup-${process.pid}-${randomBytes(8).toString("hex")}.key`);
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, randomBytes(32).toString("base64url"));
    fsyncSync(fd);
    try { linkSync(temporary, setupKeyPath); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  } finally { closeSync(fd); unlinkSync(temporary); }
  setupToken();
  log(`首次初始化尚未完成，请在网页填写 ${setupKeyPath} 中的初始化密钥并绑定首位 Baka ID 超级管理员；完成后该密钥失效。`);
}

export class InstallationError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function assertValidSetupToken(token: unknown): void {
  if (installationInitialized()) throw new InstallationError(409, "初始化已完成，不能重复绑定初始管理员");
  if (typeof token !== "string" || !token || token.length > 100) throw new InstallationError(403, "初始化密钥无效");
  const digest = (value: string) => createHash("sha256").update(value).digest();
  let expected: string;
  try { expected = setupToken(); } catch { throw new InstallationError(403, "初始化密钥无效"); }
  if (!timingSafeEqual(digest(token), digest(expected))) throw new InstallationError(403, "初始化密钥无效");
}

export function completeBakaIdInstallation(identity: Identity, audit: Omit<AuditInput, "action">): { username: string } {
  db.exec("begin immediate");
  try {
    if (installationInitialized()) throw new InstallationError(409, "初始化已完成，不能重复绑定初始管理员");
    const admin = bindBakaIdAdmin({
      issuer: identity.issuer,
      sub: identity.sub,
      username: identity.username,
      displayName: identity.name,
      role: "superadmin",
    });
    db.prepare("update installation set initialized=1,admin_base='/admin',revision=revision+1 where id=1").run();
    recordAudit({
      ...audit,
      actorType: "system",
      action: "installation.complete",
      actor: admin.username,
      targetType: "installation",
      summary: `网页初始化完成，已将 Baka ID @${admin.username} 绑定为首位超级管理员`,
    });
    db.exec("commit");
    try { unlinkSync(setupKeyPath); } catch { }
    return { username: admin.username };
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}
