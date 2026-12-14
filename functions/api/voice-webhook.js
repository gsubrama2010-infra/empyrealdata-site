// POST /api/voice-webhook: ElevenLabs calls this after each phone call
// the Empyreal Data reception agent answers. It emails the caller's message
// to info@empyrealdata.com through Resend.
//
// Needs two secrets on the Cloudflare Pages project:
//   ELEVENLABS_WEBHOOK_SECRET  the signing secret of the ElevenLabs webhook
//   RESEND_API_KEY             already set for the contact form
//
// Never put the number the agent answers on (metadata.phone_call.agent_number)
// in the email: only the caller's own number goes out.

const TO = "info@empyrealdata.com";
const FROM = "Empyreal Data phone <phone@empyrealdata.com>";
const AGENT_ID = "agent_4801m9vc2r4pfxjvj69dskt0scqh";
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
const MAX_AGE_SECS = 30 * 60; // same window as the ElevenLabs SDK
const MAX_SKEW_SECS = 5 * 60;

export async function onRequestPost({ request, env }) {
  if (!env.ELEVENLABS_WEBHOOK_SECRET || !env.RESEND_API_KEY) {
    return json({ ok: false, error: "not_configured" }, 500);
  }

  const raw = await request.text();
  const valid = await verifySignature(
    raw,
    request.headers.get("elevenlabs-signature"),
    env.ELEVENLABS_WEBHOOK_SECRET
  );
  if (!valid) return json({ ok: false, error: "bad_signature" }, 401);

  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return json({ ok: false, error: "bad_request" }, 400);
  }

  // Only the transcript event of our own agent sends an email.
  const data = event && event.data;
  if (event.type !== "post_call_transcription" || !data || data.agent_id !== AGENT_ID) {
    return json({ ok: true, ignored: true });
  }

  const msg = buildEmail(data);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: FROM,
      to: [TO],
      ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
      subject: msg.subject,
      text: msg.text,
    }),
  });

  if (!res.ok) {
    console.log("Resend error", res.status, await res.text());
    return json({ ok: false, error: "send_failed" }, 502);
  }
  return json({ ok: true });
}

function buildEmail(data) {
  const meta = data.metadata || {};
  const analysis = data.analysis || {};
  const fields = analysis.data_collection_results || {};
  const value = (id) => clean(fields[id] && fields[id].value);

  const name = value("caller_name");
  const company = value("company");
  const callback = value("callback_number");
  const email = value("email");
  const message = value("message");

  const phoneCall = meta.phone_call || {};
  const dyn = (data.conversation_initiation_client_data || {}).dynamic_variables || {};
  const callerId = clean(phoneCall.external_number || dyn.system__caller_id) || "not shown (web test or hidden number)";

  const started = meta.start_time_unix_secs
    ? new Date(meta.start_time_unix_secs * 1000).toLocaleString("en-CA", {
        timeZone: "America/Toronto",
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "unknown";
  const secs = Number(meta.call_duration_secs) || 0;
  const duration = `${Math.floor(secs / 60)} min ${secs % 60} s`;

  const transcript = (data.transcript || [])
    .filter((t) => t && typeof t.message === "string" && t.message.trim())
    .map((t) => {
      const at = Number(t.time_in_call_secs) || 0;
      const stamp = `${Math.floor(at / 60)}:${String(at % 60).padStart(2, "0")}`;
      const who = t.role === "agent" ? "Assistant" : "Caller";
      return `[${stamp}] ${who}: ${t.message.trim()}`;
    })
    .join("\n");

  const who = name || callback || (phoneCall.external_number ? clean(phoneCall.external_number) : "") || "a caller";
  const subject = `Phone message from ${who}${company ? ` (${company})` : ""}`.slice(0, 150);

  const lines = [
    `New message from the Empyreal Data phone line (1-800-257-6503).`,
    ``,
    `Name:            ${name || "not given"}`,
    `Company:         ${company || "not given"}`,
    `Call back on:    ${callback || "not given"}`,
    `Email:           ${email || "not given"}`,
    `Caller ID:       ${callerId}`,
    ``,
    `Message:`,
    message || "(no message was taken; see the transcript below)",
    ``,
    `Summary: ${clean(analysis.transcript_summary) || "none"}`,
    ``,
    `Call started ${started} (Toronto time), lasted ${duration}.`,
    `Recording and details: https://elevenlabs.io/app/agents/history/${encodeURIComponent(data.conversation_id || "")}`,
    ``,
    `Transcript`,
    `----------`,
    transcript || "(empty)",
  ];

  return {
    subject,
    text: lines.join("\n"),
    replyTo: email && email.length <= 254 && EMAIL_RE.test(email) ? email : null,
  };
}

// Turns a collected value into one tidy line of text ("" when missing).
function clean(v) {
  if (v === null || v === undefined) return "";
  return String(v).replace(/[\r\n]+/g, " ").trim().slice(0, 2000);
}

// ElevenLabs header: "t=<unix seconds>,v0=<hex HMAC-SHA256 of `${t}.${body}`>".
async function verifySignature(raw, header, secret) {
  if (!header) return false;
  const parts = header.split(",").map((p) => p.trim());
  const t = (parts.find((p) => p.startsWith("t=")) || "").slice(2);
  const sig = (parts.find((p) => p.startsWith("v0=")) || "").slice(3);
  if (!/^\d+$/.test(t) || !/^[0-9a-f]{64}$/i.test(sig)) return false;

  const now = Math.floor(Date.now() / 1000);
  const ts = Number(t);
  if (ts < now - MAX_AGE_SECS || ts > now + MAX_SKEW_SECS) return false;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${raw}`)));
  const expected = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");

  // Constant-time compare.
  const given = sig.toLowerCase();
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
