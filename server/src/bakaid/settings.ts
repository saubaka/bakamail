import { createHmac } from "node:crypto";
import type { Request } from "express";
import { config } from "../config.ts";
import { db, getSetting, nowIso, setSetting } from "../db.ts";
import { openWith, sealWith } from "../security/secretBox.ts";
import { resolveOrigin } from "../admin/seo.ts";

// Baka ID 登录的设置：保存在 app_settings 的一条 JSON 里，应用密钥加密保存。
// 填写或更改地址、应用 ID、密钥后需要在后台「检查连接」通过，功能才会生效。
const SETTING_KEY = "bakaid";
const SECRET_CONTEXT = "bakamail-bakaid-client-v1";
export const DEFAULT_ISSUER = "https://id.baka.ing";
export const CALLBACK_PATH = "/api/bakaid/callback";
export const START_PATH = "/api/bakaid/start";
export const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{4,128}$/;
export const SECRET_PATTERN = /^[\x21-\x7e]{8,256}$/;

export type BakaIdStored = {
  enabled: boolean;
  issuer: string;
  clientId: string;
  secretSealed: string;
  adminLogin: boolean;
  verifiedFingerprint: string;
  verifiedAt: string;
  updatedAt: string;
};

const EMPTY: BakaIdStored = {
  enabled: false, issuer: DEFAULT_ISSUER, clientId: "", secretSealed: "", adminLogin: false,
  verifiedFingerprint: "", verifiedAt: "", updatedAt: "",
};

export function readBakaId(): BakaIdStored {
  const raw = getSetting(SETTING_KEY, "");
  if (!raw) return { ...EMPTY };
  try {
    const value = JSON.parse(raw) as Partial<BakaIdStored>;
    const text = (input: unknown, fallback = "") => (typeof input === "string" ? input : fallback);
    return {
      enabled: value.enabled === true,
      issuer: text(value.issuer, DEFAULT_ISSUER) || DEFAULT_ISSUER,
      clientId: text(value.clientId),
      secretSealed: text(value.secretSealed),
      adminLogin: value.adminLogin === true,
      verifiedFingerprint: text(value.verifiedFingerprint),
      verifiedAt: text(value.verifiedAt),
      updatedAt: text(value.updatedAt),
    };
  } catch { return { ...EMPTY }; }
}

export function writeBakaId(next: BakaIdStored): void {
  setSetting(SETTING_KEY, JSON.stringify({ ...next, updatedAt: nowIso() }));
}

export function clearBakaId(): void {
  db.prepare("delete from app_settings where key = ?").run(SETTING_KEY);
}

export const sealClientSecret = (secret: string): string => sealWith(SECRET_CONTEXT, secret);

export function clientSecret(stored = readBakaId()): string {
  if (!stored.secretSealed) return "";
  try { return openWith(SECRET_CONTEXT, stored.secretSealed); } catch { return ""; }
}

/** 设置的指纹：地址、应用 ID 或密钥任何一项变化，之前的检查结果就不再算数 */
export function settingFingerprint(issuer: string, clientId: string, secret: string): string {
  return createHmac("sha256", config.secretKey).update(`bakaid|${issuer}|${clientId}|${secret}`).digest("hex");
}

export function isVerified(stored = readBakaId()): boolean {
  const secret = clientSecret(stored);
  return Boolean(stored.issuer && stored.clientId && secret
    && stored.verifiedFingerprint === settingFingerprint(stored.issuer, stored.clientId, secret));
}

export type ActiveBakaId = { issuer: string; clientId: string; secret: string; adminLogin: boolean };

/** 已启用且检查通过时返回可用的设置，否则为 null */
export function activeBakaId(stored = readBakaId()): ActiveBakaId | null {
  if (!stored.enabled || !isVerified(stored)) return null;
  return { issuer: stored.issuer, clientId: stored.clientId, secret: clientSecret(stored), adminLogin: stored.adminLogin };
}

/**
 * 规范化 Baka ID 的地址：只保留协议与主机（和端口）。
 * 必须是 https；本机开发时允许 http://localhost 与 http://127.0.0.1。
 */
export function normalizeIssuer(input: unknown): { ok: true; issuer: string } | { ok: false; error: string } {
  if (typeof input !== "string" || !input.trim() || input.length > 200) return { ok: false, error: "请填写 Baka ID 的地址，例如 https://id.baka.ing" };
  let url: URL;
  try { url = new URL(input.trim()); } catch { return { ok: false, error: "Baka ID 地址格式不正确，例如 https://id.baka.ing" }; }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    return { ok: false, error: "Baka ID 地址只填写协议和域名，例如 https://id.baka.ing" };
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    return { ok: false, error: "Baka ID 地址需要使用 https（本机测试地址除外）" };
  }
  return { ok: true, issuer: url.origin };
}

/** 本站对外的地址：优先用 SEO 里的规范网址或 PUBLIC_ORIGIN，没有时用这次请求的地址 */
export function siteOrigin(request: Request): string {
  const origin = resolveOrigin().value;
  if (origin) return origin.replace(/\/+$/, "");
  return `${request.protocol}://${request.get("host")}`;
}

export const callbackUrl = (request: Request): string => `${siteOrigin(request)}${CALLBACK_PATH}`;
export const startUrl = (request: Request): string => `${siteOrigin(request)}${START_PATH}`;
