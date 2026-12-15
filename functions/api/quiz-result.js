// POST /api/quiz-result: a practice quiz page reports a finished attempt or a
// practice session, and the report is emailed through Resend.
//
// Needs on the Cloudflare Pages project:
//   RESEND_API_KEY   sending key for the verified empyrealdata.com domain (already used by /api/contact)
//   QUIZ_RESULTS_TO  who receives the reports: one address, or several separated by commas
//                    (kept out of this public repo). Each gets their own copy.
//   QUIZ_KEY         secret shared with the quiz pages (X-Quiz-Key header)
//
// The receiving addresses are fixed on the server, so this can't be used to email anyone else.

import { originOk, cors, json, keyOk, overLimit } from "../../lib/quiz-common.js";

const FROM = "Practice quiz <quiz@empyrealdata.com>";
const MAX_BODY = 60000; // bytes
const MAX_PER_HOUR = 30; // reports per IP, best effort
const JUNK_NOTE = 'If this email was in your Junk folder, please mark it "Not junk" so the next update reaches your inbox.';

export function recipients(env) {
  return String(env.QUIZ_RESULTS_TO || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function onRequestOptions({ request }) {
  const origin = request.headers.get("origin");
  if (!originOk(origin)) return new Response(null, { status: 403 });
  return new Response(null, {
    status: 204,
    headers: {
      ...cors(origin),
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Quiz-Key",
      "Access-Control-Max-Age": "86400",
    },
  });
}

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get("origin");
  if (!originOk(origin)) return json({ ok: false, error: "forbidden" }, 403);
  const reply = (body, status) => json(body, status, cors(origin));

  const to = recipients(env);
  if (!env.RESEND_API_KEY || !env.QUIZ_KEY || !to.length) return reply({ ok: false, error: "not_configured" }, 500);
  if (!keyOk(request, env)) return reply({ ok: false, error: "unauthorized" }, 401);

  const raw = await request.text();
  if (raw.length > MAX_BODY) return reply({ ok: false, error: "too_large" }, 413);

  let p;
  try {
    p = clean(JSON.parse(raw));
  } catch (err) {
    return reply({ ok: false, error: "bad_request", detail: String(err.message || err) }, 400);
  }

  if (await overLimit(request, "quiz-result", MAX_PER_HOUR)) return reply({ ok: false, error: "rate_limited" }, 429);

  // A report id seen before was already emailed (a page can send the same report twice when it
  // closes before the reply arrives). Without the database, or if it fails, the email still goes.
  const db = p.rid && env.QUIZ_DB ? env.QUIZ_DB : null;
  let claimed = false;
  if (db) {
    try {
      const r = await db.prepare("INSERT INTO sent (id, at) VALUES (?1, ?2) ON CONFLICT(id) DO NOTHING").bind(p.rid, Date.now()).run();
      if (!r.meta || r.meta.changes === 0) return reply({ ok: true, duplicate: true });
      claimed = true;
    } catch (err) {
      console.log("sent table error", String(err && err.message || err));
    }
  }

  const { subject, text, html } = render(p, Date.now());
  const res = await fetch("https://api.resend.com/emails/batch", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(to.map((addr) => ({ from: FROM, to: [addr], subject, text, html }))),
  });
  if (!res.ok) {
    console.log("Resend error", res.status, await res.text());
    if (claimed) {
      try { await db.prepare("DELETE FROM sent WHERE id = ?1").bind(p.rid).run(); } catch (err) {}
    }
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
function list(v, max, name) {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > max) throw new Error(`${name} must be a list`);
  return v;
}

export function clean(d) {
  if (!d || typeof d !== "object") throw new Error("not an object");
  const kind = d.kind == null ? "attempt" : d.kind;
  if (kind !== "attempt" && kind !== "session") throw new Error("kind must be attempt or session");
  const subject = d.subject == null ? "" : str(d.subject, 60, "subject");
  const rid = d.rid == null ? "" : str(d.rid, 100, "rid");
  if (rid && !/^[A-Za-z0-9:._-]+$/.test(rid)) throw new Error("rid has characters that are not allowed");

  let attempt = null;
  if (kind === "attempt") {
    const a = d.attempt || {};
    attempt = {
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
  }

  let session = null;
  if (kind === "session") {
    const s = d.session || {};
    session = {
      answered: int(s.answered, 0, 100000, "session.answered"),
      right: int(s.right, 0, 100000, "session.right"),
      activeMs: time(s.activeMs, "session.activeMs"),
      attemptN: int(s.attemptN, 0, 100000, "session.attemptN"),
      attemptAnswered: int(s.attemptAnswered, 0, 1000, "session.attemptAnswered"),
      attemptTotal: int(s.attemptTotal, 0, 1000, "session.attemptTotal"),
    };
  }

  let progress = null;
  if (d.progress != null) {
    const g = d.progress;
    if (typeof g !== "object") throw new Error("progress must be an object");
    progress = {
      activeMs: time(g.activeMs, "progress.activeMs"),
      answered: int(g.answered, 0, 1000000, "progress.answered"),
      right: int(g.right, 0, 1000000, "progress.right"),
      attempts: int(g.attempts, 0, 100000, "progress.attempts"),
      bestPct: int(g.bestPct, 0, 100, "progress.bestPct"),
      bestG: g.bestG === "" ? "" : grade(g.bestG),
      mastered: int(g.mastered, 0, 10000, "progress.mastered"),
      totalQ: int(g.totalQ, 0, 10000, "progress.totalQ"),
      streak: int(g.streak, 0, 100000, "progress.streak"),
      days: int(g.days, 0, 100000, "progress.days"),
      lastAt: time(g.lastAt, "progress.lastAt"),
    };
  }

  const topics = list(d.topics, 30, "topics").map((t) => ({
    name: str(t.name, 60, "topic.name"),
    right: int(t.right, 0, 1000, "topic.right"),
    total: int(t.total, 0, 1000, "topic.total"),
  }));
  const missed = list(d.missed, 200, "missed").map((m) => ({
    topic: str(m.topic, 60, "missed.topic"),
    q: str(m.q, 800, "missed.q"),
    picked: m.picked == null ? "" : str(m.picked, 500, "missed.picked"),
    right: str(m.right, 500, "missed.right"),
  }));
  const history = list(d.history, 1000, "history").map((h) => ({
    n: int(h.n, 1, 100000, "history.n"),
    at: time(h.at, "history.at"),
    score: int(h.score, 0, 1000, "history.score"),
    total: int(h.total, 1, 1000, "history.total"),
    pct: int(h.pct, 0, 100, "history.pct"),
    g: grade(h.g),
    activeMs: time(h.activeMs, "history.activeMs"),
  }));
  return { quiz: str(d.quiz, 100, "quiz") || "Practice quiz", kind, subject, rid, attempt, session, progress, topics, missed, history };
}

/* ---------- the email ---------- */

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pctOf = (r, n) => (n ? Math.round((100 * r) / n) : 0);

function dur(ms) {
  const m = Math.round(ms / 60000);
  if (m < 1) return "under 1 min";
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}
function when(ms) {
  return new Date(ms).toLocaleString("en-CA", { timeZone: "America/Toronto", dateStyle: "medium", timeStyle: "short" });
}
function day(ms) {
  return new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Toronto", dateStyle: "medium" });
}

// The progress block as label/value pairs, shared by the text and HTML versions.
function progressRows(g) {
  const rows = [
    ["Time practised", dur(g.activeMs)],
    ["Questions answered", `${g.answered} (${pctOf(g.right, g.answered)}% right)`],
    ["Attempts finished", g.attempts ? `${g.attempts} (best ${g.bestPct}%, grade ${g.bestG})` : "0"],
    ["Questions mastered", `${g.mastered} of ${g.totalQ}`],
    ["Streak", `${g.streak ? `${g.streak} ${g.streak === 1 ? "day" : "days"} in a row` : "none right now"} (${g.days} ${g.days === 1 ? "day" : "days"} practised)`],
  ];
  if (g.lastAt) rows.push(["Last practised", when(g.lastAt)]);
  return rows;
}

export function render(p, now) {
  const a = p.attempt;
  const s = p.session;
  const totalActive = p.history.reduce((t, h) => t + h.activeMs, 0);
  const what = a ? `${p.quiz}: attempt ${a.n} finished` : `${p.quiz}: practice session`;
  const subject = p.subject
    ? `${p.subject} as of ${day(now)}`
    : a
      ? `${p.quiz}: attempt ${a.n}, ${a.score}/${a.total} (${a.pct}%), grade ${a.g}`
      : `${p.quiz}: practice session, ${s.answered} answered`;
  const heading = p.subject ? subject : what;

  /* text */
  const lines = [JUNK_NOTE, "", heading];
  if (p.subject) lines.push(what);
  if (p.progress) {
    lines.push("", "Progress so far:", ...progressRows(p.progress).map(([k, v]) => `  ${k}: ${v}`));
  }
  lines.push("");
  if (s) {
    lines.push(
      `This session: ${s.answered} questions answered, ${s.right} right (${pctOf(s.right, s.answered)}%), ${dur(s.activeMs)} active`,
      s.attemptN ? `Attempt ${s.attemptN} in progress: ${s.attemptAnswered} of ${s.attemptTotal} answered` : ""
    );
  } else {
    lines.push(
      `Grade: ${a.g} (${a.label})`,
      `Score: ${a.score} of ${a.total} right (${a.pct}%)${a.skipped ? `, ${a.skipped} not answered` : ""}`,
      `Time spent: ${dur(a.activeMs)} active on the page (${dur(a.wallMs)} from start to finish)`,
      `Started ${when(a.startedAt)}, finished ${when(a.finishedAt)} (Toronto time)`
    );
    if (p.topics.length) lines.push("", "By topic:", ...p.topics.map((t) => `  ${t.name}: ${t.right}/${t.total}`));
  }
  if (p.history.length) {
    lines.push(
      "",
      `All attempts (${p.history.length}), ${dur(totalActive)} active in total:`,
      ...p.history.map((h) => `  #${h.n}  ${when(h.at)}  ${h.score}/${h.total} (${h.pct}%)  grade ${h.g}  ${dur(h.activeMs)}`)
    );
  }
  const missedTitle = s ? `Missed this session (${p.missed.length}):` : `Missed questions (${p.missed.length}):`;
  lines.push("", p.missed.length ? missedTitle : s ? "Nothing missed this session." : "No missed questions.");
  p.missed.forEach((m, i) => {
    lines.push("", `${i + 1}. [${m.topic}] ${m.q}`, `   Picked: ${m.picked || "(not answered)"}`, `   Right answer: ${m.right}`);
  });
  const text = lines.join("\n");

  /* html */
  const td = 'style="padding:4px 10px;border-bottom:1px solid #e3e6ea;text-align:left"';
  const h3 = (t) => `<h3 style="margin:16px 0 6px">${t}</h3>`;
  let body = `<p style="margin:0 0 14px;padding:8px 12px;background:#fff4d6;border-radius:6px;font-size:14px">${esc(JUNK_NOTE)}</p>
<h2 style="margin:0 0 4px">${esc(heading)}</h2>`;
  if (p.subject) body += `<p style="margin:0 0 8px;color:#5d6670">${esc(what)}</p>`;
  if (p.progress) {
    body += h3("Progress so far") + `<table style="border-collapse:collapse">${progressRows(p.progress)
      .map(([k, v]) => `<tr><td ${td}>${esc(k)}</td><td ${td}><b>${esc(v)}</b></td></tr>`)
      .join("")}</table>`;
  }
  if (s) {
    body += h3("This session") + `<p style="margin:0">${s.answered} questions answered, ${s.right} right (${pctOf(s.right, s.answered)}%), <b>${esc(dur(s.activeMs))}</b> active${
      s.attemptN ? `<br>Attempt ${s.attemptN} in progress: ${s.attemptAnswered} of ${s.attemptTotal} answered` : ""
    }</p>`;
  } else {
    body += `<p style="margin:12px 0;font-size:18px"><b>Grade ${esc(a.g)}</b> (${esc(a.label)}): ${a.score} of ${a.total} right (${a.pct}%)${a.skipped ? `, ${a.skipped} not answered` : ""}</p>
<p style="margin:0 0 16px">Time spent: <b>${esc(dur(a.activeMs))}</b> active on the page (${esc(dur(a.wallMs))} from start to finish)<br>
Started ${esc(when(a.startedAt))}, finished ${esc(when(a.finishedAt))} (Toronto time)</p>`;
    if (p.topics.length) {
      body += h3("By topic") + `<table style="border-collapse:collapse">${p.topics
        .map((t) => `<tr><td ${td}>${esc(t.name)}</td><td ${td}><b style="color:${t.total && t.right / t.total < 0.6 ? "#c62828" : "#1b1f24"}">${t.right}/${t.total}</b></td></tr>`)
        .join("")}</table>`;
    }
  }
  if (p.history.length) {
    body += h3(`All attempts (${p.history.length}), ${esc(dur(totalActive))} active in total`) +
      `<table style="border-collapse:collapse"><tr><th ${td}>#</th><th ${td}>Finished</th><th ${td}>Score</th><th ${td}>Grade</th><th ${td}>Time</th></tr>${p.history
        .map((h) => `<tr><td ${td}>${h.n}</td><td ${td}>${esc(when(h.at))}</td><td ${td}>${h.score}/${h.total} (${h.pct}%)</td><td ${td}>${esc(h.g)}</td><td ${td}>${esc(dur(h.activeMs))}</td></tr>`)
        .join("")}</table>`;
  }
  body += h3(p.missed.length ? esc(missedTitle.slice(0, -1)) : s ? "Nothing missed this session" : "No missed questions");
  body += p.missed
    .map(
      (m, i) => `<div style="margin:0 0 12px"><div><b>${i + 1}.</b> <span style="color:#5d6670">[${esc(m.topic)}]</span> ${esc(m.q)}</div>
<div style="color:#c62828">Picked: ${esc(m.picked || "(not answered)")}</div><div style="color:#1a7f37">Right answer: ${esc(m.right)}</div></div>`
    )
    .join("");
  const html = `<div style="font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#1b1f24;max-width:680px">${body}</div>`;
  return { subject, text, html };
}
