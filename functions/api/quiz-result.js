// POST /api/quiz-result: a practice quiz page reports a finished attempt,
// and the result is emailed through Resend.
//
// Needs on the Cloudflare Pages project:
//   RESEND_API_KEY   sending key for the verified empyrealdata.com domain (already used by /api/contact)
//   QUIZ_RESULTS_TO  the address that receives the results (kept out of this public repo)
//
// The receiving address is fixed on the server, so this can't be used to email anyone else.

const FROM = "Practice quiz <quiz@empyrealdata.com>";
const ALLOWED_ORIGINS = ["https://gsubrama2010-infra.github.io"];
const MAX_BODY = 60000; // bytes
const MAX_PER_HOUR = 30; // per IP, best effort

export function onRequestOptions({ request }) {
  const origin = request.headers.get("origin");
  if (!ALLOWED_ORIGINS.includes(origin)) return new Response(null, { status: 403 });
  return new Response(null, {
    status: 204,
    headers: {
      ...cors(origin),
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
    },
  });
}

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get("origin");
  if (!ALLOWED_ORIGINS.includes(origin)) return json({ ok: false, error: "forbidden" }, 403);
  const reply = (body, status) => json(body, status, cors(origin));

  const raw = await request.text();
  if (raw.length > MAX_BODY) return reply({ ok: false, error: "too_large" }, 413);

  let p;
  try {
    p = clean(JSON.parse(raw));
  } catch (err) {
    return reply({ ok: false, error: "bad_request", detail: String(err.message || err) }, 400);
  }

  if (!env.RESEND_API_KEY || !env.QUIZ_RESULTS_TO) return reply({ ok: false, error: "not_configured" }, 500);

  if (await overLimit(request)) return reply({ ok: false, error: "rate_limited" }, 429);

  const { subject, text, html } = render(p);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [env.QUIZ_RESULTS_TO], subject, text, html }),
  });
  if (!res.ok) {
    console.log("Resend error", res.status, await res.text());
    return reply({ ok: false, error: "send_failed" }, 502);
  }
  return reply({ ok: true });
}

/* ---------- checking the report ---------- */

function str(v, max, name) {
  if (typeof v !== "string") throw new Error(`${name} must be text`);
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
  if (s.length > max) throw new Error(`${name} is too long`);
  return s;
}
function int(v, min, max, name) {
  if (!Number.isInteger(v) || v < min || v > max) throw new Error(`${name} is out of range`);
  return v;
}
function time(v, name) {
  return int(v, 0, 8.64e15, name);
}
function grade(v) {
  if (!["A", "B", "C", "D", "F"].includes(v)) throw new Error("grade is not A-F");
  return v;
}

function clean(d) {
  if (!d || typeof d !== "object") throw new Error("not an object");
  const a = d.attempt || {};
  const attempt = {
    n: int(a.n, 1, 100000, "attempt.n"),
    score: int(a.score, 0, 1000, "attempt.score"),
    total: int(a.total, 1, 1000, "attempt.total"),
    pct: int(a.pct, 0, 100, "attempt.pct"),
    g: grade(a.g),
    label: str(a.label, 60, "attempt.label"),
    skipped: int(a.skipped, 0, 1000, "attempt.skipped"),
    activeMs: time(a.activeMs, "attempt.activeMs"),
    wallMs: time(a.wallMs, "attempt.wallMs"),
    startedAt: time(a.startedAt, "attempt.startedAt"),
    finishedAt: time(a.finishedAt, "attempt.finishedAt"),
  };
  const topics = [];
  if (!Array.isArray(d.topics) || d.topics.length > 30) throw new Error("topics must be a short list");
  for (const t of d.topics) {
    topics.push({ name: str(t.name, 60, "topic.name"), right: int(t.right, 0, 1000, "topic.right"), total: int(t.total, 0, 1000, "topic.total") });
  }
  const missed = [];
  if (!Array.isArray(d.missed) || d.missed.length > 200) throw new Error("missed must be a list");
  for (const m of d.missed) {
    missed.push({
      topic: str(m.topic, 60, "missed.topic"),
      q: str(m.q, 800, "missed.q"),
      picked: m.picked == null ? "" : str(m.picked, 500, "missed.picked"),
      right: str(m.right, 500, "missed.right"),
    });
  }
  const history = [];
  if (!Array.isArray(d.history) || d.history.length > 1000) throw new Error("history must be a list");
  for (const h of d.history) {
    history.push({
      n: int(h.n, 1, 100000, "history.n"),
      at: time(h.at, "history.at"),
      score: int(h.score, 0, 1000, "history.score"),
      total: int(h.total, 1, 1000, "history.total"),
      pct: int(h.pct, 0, 100, "history.pct"),
      g: grade(h.g),
      activeMs: time(h.activeMs, "history.activeMs"),
    });
  }
  return { quiz: str(d.quiz, 100, "quiz") || "Practice quiz", attempt, topics, missed, history };
}

/* ---------- the email ---------- */

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function dur(ms) {
  const m = Math.round(ms / 60000);
  if (m < 1) return "under 1 min";
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}
function when(ms) {
  return new Date(ms).toLocaleString("en-CA", { timeZone: "America/Toronto", dateStyle: "medium", timeStyle: "short" });
}

function render(p) {
  const a = p.attempt;
  const totalActive = p.history.reduce((s, h) => s + h.activeMs, 0);
  const subject = `${p.quiz}: attempt ${a.n}, ${a.score}/${a.total} (${a.pct}%), grade ${a.g}`;

  const lines = [
    `${p.quiz}: attempt ${a.n} finished`,
    "",
    `Grade: ${a.g} (${a.label})`,
    `Score: ${a.score} of ${a.total} right (${a.pct}%)${a.skipped ? `, ${a.skipped} not answered` : ""}`,
    `Time spent: ${dur(a.activeMs)} active on the page (${dur(a.wallMs)} from start to finish)`,
    `Started ${when(a.startedAt)}, finished ${when(a.finishedAt)} (Toronto time)`,
    "",
    "By topic:",
    ...p.topics.map((t) => `  ${t.name}: ${t.right}/${t.total}`),
    "",
    `All attempts (${p.history.length}), ${dur(totalActive)} active in total:`,
    ...p.history.map((h) => `  #${h.n}  ${when(h.at)}  ${h.score}/${h.total} (${h.pct}%)  grade ${h.g}  ${dur(h.activeMs)}`),
    "",
    p.missed.length ? `Missed questions (${p.missed.length}):` : "No missed questions.",
  ];
  p.missed.forEach((m, i) => {
    lines.push("", `${i + 1}. [${m.topic}] ${m.q}`, `   Picked: ${m.picked || "(not answered)"}`, `   Right answer: ${m.right}`);
  });
  const text = lines.join("\n");

  const td = 'style="padding:4px 10px;border-bottom:1px solid #e3e6ea;text-align:left"';
  const html = `<div style="font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#1b1f24;max-width:680px">
<h2 style="margin:0 0 4px">${esc(p.quiz)}: attempt ${a.n}</h2>
<p style="margin:0 0 12px;font-size:18px"><b>Grade ${esc(a.g)}</b> (${esc(a.label)}): ${a.score} of ${a.total} right (${a.pct}%)${a.skipped ? `, ${a.skipped} not answered` : ""}</p>
<p style="margin:0 0 16px">Time spent: <b>${esc(dur(a.activeMs))}</b> active on the page (${esc(dur(a.wallMs))} from start to finish)<br>
Started ${esc(when(a.startedAt))}, finished ${esc(when(a.finishedAt))} (Toronto time)</p>
<h3 style="margin:16px 0 6px">By topic</h3>
<table style="border-collapse:collapse">${p.topics
    .map((t) => `<tr><td ${td}>${esc(t.name)}</td><td ${td}><b style="color:${t.total && t.right / t.total < 0.6 ? "#c62828" : "#1b1f24"}">${t.right}/${t.total}</b></td></tr>`)
    .join("")}</table>
<h3 style="margin:16px 0 6px">All attempts (${p.history.length}), ${esc(dur(totalActive))} active in total</h3>
<table style="border-collapse:collapse"><tr><th ${td}>#</th><th ${td}>Finished</th><th ${td}>Score</th><th ${td}>Grade</th><th ${td}>Time</th></tr>${p.history
    .map((h) => `<tr><td ${td}>${h.n}</td><td ${td}>${esc(when(h.at))}</td><td ${td}>${h.score}/${h.total} (${h.pct}%)</td><td ${td}>${esc(h.g)}</td><td ${td}>${esc(dur(h.activeMs))}</td></tr>`)
    .join("")}</table>
<h3 style="margin:16px 0 6px">${p.missed.length ? `Missed questions (${p.missed.length})` : "No missed questions"}</h3>
${p.missed
    .map(
      (m, i) => `<div style="margin:0 0 12px"><div><b>${i + 1}.</b> <span style="color:#5d6670">[${esc(m.topic)}]</span> ${esc(m.q)}</div>
<div style="color:#c62828">Picked: ${esc(m.picked || "(not answered)")}</div><div style="color:#1a7f37">Right answer: ${esc(m.right)}</div></div>`
    )
    .join("")}
</div>`;
  return { subject, text, html };
}

/* ---------- helpers ---------- */

async function overLimit(request) {
  try {
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    const hour = Math.floor(Date.now() / 3600000);
    const key = new Request(`https://rate-limit.invalid/quiz-result/${encodeURIComponent(ip)}/${hour}`);
    const cache = caches.default;
    const hit = await cache.match(key);
    const count = hit ? Number(await hit.text()) || 0 : 0;
    if (count >= MAX_PER_HOUR) return true;
    await cache.put(key, new Response(String(count + 1), { headers: { "Cache-Control": "max-age=3600" } }));
    return false;
  } catch {
    return false; // never block a real report because the counter failed
  }
}

function cors(origin) {
  return { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
}

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });
}
