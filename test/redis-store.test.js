// Сховище Redis проти фальшивого Upstash, що поводиться як справжній без automaticDeserialization:
// HGETALL повертає плаский масив рядків.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRedisStore } from "../src/store/redis.js";

function fakeUpstash() {
  const h = new Map(), kv = new Map();
  return {
    async hget(k, f) { return h.get(k)?.get(f) ?? null; },
    async hgetall(k) { const m = h.get(k); if (!m || !m.size) return []; return [...m].flat(); },
    async hset(k, obj) { if (!h.has(k)) h.set(k, new Map()); for (const [f, v] of Object.entries(obj)) h.get(k).set(f, v); return 1; },
    async hdel(k, f) { h.get(k)?.delete(f); return 1; },
    async set(k, v, o) { if (o?.nx && kv.has(k)) return null; kv.set(k, v); return "OK"; },
    async get(k) { return kv.get(k) ?? null; },
    async del(k) { kv.delete(k); return 1; },
  };
}

test("list працює, коли в колекції вже є записи", async () => {
  const s = createRedisStore(fakeUpstash());
  assert.deepEqual(await s.list("protocols"), []);
  await s.put("protocols", "pr_1", { number: 1 });
  await s.put("protocols", "pr_2", { number: 2 });
  const all = await s.list("protocols");
  assert.deepEqual(all.map((p) => p.number).sort(), [1, 2]);
  assert.equal((await s.get("protocols", "pr_2")).number, 2);
});

test("імпорт кількох протоколів поспіль через журнал на Redis", async () => {
  const { createJournal } = await import("../src/journal.js");
  const j = createJournal(createRedisStore(fakeUpstash()), { actor: "Тетяна" });
  for (const [n, d] of [[1, "2026-01-06"], [2, "2026-01-20"], [3, "2025-09-02"]]) {
    const p = await j.create({ date: d, number: n, origin: "imported", driveFileId: `f${n}` });
    await j.markIndexed(p.id, `f${n}`);
  }
  assert.equal((await j.list({})).length, 3);
});
