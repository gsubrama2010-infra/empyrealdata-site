import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fakeCaches, fakeD1, req, KEY } from "./mocks.mjs";
import { onRequestPost, render, clean } from "../functions/api/quiz-result.js";

const URL_ = "https://www.empyrealdata.com/api/quiz-result";
const JUNK = 'If this email was in your Junk folder, please mark it "Not junk" so the next update reaches your inbox.';
const NOW = Date.UTC(2026, 11, 15, 20); // Dec 15, 2026, 3 p.m. in Toronto
let env, calls;

const attemptPayload = (extra = {}) => ({
  quiz: "Practice quiz test",
  attempt: { n: 1, score: 45, total: 60, pct: 75, g: "B", label: "Strong", skipped: 0, activeMs: 1500000, wallMs: 1800000, startedAt: NOW - 1800000, finishedAt: NOW },
  topics: [{ name: "QA basics", right: 8, total: 10 }],
  missed: [{ topic: "QA basics", q: "Sample question?", picked: "A", right: "B" }],
  history: [{ n: 1, at: NOW, score: 45, total: 60, pct: 75, g: "B", activeMs: 1500000 }],
  ...extra,
});

const progress = { activeMs: 47 * 60000, answered: 132, right: 98, attempts: 2, bestPct: 85, bestG: "B", mastered: 41, totalQ: 60, streak: 3, days: 5, lastAt: NOW };

const sessionPayload = () => ({
  quiz: "Practice quiz test",
  subject: "TEST PROGRESS",
  kind: "session",
  progress,
  session: { answered: 12, right: 9, activeMs: 18 * 60000, attemptN: 3, attemptAnswered: 42, attemptTotal: 60 },
  missed: [{ topic: "Jira", q: "Which field?", picked: "Priority", right: "Severity" }],
  history: [{ n: 1, at: NOW, score: 45, total: 60, pct: 75, g: "B", activeMs: 1500000 }],
});

beforeEach(() => {
  globalThis.caches = fakeCaches();
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };
  env = { RESEND_API_KEY: "re_test", QUIZ_KEY: KEY, QUIZ_RESULTS_TO: "a@example.com, b@example.com,,c@example.com,d@example.com" };
});

const post = (body, o) => onRequestPost({ request: req("POST", URL_, { ...o, body }), env });

test("sends one batch call with 4 emails, each to a single address", async () => {
  const r = await post(attemptPayload());
  assert.equal(r.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.resend.com/emails/batch");
  assert.equal(calls[0].body.length, 4);
  assert.deepEqual(calls[0].body.map((e) => e.to), [["a@example.com"], ["b@example.com"], ["c@example.com"], ["d@example.com"]]);
  assert.ok(calls[0].body.every((e) => e.from === "Practice quiz <quiz@empyrealdata.com>" && e.subject && e.text && e.html));
});

test('subject with subject field is "TEST PROGRESS as of Dec 15, 2026"', () => {
  assert.equal(render(clean(sessionPayload()), NOW).subject, "TEST PROGRESS as of Dec 15, 2026");
  assert.equal(render(clean(attemptPayload({ subject: "TEST PROGRESS" })), NOW).subject, "TEST PROGRESS as of Dec 15, 2026");
});

test('subject without subject field keeps "<quiz>: attempt N, s/t (p%), grade G"', () => {
  assert.equal(render(clean(attemptPayload()), NOW).subject, "Practice quiz test: attempt 1, 45/60 (75%), grade B");
});

test("text and html start with the junk note", () => {
  const { text, html } = render(clean(attemptPayload()), NOW);
  assert.ok(text.startsWith(JUNK + "\n"), text.slice(0, 120));
  const escJunk = JUNK.replace(/"/g, "&quot;");
  assert.ok(html.includes(escJunk));
  assert.ok(html.indexOf(escJunk) < html.indexOf("<h2"));
});

test('session payload without attempt is accepted and renders "This session" with answered and right', async () => {
  const r = await post(sessionPayload());
  assert.equal(r.status, 200);
  const { text, html } = render(clean(sessionPayload()), NOW);
  assert.match(text, /This session: 12 questions answered, 9 right \(75%\), 18 min active/);
  assert.match(text, /Attempt 3 in progress: 42 of 60 answered/);
  assert.match(text, /Which field\?/);
  assert.match(html, /This session/);
});

test('progress block renders minutes, answered, mastered "41 of 60" and streak', () => {
  const { text, html } = render(clean(sessionPayload()), NOW);
  assert.match(text, /Progress so far/);
  assert.match(text, /Time practised: 47 min/);
  assert.match(text, /Questions answered: 132 \(74% right\)/);
  assert.match(text, /Attempts finished: 2 \(best 85%, grade B\)/);
  assert.match(text, /Questions mastered: 41 of 60/);
  assert.match(text, /Streak: 3 days in a row \(5 days practised\)/);
  assert.match(text, /Last practised: Dec 15, 2026/);
  assert.ok(text.indexOf("Progress so far") < text.indexOf("This session"));
  assert.match(html, /41 of 60/);
});

test("missing key 401; old-format payload with key still 200", async () => {
  assert.equal((await post(attemptPayload(), { key: null })).status, 401);
  assert.equal(calls.length, 0);
  assert.equal((await post(attemptPayload())).status, 200);
});

test("bad payloads are refused: attempt kind without attempt, bad kind, bad grade in progress", async () => {
  const noAttempt = attemptPayload();
  delete noAttempt.attempt;
  assert.equal((await post(noAttempt)).status, 400);
  assert.equal((await post({ ...sessionPayload(), kind: "other" })).status, 400);
  assert.equal((await post({ ...sessionPayload(), progress: { ...progress, bestG: "Z" } })).status, 400);
  assert.equal((await post({ ...sessionPayload(), subject: "x".repeat(61) })).status, 400);
  assert.equal(calls.length, 0);
});

test("no recipients configured gives 500 and sends nothing", async () => {
  env.QUIZ_RESULTS_TO = " , ";
  assert.equal((await post(attemptPayload())).status, 500);
  assert.equal(calls.length, 0);
});

test("the same report id is emailed once", async () => {
  env.QUIZ_DB = fakeD1();
  const body = { ...sessionPayload(), rid: "s:0a1b2c3d:1797357600000:12" };
  const r1 = await post(body);
  const r2 = await post(body);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.deepEqual(await r2.json(), { ok: true, duplicate: true });
  assert.equal(calls.length, 1, "the repeat is not sent");
  assert.equal((await post({ ...body, rid: "s:0a1b2c3d:1797357600000:13" })).status, 200);
  assert.equal(calls.length, 2, "a different id is sent");
});

test("a report id is freed when Resend fails, so the retry is sent", async () => {
  env.QUIZ_DB = fakeD1();
  let fail = true;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ data: [] }), { status: fail ? 500 : 200 });
  };
  const body = { ...attemptPayload(), rid: "a:0a1b2c3d:1797357600000" };
  assert.equal((await post(body)).status, 502);
  fail = false;
  assert.equal((await post(body)).status, 200);
  assert.equal(calls.length, 2);
});

test("a report id with odd characters is refused; without the database it is ignored", async () => {
  assert.equal((await post({ ...sessionPayload(), rid: "s x<y>" })).status, 400);
  assert.equal((await post({ ...sessionPayload(), rid: "x".repeat(101) })).status, 400);
  const body = { ...sessionPayload(), rid: "s:0a1b2c3d:1:12" };
  await post(body);
  await post(body);
  assert.equal(calls.length, 2, "no QUIZ_DB: nothing to check against, both are sent");
});
