import { api } from "./client.ts";

// Baka ID 登录相关的接口。跳转到 Baka ID 的地址由服务器生成，浏览器只负责打开它。

export type BakaIdConfig = { login: boolean; adminLogin: boolean };
export type BakaIdPending = { username: string; name: string; expiresAt: string };
export type MailboxBakaIdLink = { username: string; name: string; passwordState: "ok" | "stale"; linkedAt: string; lastLoginAt: string };
export type AdminBakaIdLink = { username: string; name: string; linkedAt: string; lastLoginAt: string };

export const loadBakaIdConfig = (): Promise<BakaIdConfig> => api("/api/bakaid/config", { quiet: true });

/** 邮箱登录页的「使用 Baka ID 登录」：整页跳转到这个地址，由服务器转到 Baka ID */
export function bakaIdStartUrl(redirect = ""): string {
  const query = new URLSearchParams();
  if (/^\/mail(?:\/|$|\?)/.test(redirect)) query.set("redirect", redirect);
  const text = query.toString();
  return `/api/bakaid/start${text ? `?${text}` : ""}`;
}

/** 注册方式为「仅 Baka ID」时，注册页的按钮：先到 Baka ID 验证身份，回到注册页填账号名与密码 */
export const BAKAID_REGISTER_URL = "/api/bakaid/register";

export const loadBakaIdPending = (): Promise<{ pending: BakaIdPending | null }> => api("/api/bakaid/pending", { quiet: true });
export const clearBakaIdPending = (): Promise<{ cleared: boolean }> => api("/api/bakaid/pending", { method: "DELETE" });

export const loadMailboxBakaId = (): Promise<{ available: boolean; link: MailboxBakaIdLink | null }> => api("/api/bakaid/link");
export const startMailboxBakaIdLink = (password: string): Promise<{ url: string }> =>
  api("/api/bakaid/link", { method: "POST", body: { password } });
export const unlinkMailboxBakaId = (): Promise<{ unlinked: boolean }> => api("/api/bakaid/link", { method: "DELETE" });

export const startAdminBakaIdLogin = (entry: string): Promise<{ url: string }> =>
  api("/api/admin/auth/bakaid/start", { method: "POST", body: { entry } });
export const loadAdminBakaId = (): Promise<{ available: boolean; adminLogin: boolean; totpRequired: boolean; link: AdminBakaIdLink | null }> =>
  api("/api/admin/auth/bakaid");
export const startAdminBakaIdLink = (password: string, code: string): Promise<{ url: string }> =>
  api("/api/admin/auth/bakaid/link", { method: "POST", body: { password, code } });
export const unlinkAdminBakaId = (): Promise<{ unlinked: boolean }> => api("/api/admin/auth/bakaid", { method: "DELETE" });

export type BakaIdSettings = {
  enabled: boolean;
  issuer: string;
  defaultIssuer: string;
  clientId: string;
  hasSecret: boolean;
  adminLogin: boolean;
  verified: boolean;
  verifiedAt: string;
  updatedAt: string;
  active: boolean;
  callbackUrl: string;
  startUrl: string;
  originConfigured: boolean;
  links: { mailboxes: number; admins: number; otherIssuer: number };
};

export const loadBakaIdSettings = (): Promise<BakaIdSettings> => api("/api/admin/bakaid");
export const saveBakaIdSettings = (body: Partial<{ enabled: boolean; issuer: string; clientId: string; secret: string; adminLogin: boolean }>): Promise<BakaIdSettings> =>
  api("/api/admin/bakaid", { method: "PUT", body });
export const checkBakaIdSettings = (): Promise<BakaIdSettings & { check: { ok: boolean; keys: number } }> =>
  api("/api/admin/bakaid/check", { method: "POST" });
export const clearBakaIdSettings = (): Promise<BakaIdSettings> => api("/api/admin/bakaid", { method: "DELETE" });
export const unlinkAccountBakaId = (account: string): Promise<{ account: string; unlinked: boolean }> =>
  api("/api/admin/accounts/bakaid/unlink", { method: "POST", body: { account, confirm: true } });

/** 结果说明用胶囊通知弹出时的语气 */
export const BAKAID_TOAST_TONE = { good: "success", info: "info", bad: "error" } as const;

/** 回到本站时地址里带的结果（?bakaid=…）对应的说明 */
export const BAKAID_RESULTS: Record<string, { tone: "good" | "info" | "bad"; text: string }> = {
  linked: { tone: "good", text: "已连接 Baka ID" },
  cancelled: { tone: "info", text: "已取消，没有连接 Baka ID" },
  expired: { tone: "bad", text: "这次跳转已过期，请重新开始" },
  failed: { tone: "bad", text: "Baka ID 登录没有完成，请重新开始" },
  unavailable: { tone: "bad", text: "暂时连不上 Baka ID，请稍后再试" },
  "mail-unavailable": { tone: "bad", text: "邮局暂时不可用，请稍后再试" },
  off: { tone: "bad", text: "Baka ID 登录还没有开启" },
  taken: { tone: "bad", text: "这个 Baka ID 已经连接了另一个账号，请先在那边断开" },
  unlinked: { tone: "info", text: "这个 Baka ID 还没有连接邮箱。先用邮箱密码登录，再到设置里连接" },
  stale: { tone: "info", text: "邮箱密码最近改过。请用新密码登录一次，之后可以继续用 Baka ID 登录" },
  reauth: { tone: "info", text: "为了安全，请在 Baka ID 重新确认身份后再试" },
  verified: { tone: "bad", text: "Baka ID 验证已过期，请重新验证" },
  "register-off": { tone: "bad", text: "现在不能用 Baka ID 开通邮箱，请稍后再试或联系管理员" },
};
