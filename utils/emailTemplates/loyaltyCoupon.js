/* Lautne wale runner ko uska coupon.

   ⚠️ Har number aur naam backend se aata hai — 10 ya 16 yahan
   likhe hue nahi hain. Admin dar badle to email apne aap sahi
   rehta hai. */

const esc = (s) =>
  String(s || "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const day = (d) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }) : "";

module.exports = ({ name, code, offer, site = "https://www.valleyrun.in" }) => {
  const events = (offer?.events || [])
    .map((e) => `
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #eee">
          <strong>${esc(e.title)}</strong>
        </td>
        <td style="padding:10px 0;border-bottom:1px solid #eee;text-align:right;white-space:nowrap">
          <a href="${site}/challenges/${esc(e.slug)}/register"
             style="color:#dc2626;text-decoration:none;font-weight:700;font-size:13px">Register &rarr;</a>
        </td>
      </tr>`)
    .join("");

  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif">
  <div style="max-width:600px;margin:30px auto;background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.07)">

    <div style="background:#171717;padding:32px">
      <div style="color:#fbbf24;font-size:11px;font-weight:bold;letter-spacing:2px;text-transform:uppercase">
        Your Returning Runner Reward
      </div>
      <h1 style="color:#fff;margin:12px 0 0;font-size:24px;line-height:1.3">
        Thank you for coming back${name ? `, ${esc(String(name).split(" ")[0])}` : ""}.
      </h1>
    </div>

    <div style="padding:30px 32px;color:#444;line-height:1.75;font-size:14.5px">
      <p style="margin:0 0 22px">
        You have run with Valley Run before, so here is something for your next one.
      </p>

      <!-- Do darein -->
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;border-spacing:8px 0;margin-bottom:24px">
        <tr>
          <td width="50%" style="background:#f8f8f8;border-radius:12px;padding:16px;text-align:center">
            <div style="font-size:26px;font-weight:900;color:#171717">${offer?.normalPercent ?? 0}% OFF</div>
            <div style="font-size:12.5px;color:#777;margin-top:4px">Normal registration</div>
          </td>
          <td width="50%" style="background:#fffbeb;border-radius:12px;padding:16px;text-align:center">
            <div style="font-size:26px;font-weight:900;color:#92400e">${offer?.tshirtPercent ?? 0}% OFF</div>
            <div style="font-size:12.5px;color:#b45309;margin-top:4px">With the T-shirt package</div>
          </td>
        </tr>
      </table>

      <!-- Coupon -->
      <div style="text-align:center;background:#f0fdf4;border:1px dashed #86efac;border-radius:12px;padding:22px">
        <div style="font-size:11px;font-weight:bold;letter-spacing:1.5px;color:#15803d;text-transform:uppercase">
          Your coupon
        </div>
        <div style="font-size:26px;font-weight:900;letter-spacing:4px;color:#166534;margin-top:10px;font-family:monospace">
          ${esc(code)}
        </div>
      </div>

      <p style="margin:22px 0 0;color:#666;font-size:13.5px">
        This coupon is yours alone. Sign in with this email address when you
        register, paste the code in the coupon box, and the discount shows
        before you pay.
      </p>

      ${events ? `
      <div style="margin-top:26px">
        <div style="font-size:11px;font-weight:bold;letter-spacing:1.5px;color:#999;text-transform:uppercase;margin-bottom:8px">
          Use it on
        </div>
        <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
          ${events}
        </table>
      </div>` : ""}

      ${offer?.expiresAt ? `
      <p style="margin:20px 0 0;color:#888;font-size:13px">
        Valid until <strong>${day(offer.expiresAt)}</strong>.
      </p>` : ""}
    </div>

    <div style="background:#faf9f7;padding:18px 32px;border-top:1px solid #eee;color:#999;font-size:12px;text-align:center">
      <strong>Valley Run</strong> &middot;
      <a href="${site}" style="color:#dc2626;text-decoration:none">valleyrun.in</a>
    </div>
  </div>
</body></html>`;
};
