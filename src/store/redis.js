// Сховище індексу в Upstash Redis (безкоштовна інтеграція Vercel Marketplace).
// Кожна колекція — хеш kp:<колекція>, значення — JSON. Записи серіалізуються простим замком:
// журнал веде одна людина, тож цього досить.
import { Redis } from "@upstash/redis";

export function redisFromEnv(env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error("Не задано KV_REST_API_URL / KV_REST_API_TOKEN (підключіть Upstash Redis у Vercel).");
  return new Redis({ url, token, automaticDeserialization: false });
}

export function createRedisStore(redis = redisFromEnv(), prefix = "kp") {
  const key = (col) => `${prefix}:${col}`;
  const parse = (v) => (v == null ? null : typeof v === "string" ? JSON.parse(v) : v);
  const store = {
    async get(col, id) { const d = parse(await redis.hget(key(col), id)); return d ? { ...d, id } : null; },
    async list(col) {
      // Без automaticDeserialization Upstash повертає HGETALL як плаский масив [ключ, значення, ...],
      // а не об'єкт. Раніше це ламало кожен виклик, щойно в колекції з'являвся перший запис.
      const raw = (await redis.hgetall(key(col))) || [];
      const pairs = Array.isArray(raw) ? raw.reduce((acc, v, i) => (i % 2 ? acc[acc.length - 1].push(v) : acc.push([v]), acc), []) : Object.entries(raw);
      return pairs.map(([id, v]) => ({ ...parse(v), id }));
    },
    async put(col, id, doc) { await redis.hset(key(col), { [id]: JSON.stringify({ ...doc, id }) }); },
    async del(col, id) { await redis.hdel(key(col), id); },
    async transaction(fn) {
      const lock = `${prefix}:lock`, me = Math.random().toString(36).slice(2);
      for (let i = 0; i < 50; i++) {
        if (await redis.set(lock, me, { nx: true, px: 15000 })) {
          try { return await fn(store); }
          finally { if ((await redis.get(lock)) === me) await redis.del(lock); }
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error("Журнал зайнятий іншою зміною, спробуйте ще раз.");
    },
    // Секрети (refresh token Диска) — окремим ключем, зашифровані (див. src/secrets.js).
    async getSecret(name) { return redis.get(`${prefix}:secret:${name}`); },
    async setSecret(name, value) { await redis.set(`${prefix}:secret:${name}`, value); },
  };
  return store;
}
