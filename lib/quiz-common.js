// Shared by the practice-quiz endpoints (/api/quiz-sync and /api/quiz-result).
//
// The quiz pages live on GitHub Pages. Requests must come from there (or from
// localhost while testing) and carry the X-Quiz-Key header, whose value is the
// QUIZ_KEY secret on this Pages project. The key is only inside the
// password-locked quiz pages.

const SITE_ORIGIN = "https://gsubrama2010-infra.github.io";
const LOCALHOST_RE = /^http:\/\/localhost:\d{1,5}$/;

export function originOk(origin) {
  return typeof origin === "string" && (origin === SITE_ORIGIN || LOCALHOST_RE.test(origin));
}

export function cors(origin) {
  return { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
}

export function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });
}

// Constant-time comparison of the X-Quiz-Key header with the QUIZ_KEY secret.
export function keyOk(request, env) {
  const got = request.headers.get("x-quiz-key");
  const want = env.QUIZ_KEY;
  if (!got || !want) return false;
  let diff = got.length ^ want.length;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ (got.charCodeAt(i) || 0);
  return diff === 0;
}

// Best-effort per-IP counter for one hour, kept in the edge cache.
export async function overLimit(request, bucket, max) {
  try {
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    const hour = Math.floor(Date.now() / 3600000);
    const key = new Request(`https://rate-limit.invalid/${bucket}/${encodeURIComponent(ip)}/${hour}`);
    const cache = caches.default;
    const hit = await cache.match(key);
    const count = hit ? Number(await hit.text()) || 0 : 0;
    if (count >= max) return true;
    await cache.put(key, new Response(String(count + 1), { headers: { "Cache-Control": "max-age=3600" } }));
    return false;
  } catch {
    return false; // never block a real request because the counter failed
  }
}
