import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fakeD1, fakeCaches, req, KEY } from "./mocks.mjs";
import { onRequestGet, onRequestPost, onRequestOptions } from "../functions/api/quiz-sync.js";

const URL_ = "https://www.empyrealdata.com/api/quiz-sync";
const ID = "a".repeat(64);
const BLOB = "v1.1.QUJD.REVGRw==";
let env;

beforeEach(() => {
  globalThis.caches = fakeCaches();
  env = { QUIZ_DB: fakeD1(), QUIZ_KEY: KEY };
});

const get = (id, o) => onRequestGet({ request: req("GET", `${URL_}?id=${id}`, o), env });
const post = (body, o) => onRequestPost({ request: req("POST", URL_, { ...o, body }), env });

test("GET unknown id returns rev 0 and null data", async () => {
  const r = await get(ID);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, rev: 0, data: null });
});

test("POST rev 0 creates, rev 1 returned; GET returns the same data", async () => {
  const r = await post({ id: ID, rev: 0, data: BLOB });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, rev: 1 });
  const g = await (await get(ID)).json();
  assert.deepEqual(g, { ok: true, rev: 1, data: BLOB });
  const r2 = await post({ id: ID, rev: 1, data: "v1.0.QQ==.Qg==" });
  assert.deepEqual(await r2.json(), { ok: true, rev: 2 });
});

test("POST stale rev returns 409 with current rev and data", async () => {
  await post({ id: ID, rev: 0, data: BLOB });
  await post({ id: ID, rev: 1, data: BLOB });
  const r = await post({ id: ID, rev: 1, data: "v1.0.QQ==.Qg==" });
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { ok: false, rev: 2, data: BLOB });
});

test("POST rev 0 on existing id returns 409", async () => {
  await post({ id: ID, rev: 0, data: BLOB });
  const r = await post({ id: ID, rev: 0, data: "v1.0.QQ==.Qg==" });
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { ok: false, rev: 1, data: BLOB });
});

test("POST with rev above 0 for an id that does not exist returns 409 with rev 0", async () => {
  const r = await post({ id: ID, rev: 3, data: BLOB });
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { ok: false, rev: 0, data: null });
});

test("bad origin 403, localhost:8765 allowed, https://evil.example 403", async () => {
  assert.equal((await get(ID, { origin: null })).status, 403);
  assert.equal((await get(ID, { origin: "https://evil.example" })).status, 403);
  assert.equal((await get(ID, { origin: "http://localhost.evil.example" })).status, 403);
  const ok = await get(ID, { origin: "http://localhost:8765" });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("access-control-allow-origin"), "http://localhost:8765");
  assert.equal((await post({ id: ID, rev: 0, data: BLOB }, { origin: "https://evil.example" })).status, 403);
});

test("missing or wrong key 401", async () => {
  assert.equal((await get(ID, { key: null })).status, 401);
  assert.equal((await get(ID, { key: "x".repeat(64) })).status, 401);
  assert.equal((await post({ id: ID, rev: 0, data: BLOB }, { key: null })).status, 401);
  const noSecret = await onRequestGet({ request: req("GET", `${URL_}?id=${ID}`), env: { QUIZ_DB: env.QUIZ_DB } });
  assert.equal(noSecret.status, 500);
});

test("id not 64 lowercase hex 400; bad data 400; data over 200000 chars 400", async () => {
  assert.equal((await get("A".repeat(64))).status, 400);
  assert.equal((await get("a".repeat(63))).status, 400);
  assert.equal((await post({ id: "z".repeat(64), rev: 0, data: BLOB })).status, 400);
  assert.equal((await post({ id: ID, rev: 0, data: "hello" })).status, 400);
  assert.equal((await post({ id: ID, rev: 0, data: "v2.1.QQ==.Qg==" })).status, 400);
  assert.equal((await post({ id: ID, rev: -1, data: BLOB })).status, 400);
  assert.equal((await post({ id: ID, rev: 1.5, data: BLOB })).status, 400);
  assert.equal((await post("not json")).status, 400);
  const big = "v1.1.QQ==." + "A".repeat(200001);
  assert.equal((await post({ id: ID, rev: 0, data: big })).status, 400);
});

test("writes over 600 an hour from one IP get 429", async () => {
  let last;
  for (let i = 0; i < 601; i++) last = await post({ id: ID, rev: i, data: BLOB }, { ip: "9.9.9.9" });
  assert.equal(last.status, 429);
  assert.equal((await post({ id: ID, rev: 600, data: BLOB }, { ip: "8.8.8.8" })).status, 200);
});

test("OPTIONS from allowed origin 204 with Access-Control-Allow-Headers containing X-Quiz-Key", async () => {
  const r = await onRequestOptions({ request: req("OPTIONS", URL_) });
  assert.equal(r.status, 204);
  assert.match(r.headers.get("access-control-allow-headers"), /X-Quiz-Key/);
  assert.match(r.headers.get("access-control-allow-methods"), /GET/);
  const bad = await onRequestOptions({ request: req("OPTIONS", URL_, { origin: "https://evil.example" }) });
  assert.equal(bad.status, 403);
});
