import { bindBakaIdAdmin, type AdminRole, type AdminUser } from "../../src/admin/accounts.ts";
import { readBakaId, writeBakaId } from "../../src/bakaid/settings.ts";
import { linkMailbox } from "../../src/bakaid/store.ts";
import { createMailSession, MAIL_COOKIE } from "../../src/http/session.ts";
import { dropSession, putSession } from "../../src/mail/registry.ts";
import type { MailboxSession } from "../../src/mail/session.ts";
import { config } from "../../src/config.ts";
import { db } from "../../src/db.ts";

export const TEST_BAKAID_ISSUER = "https://id.example.test";

export type TestSessionHandle = {
  cookie: string;
  csrf: string;
  sessionId: string;
  mailbox: string;
  issuer: string;
  sub?: string;
  admin?: AdminUser;
  close(): Promise<void>;
};

export function ensureTestBakaIdIssuer(issuer = TEST_BAKAID_ISSUER): string {
  const current = readBakaId();
  if (!current.issuer) {
    writeBakaId({ ...current, issuer });
    return issuer;
  }
  return current.issuer;
}

export function createTestMailboxSession(options: {
  mailbox?: string;
  issuer?: string;
  sub?: string;
  username?: string;
  displayName?: string;
  ip?: string;
  userAgent?: string;
} = {}): TestSessionHandle {
  const mailbox = (options.mailbox ?? `user@${config.mailDomain}`).toLowerCase();
  const issuer = options.issuer ?? readBakaId().issuer ?? TEST_BAKAID_ISSUER;
  if (options.sub) {
    if (!readBakaId().issuer) ensureTestBakaIdIssuer(issuer);
    linkMailbox(
      mailbox,
      {
        issuer,
        sub: options.sub,
        username: options.username ?? mailbox.split("@")[0] ?? "user",
        name: options.displayName ?? options.username ?? "User",
      },
      "TestPassword123!",
    );
  }
  const created = createMailSession(mailbox, options.ip ?? "127.0.0.1", options.userAgent ?? "test");
  putSession({
    id: created.id,
    mailbox,
    close: async () => undefined,
  } as unknown as MailboxSession);
  return {
    cookie: `${MAIL_COOKIE}=${created.token}`,
    csrf: created.csrfToken,
    sessionId: created.id,
    mailbox,
    issuer,
    sub: options.sub,
    async close() {
      await dropSession(created.id);
    },
  };
}

export function createTestAdminSession(options: {
  username?: string;
  displayName?: string;
  role?: AdminRole;
  mailbox?: string;
  sub?: string;
  issuer?: string;
  replaceLegacy?: boolean;
  active?: boolean;
  ip?: string;
  userAgent?: string;
} = {}): TestSessionHandle {
  const issuer = options.issuer ?? ensureTestBakaIdIssuer();
  if (readBakaId().issuer !== issuer) {
    const current = readBakaId();
    writeBakaId({ ...current, issuer });
  }
  const username = (options.username ?? "saubaka_test").toLowerCase();
  const displayName = options.displayName ?? username;
  const role: AdminRole = options.role ?? "superadmin";
  const sub = options.sub ?? `sub_${username}`;
  const mailbox = (options.mailbox ?? `${username}@${config.mailDomain}`).toLowerCase();
  const admin = bindBakaIdAdmin({
    issuer,
    sub,
    username,
    displayName,
    role,
    replaceLegacyUsername: options.replaceLegacy ? username : undefined,
  });
  if (options.active === false) {
    db.prepare("update admin_users set is_active = 0 where id = ?").run(admin.id);
    admin.is_active = 0;
  }
  const handle = createTestMailboxSession({
    mailbox,
    issuer,
    sub,
    username,
    displayName,
    ip: options.ip,
    userAgent: options.userAgent,
  });
  return { ...handle, admin };
}
