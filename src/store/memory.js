// Сховище в пам'яті: для локального запуску і тестів.
// Той самий інтерфейс, що й store/redis.js.
const clone = (v) => (v === undefined ? undefined : structuredClone(v));

export function createMemoryStore(seed = {}) {
  const data = new Map(); // collection -> Map(id -> doc)
  for (const [col, docs] of Object.entries(seed)) {
    data.set(col, new Map(Object.entries(docs).map(([id, d]) => [id, clone(d)])));
  }
  const colMap = (col) => {
    if (!data.has(col)) data.set(col, new Map());
    return data.get(col);
  };
  const api = {
    async get(col, id) { return clone(colMap(col).get(id)) ?? null; },
    async list(col) {
      return [...colMap(col).entries()].map(([id, d]) => ({ ...clone(d), id }));
    },
    async put(col, id, doc) { colMap(col).set(id, clone({ ...doc, id })); },
    async del(col, id) { colMap(col).delete(id); },
  };
  // Послідовне виконання замість справжніх транзакцій: для одного користувача досить.
  let chain = Promise.resolve();
  api.transaction = (fn) => {
    const run = chain.then(() => fn(api));
    chain = run.catch(() => {});
    return run;
  };
  return api;
}
