import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createMemoryStore } from "../src/store/memory.js";
import { registerClient, checkAuthorize, issueCode, token, bearerActor, OAuthError } from "../src/oauth.js";
import { createMcpHandler } from "../src/http.js";

const ch = (v) => createHash("sha256").update(v).digest("base64url");
const allowed = (e) => e === "t@example.com";

test("OAuth: реєстрація, код з PKCE, токен, оновлення, доступ до /mcp", async () => {
  const store = createMemoryStore();
  await assert.rejects(registerClient(store, { redirect_uris: ["http://evil.example/cb"] }), OAuthError);
  const c = await registerClient(store, { redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], client_name: "Claude" });
  const verifier = "v".repeat(50);
  const q = { client_id: c.client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback", response_type: "code", code_challenge: ch(verifier), code_challenge_method: "S256", state: "s1" };
  await assert.rejects(checkAuthorize(store, { ...q, redirect_uri: "https://other.example/cb" }), OAuthError);
  const a = await checkAuthorize(store, q);
  const code = await issueCode(store, { ...a, email: "t@example.com" });
  await assert.rejects(token(store, { grant_type: "authorization_code", code, code_verifier: "wrong", client_id: c.client_id, redirect_uri: q.redirect_uri }, allowed), OAuthError);
  const code2 = await issueCode(store, { ...a, email: "t@example.com" });
  const t = await token(store, { grant_type: "authorization_code", code: code2, code_verifier: verifier, client_id: c.client_id, redirect_uri: q.redirect_uri }, allowed);
  await assert.rejects(token(store, { grant_type: "authorization_code", code: code2, code_verifier: verifier, client_id: c.client_id, redirect_uri: q.redirect_uri }, allowed), OAuthError);
  assert.equal(await bearerActor(store, `Bearer ${t.access_token}`, allowed), "t@example.com");
  assert.equal(await bearerActor(store, `Bearer ${t.refresh_token}`, allowed), null);
  assert.equal(await bearerActor(store, `Bearer ${t.access_token}`, () => false), null);
  const t2 = await token(store, { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: c.client_id }, allowed);
  await assert.rejects(token(store, { grant_type: "refresh_token", refresh_token: t.refresh_token }, allowed), OAuthError);
  const codeBad = await issueCode(store, { ...a, email: "x@example.com" });
  await assert.rejects(token(store, { grant_type: "authorization_code", code: codeBad, code_verifier: verifier, client_id: c.client_id, redirect_uri: q.redirect_uri }, allowed), OAuthError);

  const h = createMcpHandler({ store, drive: null, tokens: [], allowed, resourceMetadata: () => "https://x/.well-known/oauth-protected-resource" });
  const call = (headers) => new Promise((ok) => {
    const res = { statusCode: 0, h: {}, setHeader(k, v) { this.h[k] = v; }, end(b) { ok({ status: this.statusCode, h: this.h, b: String(b) }); }, on() {} };
    h({ method: "GET", url: "/mcp", headers }, res);
  });
  const r1 = await call({});
  assert.equal(r1.status, 401);
  assert.match(r1.h["WWW-Authenticate"], /resource_metadata=/);
  assert.equal((await call({ authorization: `Bearer ${t2.access_token}` })).status, 405); // пропущено, лише метод не той
});
