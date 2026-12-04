import { createHash, createPublicKey, verify as verifySignature, type JsonWebKey } from "node:crypto";

// 与 Baka ID 通信：读取发现文件与公钥、换取令牌、验证 id_token、读取用户信息、撤销令牌。
// 只用 Node 自带的 fetch 与 crypto，不引入第三方库。所有请求都有超时与大小上限。

const TIMEOUT_MS = 8000;
const MAX_BODY = 256 * 1024;
const DISCOVERY_TTL_MS = 60 * 60_000;
const JWKS_TTL_MS = 60 * 60_000;
const JWKS_REFETCH_GAP_MS = 60_000;
const CLOCK_SKEW_S = 60;

export class BakaIdError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "BakaIdError";
    this.code = code;
  }
}

export type Discovery = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
  jwks_uri: string;
  revocation_endpoint: string;
};

type Fetcher = typeof fetch;
let fetcher: Fetcher = (...args) => fetch(...args);
/** 测试用：替换网络请求 */
export function setFetcher(next: Fetcher | null): void {
  fetcher = next ?? ((...args) => fetch(...args));
  discoveryCache.clear();
  jwksCache.clear();
}

async function readLimited(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY) throw new BakaIdError("response_too_large", "Baka ID 返回的内容过大");
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_BODY) throw new BakaIdError("response_too_large", "Baka ID 返回的内容过大");
  return buffer.toString("utf8");
}

async function request(url: string, init: RequestInit = {}): Promise<{ status: number; json: Record<string, unknown> | null }> {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new BakaIdError("unreachable", "暂时连不上 Baka ID，请稍后再试");
  }
  const text = await readLimited(response);
  let json: Record<string, unknown> | null = null;
  try {
    const value = JSON.parse(text) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) json = value as Record<string, unknown>;
  } catch { }
  return { status: response.status, json };
}

function sameOrigin(url: unknown, issuer: string): url is string {
  if (typeof url !== "string") return false;
  try { return new URL(url).origin === new URL(issuer).origin; } catch { return false; }
}

const discoveryCache = new Map<string, { at: number; value: Discovery }>();

/** 读取发现文件：issuer 必须与设置的地址一致，各端点都必须在同一个地址下 */
export async function discover(issuer: string, fresh = false): Promise<Discovery> {
  const cached = discoveryCache.get(issuer);
  if (!fresh && cached && Date.now() - cached.at < DISCOVERY_TTL_MS) return cached.value;
  const { status, json } = await request(`${issuer}/.well-known/openid-configuration`, { headers: { accept: "application/json" } });
  if (status !== 200 || !json) throw new BakaIdError("discovery_failed", "没有读到 Baka ID 的发现文件，请确认地址填写正确");
  if (json.issuer !== issuer) throw new BakaIdError("issuer_mismatch", "发现文件里的地址与填写的不一致，请确认填写的是 Baka ID 的地址");
  const keys = ["authorization_endpoint", "token_endpoint", "userinfo_endpoint", "jwks_uri", "revocation_endpoint"] as const;
  for (const key of keys) {
    if (!sameOrigin(json[key], issuer)) throw new BakaIdError("discovery_invalid", "发现文件缺少必要的地址，或地址不在 Baka ID 之下");
  }
  const methods = json.code_challenge_methods_supported;
  if (Array.isArray(methods) && !methods.includes("S256")) throw new BakaIdError("discovery_invalid", "Baka ID 不支持所需的登录方式（S256）");
  const value = Object.fromEntries([["issuer", issuer], ...keys.map((key) => [key, json[key] as string])]) as Discovery;
  discoveryCache.set(issuer, { at: Date.now(), value });
  return value;
}

type Jwk = JsonWebKey & { kid?: string; kty?: string; use?: string; alg?: string };
const jwksCache = new Map<string, { at: number; keys: Jwk[] }>();
const jwksLastFetch = new Map<string, number>();

async function loadJwks(uri: string, force = false): Promise<Jwk[]> {
  const cached = jwksCache.get(uri);
  if (!force && cached && Date.now() - cached.at < JWKS_TTL_MS) return cached.keys;
  const last = jwksLastFetch.get(uri) ?? 0;
  if (force && cached && Date.now() - last < JWKS_REFETCH_GAP_MS) return cached.keys;
  jwksLastFetch.set(uri, Date.now());
  const { status, json } = await request(uri, { headers: { accept: "application/json" } });
  const keys = status === 200 && json && Array.isArray(json.keys) ? (json.keys as Jwk[]).filter((key) => key && key.kty === "RSA") : null;
  if (!keys || keys.length === 0) throw new BakaIdError("jwks_failed", "没有读到 Baka ID 的公钥");
  jwksCache.set(uri, { at: Date.now(), keys });
  return keys;
}

/** 检查公钥能否读到（后台「检查连接」用） */
export async function checkJwks(uri: string): Promise<number> {
  return (await loadJwks(uri, true)).length;
}

function decodePart(part: string): Record<string, unknown> {
  try {
    const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { }
  throw new BakaIdError("id_token_invalid", "Baka ID 返回的登录凭证格式不正确");
}

export type IdClaims = { sub: string; username: string; name: string; authTime: number };

/** 验证 id_token：RS256 签名（按 kid 选公钥），iss、aud、azp、exp、iat、nonce */
export async function verifyIdToken(token: string, options: { issuer: string; clientId: string; nonce: string; jwksUri: string }): Promise<IdClaims> {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 3 || token.length > 16_384) throw new BakaIdError("id_token_invalid", "Baka ID 返回的登录凭证格式不正确");
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = decodePart(headerPart);
  if (header.alg !== "RS256") throw new BakaIdError("id_token_invalid", "登录凭证的签名方式不受支持");
  const kid = typeof header.kid === "string" ? header.kid : "";
  const pick = (keys: Jwk[]) => keys.find((key) => (kid ? key.kid === kid : true) && (!key.use || key.use === "sig") && (!key.alg || key.alg === "RS256"));
  let jwk = pick(await loadJwks(options.jwksUri));
  if (!jwk) jwk = pick(await loadJwks(options.jwksUri, true));
  if (!jwk) throw new BakaIdError("id_token_key", "找不到验证登录凭证的公钥");
  let valid = false;
  try {
    const key = createPublicKey({ key: jwk, format: "jwk" });
    valid = verifySignature("RSA-SHA256", Buffer.from(`${headerPart}.${payloadPart}`), key, Buffer.from(signaturePart, "base64url"));
  } catch { valid = false; }
  if (!valid) throw new BakaIdError("id_token_signature", "登录凭证的签名不正确");
  const claims = decodePart(payloadPart);
  const now = Math.floor(Date.now() / 1000);
  if (claims.iss !== options.issuer) throw new BakaIdError("id_token_claims", "登录凭证不是这个 Baka ID 签发的");
  const aud = claims.aud;
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (!audiences.includes(options.clientId)) throw new BakaIdError("id_token_claims", "登录凭证不是发给本站的");
  if (audiences.length > 1 && claims.azp !== options.clientId) throw new BakaIdError("id_token_claims", "登录凭证不是发给本站的");
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_S < now) throw new BakaIdError("id_token_expired", "登录凭证已过期，请重新登录");
  if (typeof claims.iat === "number" && claims.iat - CLOCK_SKEW_S > now) throw new BakaIdError("id_token_claims", "登录凭证的时间不正确");
  if (claims.nonce !== options.nonce) throw new BakaIdError("id_token_nonce", "登录凭证与这次登录不对应，请重新登录");
  const sub = typeof claims.sub === "string" ? claims.sub : "";
  if (!/^[A-Za-z0-9._-]{1,255}$/.test(sub)) throw new BakaIdError("id_token_claims", "登录凭证缺少账号标识");
  return {
    sub,
    username: cleanText(claims.preferred_username, 64),
    name: cleanText(claims.name, 80),
    authTime: typeof claims.auth_time === "number" ? claims.auth_time : 0,
  };
}

/** 显示用的文字：去掉控制字符并截断；输出时一律当普通文字 */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return [...value.replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, "").trim()].slice(0, max).join("");
}

function basicAuth(clientId: string, secret: string): string {
  return `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(secret)}`).toString("base64")}`;
}

export type TokenResult = { accessToken: string; idToken: string; scope: string };

/** 用授权码换取令牌（密钥放在 Authorization 请求头里） */
export async function exchangeCode(discovery: Discovery, options: { clientId: string; secret: string; code: string; verifier: string; redirectUri: string }): Promise<TokenResult> {
  const { status, json } = await request(discovery.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", authorization: basicAuth(options.clientId, options.secret) },
    body: new URLSearchParams({ grant_type: "authorization_code", code: options.code, redirect_uri: options.redirectUri, code_verifier: options.verifier }).toString(),
  });
  if (status !== 200 || !json) {
    const error = typeof json?.error === "string" ? json.error : "";
    if (error === "invalid_client") throw new BakaIdError("invalid_client", "Baka ID 不认这个应用 ID 或密钥，请管理员检查设置");
    if (error === "invalid_grant") throw new BakaIdError("invalid_grant", "这次登录已过期或已经用过，请重新登录");
    throw new BakaIdError("token_failed", "从 Baka ID 换取登录凭证失败，请稍后再试");
  }
  const accessToken = typeof json.access_token === "string" ? json.access_token : "";
  const idToken = typeof json.id_token === "string" ? json.id_token : "";
  if (!accessToken || !idToken) throw new BakaIdError("token_failed", "Baka ID 没有返回登录凭证，请确认应用获取的信息里包含账号标识（openid）");
  return { accessToken, idToken, scope: typeof json.scope === "string" ? json.scope : "" };
}

/** 读取用户名与显示名称；读不到时不影响登录 */
export async function readUserinfo(discovery: Discovery, accessToken: string, sub: string): Promise<{ username: string; name: string }> {
  try {
    const { status, json } = await request(discovery.userinfo_endpoint, { headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" } });
    if (status !== 200 || !json || json.sub !== sub) return { username: "", name: "" };
    return { username: cleanText(json.preferred_username, 64), name: cleanText(json.name, 80) };
  } catch { return { username: "", name: "" }; }
}

/** 用完就撤销访问令牌：本站不需要之后继续读取 Baka ID 的信息 */
export async function revokeToken(discovery: Discovery, options: { clientId: string; secret: string; token: string }): Promise<void> {
  try {
    await request(discovery.revocation_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: basicAuth(options.clientId, options.secret) },
      body: new URLSearchParams({ token: options.token, token_type_hint: "access_token" }).toString(),
    });
  } catch { }
}

/**
 * 后台「检查连接」：发现文件、公钥，再用一个不存在的授权码请求令牌接口，
 * 只看应用 ID 与密钥是否被认可（invalid_grant 表示认可，invalid_client 表示不对），不会产生任何登录。
 */
export async function checkClient(options: { issuer: string; clientId: string; secret: string; redirectUri: string }): Promise<{ keys: number }> {
  const discovery = await discover(options.issuer, true);
  const keys = await checkJwks(discovery.jwks_uri);
  const { status, json } = await request(discovery.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", authorization: basicAuth(options.clientId, options.secret) },
    body: new URLSearchParams({ grant_type: "authorization_code", code: "bakamail-connection-check", redirect_uri: options.redirectUri, code_verifier: "x".repeat(43) }).toString(),
  });
  const error = typeof json?.error === "string" ? json.error : "";
  if (error === "invalid_client" || status === 401) throw new BakaIdError("invalid_client", "Baka ID 不认这个应用 ID 或密钥，请核对后重新填写");
  if (status === 429) throw new BakaIdError("rate_limited", "Baka ID 暂时限制了请求，请稍后再试");
  if (error !== "invalid_grant" && error !== "invalid_request") throw new BakaIdError("token_failed", "Baka ID 的令牌接口返回了意外的结果，请稍后再试");
  return { keys };
}

export function pkcePair(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}
