import { Router } from "express";
import { assertValidSetupToken, installationInitialized, InstallationError } from "../admin/installation.ts";
import { requireSameOrigin } from "../security/origin.ts";
import { clientAddress, fingerprint } from "../security/identity.ts";
import { enforceBudget, reserveLease, releaseLease, rejectBudget } from "../security/abuse.ts";
import { fail, ok, readJson } from "../http/kit.ts";
import {
  CLIENT_ID_PATTERN, DEFAULT_ISSUER, SECRET_PATTERN, activeBakaId, callbackUrl,
  normalizeIssuer, sealClientSecret, settingFingerprint, startUrl, writeBakaId,
} from "../bakaid/settings.ts";
import { BakaIdError, checkClient, discover } from "../bakaid/oidc.ts";
import { createFlow } from "../bakaid/store.ts";
import { authorizeUrl, ensureBinding } from "./bakaid.ts";

export const installationRouter = Router();

installationRouter.get("/installation", (request, response) => {
  const initialized = installationInitialized();
  ok(response, {
    initialized,
    ...(initialized
      ? {}
      : {
          defaultIssuer: DEFAULT_ISSUER,
          callbackUrl: callbackUrl(request),
          startUrl: startUrl(request),
        }),
  });
});

installationRouter.post(
  "/installation",
  requireSameOrigin,
  (request, _response, next) => {
    enforceBudget("initialize", fingerprint("setup-source", clientAddress(request.headers, request.socket.remoteAddress)));
    next();
  },
  async (request, response) => {
    const identity = fingerprint("setup-source", clientAddress(request.headers, request.socket.remoteAddress));
    const body = await readJson<Record<string, unknown>>(request, { maxBytes: 4096 });
    const allowed = ["setupToken", "issuer", "clientId", "secret"];
    if (
      Object.keys(body).length !== allowed.length ||
      Object.keys(body).some((key) => !allowed.includes(key)) ||
      allowed.some((key) => typeof body[key] !== "string")
    ) {
      throw new InstallationError(400, "初始化参数不完整或包含未知字段");
    }
    assertValidSetupToken(body.setupToken);
    const issuerParsed = normalizeIssuer(body.issuer);
    if (!issuerParsed.ok) { fail(response, 400, issuerParsed.error); return; }
    const clientId = String(body.clientId ?? "").trim();
    if (!CLIENT_ID_PATTERN.test(clientId)) { fail(response, 400, "应用 ID 只能包含字母、数字、下划线和短横线"); return; }
    const secret = String(body.secret ?? "").trim();
    if (!SECRET_PATTERN.test(secret)) { fail(response, 400, "应用密钥格式不正确，请从 Baka ID 的应用里重新复制"); return; }

    const lease = reserveLease("initialize", identity, "first-admin", 2, 1);
    if (!lease) { rejectBudget(response, "initialization_busy", 1, "初始化请求正在处理中，请稍后再试"); return; }
    try {
      const redirectUri = callbackUrl(request);
      try {
        await checkClient({ issuer: issuerParsed.issuer, clientId, secret, redirectUri });
      } catch (error) {
        fail(response, 400, error instanceof BakaIdError ? error.message : "Baka ID 连接检查失败，请核对地址、应用 ID 和密钥");
        return;
      }
      const verifiedAt = new Date().toISOString();
      writeBakaId({
        enabled: true,
        issuer: issuerParsed.issuer,
        clientId,
        secretSealed: sealClientSecret(secret),
        verifiedFingerprint: settingFingerprint(issuerParsed.issuer, clientId, secret),
        verifiedAt,
        updatedAt: verifiedAt,
      });
      const active = activeBakaId();
      if (!active) { fail(response, 500, "无法启用 Baka ID 配置"); return; }
      const discovery = await discover(active.issuer);
      const binding = ensureBinding(request, response);
      const flow = createFlow({
        purpose: "setup-admin",
        binding,
        issuer: active.issuer,
        clientId: active.clientId,
        redirectUri,
        identityHash: identity,
      });
      ok(response, { url: authorizeUrl(discovery, active, flow, redirectUri) });
    } finally {
      releaseLease(lease);
    }
  },
);
