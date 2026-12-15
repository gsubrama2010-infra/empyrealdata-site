// Test helpers for the Pages Functions: an in-memory D1 that understands the
// quiz-sync and sent-report statements, a fake Cache API, and a request builder.

export function fakeD1() {
  const rows = new Map(); // id -> {rev, data, updated}
  const sent = new Map(); // report id -> at
  return {
    rows,
    sent,
    prepare(sql) {
      const s = sql.replace(/\s+/g, " ").trim();
      return {
        bind(...a) {
          return {
            async first() {
              if (!s.startsWith("SELECT rev, data FROM progress")) throw new Error("unexpected first(): " + s);
              const r = rows.get(a[0]);
              return r ? { rev: r.rev, data: r.data } : null;
            },
            async run() {
              if (s.startsWith("INSERT INTO sent")) {
                if (sent.has(a[0])) return { meta: { changes: 0 } };
                sent.set(a[0], a[1]);
                return { meta: { changes: 1 } };
              }
              if (s.startsWith("DELETE FROM sent")) {
                return { meta: { changes: sent.delete(a[0]) ? 1 : 0 } };
              }
              if (s.startsWith("INSERT INTO progress")) {
                if (rows.has(a[0])) return { meta: { changes: 0 } };
                rows.set(a[0], { rev: 1, data: a[1], updated: a[2] });
                return { meta: { changes: 1 } };
              }
              if (s.startsWith("UPDATE progress")) {
                const r = rows.get(a[0]);
                if (!r || r.rev !== a[3]) return { meta: { changes: 0 } };
                rows.set(a[0], { rev: r.rev + 1, data: a[1], updated: a[2] });
                return { meta: { changes: 1 } };
              }
              throw new Error("unexpected run(): " + s);
            },
          };
        },
      };
    },
  };
}

export function fakeCaches() {
  const store = new Map();
  return {
    default: {
      async match(key) {
        const v = store.get(typeof key === "string" ? key : key.url);
        return v === undefined ? undefined : new Response(v);
      },
      async put(key, res) {
        store.set(typeof key === "string" ? key : key.url, await res.text());
      },
    },
  };
}

export const GOOD_ORIGIN = "https://gsubrama2010-infra.github.io";
export const KEY = "k".repeat(64);

export function req(method, url, { origin = GOOD_ORIGIN, key = KEY, body, ip = "1.2.3.4" } = {}) {
  const headers = { "cf-connecting-ip": ip };
  if (origin) headers.origin = origin;
  if (key) headers["x-quiz-key"] = key;
  if (body !== undefined) headers["content-type"] = "application/json";
  return new Request(url, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}
