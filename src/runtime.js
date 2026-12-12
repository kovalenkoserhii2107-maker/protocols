// Спільне для функцій Vercel: сховище, Диск і секрети з env.
import { createRedisStore } from "./store/redis.js";
import { createDrive } from "./drive.js";
import { decrypt } from "./secrets.js";
import { parseTokens } from "./http.js";

let cached;
export function runtime(env = process.env) {
  if (cached) return cached;
  const store = createRedisStore();
  const drive = createDrive({
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    getRefreshToken: async () => {
      const blob = await store.getSecret("drive_refresh_token");
      return blob ? decrypt(blob, env.TOKEN_ENC_KEY) : null;
    },
  });
  cached = { store, drive, tokens: parseTokens(env.MCP_TOKENS), env };
  return cached;
}

export const baseUrl = (req) => `https://${req.headers["x-forwarded-host"] || req.headers.host}`;
