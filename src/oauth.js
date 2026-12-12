// OAuth 2.1 для конектора Claude (MCP authorization): ключ більше не лежить в адресі,
// тож не потрапляє в журнали запитів Vercel. Вхід — через Google, пускаються лише адреси з ALLOWED_EMAILS.
// У базі зберігаються тільки SHA-256 кодів і токенів.
import { createHash, randomBytes } from "node:crypto";

const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const b64sha = (s) => createHash("sha256").update(String(s)).digest("base64url");
const rand = () => randomBytes(32).toString("base64url");
const CODE_TTL = 5 * 60e3, ACCESS_TTL = 24 * 3600e3, REFRESH_TTL = 90 * 24 * 3600e3;

export class OAuthError extends Error {
  constructor(code, description, status = 400) { super(description); this.code = code; this.status = status; }
}

export function metadata(base) {
  return {
    authorizationServer: {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["journal"],
    },
    protectedResource: { resource: `${base}/mcp`, authorization_servers: [base], bearer_methods_supported: ["header"], scopes_supported: ["journal"] },
  };
}

const okRedirect = (u) => { try { const x = new URL(u); return x.protocol === "https:" || (x.protocol === "http:" && ["localhost", "127.0.0.1"].includes(x.hostname)); } catch { return false; } };

export async function registerClient(store, body = {}) {
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 10 || !uris.every(okRedirect)) throw new OAuthError("invalid_redirect_uri", "redirect_uris must be https");
  const client_id = "c_" + randomBytes(16).toString("hex");
  const rec = { redirect_uris: uris, client_name: String(body.client_name || "").slice(0, 100), createdAt: new Date().toISOString() };
  await store.put("oauth_clients", client_id, rec);
  return { client_id, client_id_issued_at: Math.floor(Date.now() / 1000), redirect_uris: uris, client_name: rec.client_name, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
}

export async function checkAuthorize(store, q = {}) {
  const client = q.client_id && await store.get("oauth_clients", String(q.client_id));
  if (!client) throw new OAuthError("invalid_client", "unknown client");
  if (!client.redirect_uris.includes(String(q.redirect_uri))) throw new OAuthError("invalid_request", "redirect_uri mismatch");
  if (q.response_type !== "code") throw new OAuthError("unsupported_response_type", "code only");
  if (!q.code_challenge || q.code_challenge_method !== "S256") throw new OAuthError("invalid_request", "PKCE S256 required");
  return { client_id: String(q.client_id), redirect_uri: String(q.redirect_uri), code_challenge: String(q.code_challenge), state: q.state == null ? undefined : String(q.state) };
}

export async function issueCode(store, { client_id, redirect_uri, code_challenge, email }) {
  const code = rand();
  await store.put("oauth_codes", sha(code), { client_id, redirect_uri, code_challenge, email, exp: Date.now() + CODE_TTL });
  return code;
}

async function issueTokens(store, { client_id, email }) {
  const access = rand(), refresh = rand();
  await store.put("oauth_tokens", sha(access), { type: "access", client_id, email, exp: Date.now() + ACCESS_TTL });
  await store.put("oauth_tokens", sha(refresh), { type: "refresh", client_id, email, exp: Date.now() + REFRESH_TTL });
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: "journal" };
}

export async function token(store, body = {}, allowed = () => true) {
  if (body.grant_type === "authorization_code") {
    const id = sha(body.code || "");
    const c = await store.get("oauth_codes", id);
    if (c) await store.del("oauth_codes", id);
    if (!c || c.exp < Date.now()) throw new OAuthError("invalid_grant", "code expired or unknown");
    if (c.client_id !== body.client_id || c.redirect_uri !== body.redirect_uri) throw new OAuthError("invalid_grant", "client or redirect_uri mismatch");
    if (!body.code_verifier || b64sha(body.code_verifier) !== c.code_challenge) throw new OAuthError("invalid_grant", "PKCE check failed");
    if (!allowed(c.email)) throw new OAuthError("access_denied", "account not allowed", 403);
    return issueTokens(store, c);
  }
  if (body.grant_type === "refresh_token") {
    const id = sha(body.refresh_token || "");
    const t = await store.get("oauth_tokens", id);
    if (!t || t.type !== "refresh" || t.exp < Date.now() || (body.client_id && body.client_id !== t.client_id)) throw new OAuthError("invalid_grant", "refresh token invalid");
    await store.del("oauth_tokens", id);
    if (!allowed(t.email)) throw new OAuthError("access_denied", "account not allowed", 403);
    return issueTokens(store, t);
  }
  throw new OAuthError("unsupported_grant_type", "authorization_code or refresh_token");
}

export async function bearerActor(store, header, allowed = () => true) {
  const m = /^Bearer\s+(\S+)$/i.exec(String(header || ""));
  if (!m) return null;
  const t = await store.get("oauth_tokens", sha(m[1])).catch(() => null);
  if (!t || t.type !== "access" || t.exp < Date.now() || !allowed(t.email)) return null;
  return t.email;
}
