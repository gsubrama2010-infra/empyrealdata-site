// /api/quiz-sync: keeps a practice quiz's progress so it can be continued on
// any device.
//
//   GET  ?id=<64 hex>        -> {ok, rev, data}   (rev 0 and data null if nothing is stored)
//   POST {id, rev, data}     -> {ok, rev}         stores data only if the stored rev still equals rev
//                               409 {ok:false, rev, data} with the current copy otherwise
//
// The id and the data are made in the browser from the quiz page's password:
// data is encrypted there, so this endpoint only ever stores scrambled text.
//
// Needs on the Cloudflare Pages project:
//   QUIZ_DB   D1 database binding (schema/quiz-sync.sql)
//   QUIZ_KEY  secret shared with the quiz pages (X-Quiz-Key header)

import { originOk, cors, json, keyOk, overLimit } from "../../lib/quiz-common.js";

const ID_RE = /^[0-9a-f]{64}$/;
const DATA_RE = /^v1\.[01]\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/;
const MAX_DATA = 200000; // characters
const MAX_WRITES_PER_HOUR = 600; // per IP, best effort

// Origin, configuration and key checks shared by GET and POST.
function gate(request, env) {
  const origin = request.headers.get("origin");
  if (!originOk(origin)) return { error: json({ ok: false, error: "forbidden" }, 403) };
  const reply = (body, status) => json(body, status, cors(origin));
  if (!env.QUIZ_DB || !env.QUIZ_KEY) return { error: reply({ ok: false, error: "not_configured" }, 500) };
  if (!keyOk(request, env)) return { error: reply({ ok: false, error: "unauthorized" }, 401) };
  return { reply };
}

async function current(db, id) {
  const row = await db.prepare("SELECT rev, data FROM progress WHERE id = ?1").bind(id).first();
  return row ? { rev: row.rev, data: row.data } : { rev: 0, data: null };
}

export function onRequestOptions({ request }) {
  const origin = request.headers.get("origin");
  if (!originOk(origin)) return new Response(null, { status: 403 });
  return new Response(null, {
    status: 204,
    headers: {
      ...cors(origin),
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Quiz-Key",
      "Access-Control-Max-Age": "86400",
    },
  });
}

export async function onRequestGet({ request, env }) {
  const { error, reply } = gate(request, env);
  if (error) return error;
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!ID_RE.test(id)) return reply({ ok: false, error: "bad_id" }, 400);
  const cur = await current(env.QUIZ_DB, id);
  return reply({ ok: true, rev: cur.rev, data: cur.data }, 200);
}

export async function onRequestPost({ request, env }) {
  const { error, reply } = gate(request, env);
  if (error) return error;

  const raw = await request.text();
  if (raw.length > MAX_DATA + 1000) return reply({ ok: false, error: "too_large" }, 400);
  let p;
  try {
    p = JSON.parse(raw);
  } catch {
    return reply({ ok: false, error: "bad_json" }, 400);
  }
  const { id, rev, data } = p || {};
  if (typeof id !== "string" || !ID_RE.test(id)) return reply({ ok: false, error: "bad_id" }, 400);
  if (!Number.isInteger(rev) || rev < 0 || rev > 1e9) return reply({ ok: false, error: "bad_rev" }, 400);
  if (typeof data !== "string" || data.length > MAX_DATA || !DATA_RE.test(data)) {
    return reply({ ok: false, error: "bad_data" }, 400);
  }

  if (await overLimit(request, "quiz-sync", MAX_WRITES_PER_HOUR)) return reply({ ok: false, error: "rate_limited" }, 429);

  const db = env.QUIZ_DB;
  const now = Date.now();
  const res =
    rev === 0
      ? await db
          .prepare("INSERT INTO progress (id, rev, data, updated) VALUES (?1, 1, ?2, ?3) ON CONFLICT(id) DO NOTHING")
          .bind(id, data, now)
          .run()
      : await db
          .prepare("UPDATE progress SET rev = rev + 1, data = ?2, updated = ?3 WHERE id = ?1 AND rev = ?4")
          .bind(id, data, now, rev)
          .run();

  if (res.meta && res.meta.changes === 1) return reply({ ok: true, rev: rev + 1 }, 200);
  const cur = await current(db, id);
  return reply({ ok: false, rev: cur.rev, data: cur.data }, 409);
}
