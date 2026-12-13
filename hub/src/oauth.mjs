import {
  escapeHtml,
  randomToken,
  sha256Base64Url,
  timingSafeEqualStr,
} from "./crypto.mjs";

const ACCESS_TOKEN_TTL_SEC = 24 * 60 * 60; // 24 hours
const REFRESH_TOKEN_TTL_SEC = 90 * 24 * 60 * 60; // 90 days
const AUTH_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes

const DEFAULT_ALLOWED_REDIRECT_DOMAINS = ["googleusercontent.com", "google.com"];

export function isAllowedRedirectUri(uri, cfg) {
  try {
    const parsed = new URL(uri);
    if (
      cfg.allowLocalhostRedirect &&
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return true;
    }
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    const suffixes =
      cfg.allowedRedirectDomains && cfg.allowedRedirectDomains.length > 0
        ? cfg.allowedRedirectDomains
        : DEFAULT_ALLOWED_REDIRECT_DOMAINS;
    return suffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  } catch {
    return false;
  }
}

export function getProtectedResourceMetadata(origin) {
  return {
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ["header"],
    scopes_supported: ["mcp:tools"],
  };
}

export function getAuthorizationServerMetadata(origin) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
    scopes_supported: ["mcp:tools"],
  };
}

function renderConsentHtml({
  clientId,
  redirectUri,
  state,
  scope,
  codeChallenge,
  codeChallengeMethod,
  error,
  locked,
}) {
  const errBlock = error ? `<div class="err">${escapeHtml(error)}</div>` : "";
  const disabledAttr = locked ? "disabled" : "";
  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Airlock MCP - OAuth 승인</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0f172a; color: #e2e8f0; padding: 20px;
    }
    .card {
      width: 100%; max-width: 440px; background: #1e293b; border: 1px solid #334155;
      border-radius: 16px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.45);
    }
    .badge {
      display: inline-block; font-size: 11px; font-weight: 600; color: #34d399;
      background: rgba(16,185,129,0.12); border: 1px solid rgba(16,185,129,0.35);
      padding: 3px 9px; border-radius: 999px; margin-bottom: 12px;
    }
    h1 { margin: 0 0 8px; font-size: 20px; color: #f8fafc; }
    p.sub { margin: 0 0 20px; font-size: 14px; color: #94a3b8; line-height: 1.5; }
    .meta {
      background: #0f172a; border: 1px solid #334155; border-radius: 10px;
      padding: 12px 14px; margin-bottom: 18px; font-size: 12px; word-break: break-all;
    }
    .meta div { margin: 4px 0; color: #cbd5e1; }
    .meta span { color: #64748b; display: inline-block; min-width: 72px; }
    label { display: block; font-size: 13px; margin-bottom: 6px; color: #cbd5e1; }
    input[type="password"] {
      width: 100%; padding: 11px 12px; border-radius: 10px; border: 1px solid #475569;
      background: #0f172a; color: #f8fafc; font-size: 15px; margin-bottom: 16px;
    }
    .btns { display: flex; gap: 10px; }
    button {
      flex: 1; padding: 11px 14px; border-radius: 10px; border: 0; font-size: 14px;
      font-weight: 600; cursor: pointer;
    }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    button.approve { background: #3b82f6; color: white; }
    button.deny { background: #334155; color: #e2e8f0; }
    .err {
      background: #450a0a; border: 1px solid #b91c1c; color: #fecaca;
      padding: 10px 12px; border-radius: 10px; font-size: 13px; margin-bottom: 14px;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">Zero-RCE Docker Airlock</div>
    <h1>Airlock MCP 연결 승인</h1>
    <p class="sub">Docker 격리 데이터 에어락(방향·아티팩트·메시지·결과) 접근을 승인합니다. 원격 PC 명령 실행 기능은 없습니다.</p>
    ${errBlock}
    <div class="meta">
      <div><span>Client:</span> ${escapeHtml(clientId)}</div>
      <div><span>Redirect:</span> ${escapeHtml(redirectUri)}</div>
      <div><span>Scope:</span> ${escapeHtml(scope)}</div>
    </div>
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="client_id" value="${escapeHtml(clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
      <input type="hidden" name="state" value="${escapeHtml(state)}" />
      <input type="hidden" name="scope" value="${escapeHtml(scope)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(codeChallengeMethod)}" />
      <label for="pw">Owner Passphrase (OWNER_PASSWORD)</label>
      <input id="pw" name="password" type="password" required autofocus ${disabledAttr} placeholder=".env에 설정한 비밀번호" />
      <div class="btns">
        <button class="deny" type="submit" name="decision" value="deny" formnovalidate>취소</button>
        <button class="approve" type="submit" name="decision" value="approve" ${disabledAttr}>승인 및 연결</button>
      </div>
    </form>
  </div>
</body>
</html>`;
}

export function handleOAuthAuthorizeGet(url, cfg, db) {
  const guard = db.checkAuthGuard();
  const responseType = url.searchParams.get("response_type") ?? "";
  const clientId = url.searchParams.get("client_id") ?? "";
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const scope = url.searchParams.get("scope") ?? "mcp:tools";
  const codeChallenge = url.searchParams.get("code_challenge") ?? "";
  const codeChallengeMethod = url.searchParams.get("code_challenge_method") ?? "";

  if (responseType !== "code") {
    return { status: 400, contentType: "text/plain", body: "Unsupported response_type" };
  }
  if (!timingSafeEqualStr(clientId, cfg.oauthClientId)) {
    return { status: 400, contentType: "text/plain", body: "Unauthorized client_id" };
  }
  if (!isAllowedRedirectUri(redirectUri, cfg)) {
    return {
      status: 400,
      contentType: "text/plain",
      body: "Blocked redirect_uri (domain not in ALLOWED_REDIRECT_DOMAINS)",
    };
  }

  return {
    status: guard.locked ? 429 : 200,
    contentType: "text/html; charset=utf-8",
    body: renderConsentHtml({
      clientId,
      redirectUri,
      state,
      scope,
      codeChallenge,
      codeChallengeMethod,
      locked: guard.locked,
      error: guard.locked
        ? `비밀번호 실패가 누적되어 ${Math.ceil(guard.retry_after_seconds / 60)}분간 잠겼습니다.`
        : undefined,
    }),
  };
}

export function handleOAuthAuthorizePost(rawBody, cfg, db) {
  const form = new URLSearchParams(rawBody);
  const decision = form.get("decision") ?? "approve";
  const clientId = form.get("client_id") ?? "";
  const redirectUri = form.get("redirect_uri") ?? "";
  const state = form.get("state") ?? "";
  const scope = form.get("scope") ?? "mcp:tools";
  const codeChallenge = form.get("code_challenge") ?? "";
  const codeChallengeMethod = form.get("code_challenge_method") ?? "";
  const password = form.get("password") ?? "";

  if (!timingSafeEqualStr(clientId, cfg.oauthClientId) || !isAllowedRedirectUri(redirectUri, cfg)) {
    return { status: 400, contentType: "text/plain", body: "Invalid or blocked OAuth parameters" };
  }

  if (decision !== "approve") {
    const target = new URL(redirectUri);
    target.searchParams.set("error", "access_denied");
    if (state) target.searchParams.set("state", state);
    return { status: 302, location: target.toString() };
  }

  const guard = db.checkAuthGuard();
  if (guard.locked) {
    return {
      status: 429,
      contentType: "text/html; charset=utf-8",
      body: renderConsentHtml({
        clientId,
        redirectUri,
        state,
        scope,
        codeChallenge,
        codeChallengeMethod,
        locked: true,
        error: `잠금 상태입니다. ${Math.ceil(guard.retry_after_seconds / 60)}분 후 다시 시도하세요.`,
      }),
    };
  }

  if (!timingSafeEqualStr(password, cfg.ownerPassword)) {
    const fail = db.recordAuthFailure();
    return {
      status: fail.locked ? 429 : 401,
      contentType: "text/html; charset=utf-8",
      body: renderConsentHtml({
        clientId,
        redirectUri,
        state,
        scope,
        codeChallenge,
        codeChallengeMethod,
        locked: fail.locked,
        error: fail.locked
          ? `비밀번호 5회 실패로 ${Math.ceil(fail.retry_after_seconds / 60)}분간 잠겼습니다.`
          : `비밀번호가 일치하지 않습니다. (${fail.failed_count}/5)`,
      }),
    };
  }

  db.resetAuthGuard();
  const code = randomToken(32);
  db.saveAuthCode({
    code,
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: codeChallenge || null,
    code_challenge_method: codeChallengeMethod || null,
    scope,
    expires_at: Date.now() + AUTH_CODE_TTL_MS,
  });

  const target = new URL(redirectUri);
  target.searchParams.set("code", code);
  if (state) target.searchParams.set("state", state);
  return { status: 302, location: target.toString() };
}

function parseBasicAuth(header) {
  if (!header || !header.startsWith("Basic ")) return null;
  try {
    const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
    const idx = decoded.indexOf(":");
    if (idx < 0) return null;
    return {
      id: decodeURIComponent(decoded.slice(0, idx)),
      secret: decodeURIComponent(decoded.slice(idx + 1)),
    };
  } catch {
    return null;
  }
}

export function handleOAuthToken(rawBody, contentType, authHeader, cfg, db) {
  const params = new URLSearchParams();
  if ((contentType || "").includes("application/json")) {
    try {
      const json = JSON.parse(rawBody);
      for (const [k, v] of Object.entries(json)) {
        if (v != null) params.set(k, String(v));
      }
    } catch {
      return { status: 400, json: { error: "invalid_request" } };
    }
  } else {
    for (const [k, v] of new URLSearchParams(rawBody).entries()) {
      params.set(k, v);
    }
  }

  const basic = parseBasicAuth(authHeader);
  const clientId = params.get("client_id") ?? basic?.id ?? "";
  const clientSecret = params.get("client_secret") ?? basic?.secret ?? "";
  const grantType = params.get("grant_type") ?? "";

  if (
    !timingSafeEqualStr(clientId, cfg.oauthClientId) ||
    !timingSafeEqualStr(clientSecret, cfg.oauthClientSecret)
  ) {
    return { status: 401, json: { error: "invalid_client", error_description: "Invalid client credentials" } };
  }

  if (grantType === "authorization_code") {
    const code = params.get("code") ?? "";
    const redirectUri = params.get("redirect_uri") ?? "";
    const codeVerifier = params.get("code_verifier") ?? "";
    const record = db.consumeAuthCode(code);

    if (!record || Date.now() > Number(record.expires_at)) {
      return { status: 400, json: { error: "invalid_grant", error_description: "Invalid or expired code" } };
    }
    if (record.client_id !== clientId) {
      return { status: 400, json: { error: "invalid_grant", error_description: "client_id mismatch" } };
    }
    if (redirectUri && record.redirect_uri !== redirectUri) {
      return { status: 400, json: { error: "invalid_grant", error_description: "redirect_uri mismatch" } };
    }
    if (record.code_challenge) {
      if (!codeVerifier) {
        return { status: 400, json: { error: "invalid_grant", error_description: "Missing code_verifier" } };
      }
      const method = String(record.code_challenge_method || "S256").toUpperCase();
      const computed = method === "PLAIN" ? codeVerifier : sha256Base64Url(codeVerifier);
      if (!timingSafeEqualStr(computed, record.code_challenge)) {
        return { status: 400, json: { error: "invalid_grant", error_description: "PKCE mismatch" } };
      }
    }

    const accessToken = randomToken(32);
    const refreshToken = randomToken(32);
    const now = Date.now();
    db.saveToken({
      access_token: accessToken,
      refresh_token: refreshToken,
      client_id: clientId,
      scope: record.scope,
      expires_at: now + ACCESS_TOKEN_TTL_SEC * 1000,
      refresh_expires_at: now + REFRESH_TOKEN_TTL_SEC * 1000,
    });

    return {
      status: 200,
      json: {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SEC,
        refresh_token: refreshToken,
        scope: record.scope,
      },
    };
  }

  if (grantType === "refresh_token") {
    const refreshToken = params.get("refresh_token") ?? "";
    const newAccess = randomToken(32);
    const newRefresh = randomToken(32);
    const now = Date.now();
    const rotated = db.rotateRefreshToken(refreshToken, {
      access_token: newAccess,
      refresh_token: newRefresh,
      expires_at: now + ACCESS_TOKEN_TTL_SEC * 1000,
      refresh_expires_at: now + REFRESH_TOKEN_TTL_SEC * 1000,
    });
    if (!rotated || rotated.client_id !== clientId) {
      return { status: 400, json: { error: "invalid_grant", error_description: "Invalid refresh_token" } };
    }
    return {
      status: 200,
      json: {
        access_token: newAccess,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SEC,
        refresh_token: newRefresh,
        scope: rotated.scope,
      },
    };
  }

  return { status: 400, json: { error: "unsupported_grant_type" } };
}
