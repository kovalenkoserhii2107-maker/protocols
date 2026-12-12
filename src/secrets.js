// Шифрування refresh token (AES-256-GCM) і підпис коротких сесій (HMAC) для сторінки підключення Диска.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const keyFrom = (b64) => {
  const k = Buffer.from(b64 || "", "base64");
  if (k.length !== 32) throw new Error("TOKEN_ENC_KEY має бути 32 байти в base64 (openssl rand -base64 32).");
  return k;
};

export function encrypt(text, keyB64) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyFrom(keyB64), iv);
  const enc = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64url")).join(".");
}

export function decrypt(blob, keyB64) {
  const [iv, tag, enc] = blob.split(".").map((x) => Buffer.from(x, "base64url"));
  const d = createDecipheriv("aes-256-gcm", keyFrom(keyB64), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}

export function sign(payload, secret, ttlSec = 1800) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlSec * 1000 })).toString("base64url");
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}

export function verify(token, secret) {
  if (!token || !secret) return null;
  const [body, mac] = token.split(".");
  const want = createHmac("sha256", secret).update(body || "").digest("base64url");
  if (!mac || mac.length !== want.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
  const data = JSON.parse(Buffer.from(body, "base64url").toString());
  return data.exp > Date.now() ? data : null;
}

export const cookie = (req, name) => (req.headers.cookie || "").split(/;\s*/).map((x) => x.split("=")).find(([k]) => k === name)?.[1];
