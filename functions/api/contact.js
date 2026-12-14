// POST /api/contact: the "Get in Touch" form on the home page.
// Sends the visitor's email address to info@empyrealdata.com through Resend.
// Needs the RESEND_API_KEY secret on the Cloudflare Pages project
// (a sending-only Resend key for the verified empyrealdata.com domain).

const TO = "info@empyrealdata.com";
const FROM = "Empyreal Data website <website@empyrealdata.com>";
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;

// Only our own pages may post here (stops other sites using the form from a browser).
function allowedOrigin(origin) {
  if (!origin) return false;
  try {
    const host = new URL(origin).hostname;
    return (
      host === "empyrealdata.com" ||
      host === "www.empyrealdata.com" ||
      host === "empyrealdata-site.pages.dev" ||
      host.endsWith(".empyrealdata-site.pages.dev")
    );
  } catch {
    return false;
  }
}

export async function onRequestPost({ request, env }) {
  if (!allowedOrigin(request.headers.get("origin"))) {
    return json({ ok: false, error: "forbidden" }, 403);
  }

  let data;
  try {
    const type = request.headers.get("content-type") || "";
    data = type.includes("application/json")
      ? await request.json()
      : Object.fromEntries(await request.formData());
  } catch {
    return json({ ok: false, error: "bad_request" }, 400);
  }

  // Bots fill in the hidden "website" field. Pretend it worked so they move on.
  if (data.website) return json({ ok: true });

  const email = String(data.email || "").trim();
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return json({ ok: false, error: "invalid_email" }, 400);
  }

  if (!env.RESEND_API_KEY) {
    return json({ ok: false, error: "not_configured" }, 500);
  }

  const when = new Date().toLocaleString("en-CA", {
    timeZone: "America/Toronto",
    dateStyle: "medium",
    timeStyle: "short",
  });

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: FROM,
      to: [TO],
      reply_to: email,
      subject: `Website enquiry from ${email}`,
      text:
        `Someone asked to be contacted through the "Get in Touch" form on empyrealdata.com.\n\n` +
        `Their email: ${email}\n` +
        `Sent: ${when} (Toronto time)\n\n` +
        `Reply to this email to answer them directly.`,
    }),
  });

  if (!res.ok) {
    console.log("Resend error", res.status, await res.text());
    return json({ ok: false, error: "send_failed" }, 502);
  }
  return json({ ok: true });
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
