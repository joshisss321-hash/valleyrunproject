const { safeUrl } = require("../safeUrl");

/* Registration confirmation email — ek hi jagah.
 *
 * ── Ye file kyun bani ──
 *
 * Yahi email pehle DO jagah likhi hui thi: payment.controller.js
 * aur routes/webhook.js mein, do alag copies. Matlab T-shirt ki ek
 * line jodni ho to do jagah jodo, aur ek jagah bhool jao to aadhe
 * logon ko adhoori email jaaye. Wahi hua bhi tha.
 *
 * Ab ek hi template hai aur use `completeRegistration` bulata hai —
 * jise verify-payment aur webhook DONO call karte hain. Isliye
 * webhook ki file chhue bina uski email bhi theek ho jaati hai.
 *
 * ── Medal Only ka HTML ek akshar nahi badla ──
 *
 * Jo bhi naya hai (package, size, amount) wo sirf tab dikhta hai
 * jab wo sach mein hai. Package na ho to ye wahi email banati hai
 * jo aaj tak jaati thi.
 */

const esc = (v) =>
  String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const row = (label, value, style = "") =>
  `<div class="detail-row">
                  <span class="detail-label">${esc(label)}</span>
                  <span class="detail-value"${style ? ` style="${style}"` : ""}>${value}</span>
                </div>`;

/*  reg  — Registration document (package, size, amount, BIB yahin se)
 *  event, user ya { name, email }
 *  paymentId
 */
const registrationConfirmed = ({ event, name, paymentId, registration }) => {
  const safeCategory = registration?.category || "General";
  const groupLink    = safeUrl(event?.whatsappLink);

  const isKit   = !!registration?.packageId;
  const size    = registration?.tshirtSize || "";
  const pkgName = registration?.packageLabel || "";
  const design  = registration?.tshirtDesign || "";
  const amount  = Number(registration?.amount) || 0;
  const bib     = registration?.bibNumber || "";

  /* ── Jo rows package hone par hi aati hain ──
     Medal Only par ye khali string hoti hain, yaani HTML bilkul
     waisa hi banta hai jaisa pehle banta tha. */
  const kitRows = isKit
    ? [
        row("Package", esc(pkgName || "Medal + Premium T-Shirt")),
        design ? row("T-Shirt", esc(design)) : "",
        size ? row("T-Shirt Size", `<strong>${esc(size)}</strong>`) : "",
      ].filter(Boolean).join("\n                ")
    : "";

  const bibRow    = bib    ? row("Registration ID", esc(bib)) : "";
  const amountRow = amount > 0 ? row("Amount Paid", `₹${amount}`) : "";

  /* Kit wale ko saaf pata hona chahiye ki T-shirt medal ke saath
     hi aayegi, alag se nahi — warna wo do parcel ka intezaar
     karega aur support par poochhega. */
  const kitNote = isKit
    ? `
              <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:16px 20px;margin:0 0 24px">
                <p style="margin:0;font-size:14px;color:#92400e;line-height:1.6">
                  👕 Your <strong>${esc(pkgName || "Premium Race Kit")}</strong>${design ? ` — ${esc(design)}` : ""}${size ? ` in size <strong>${esc(size)}</strong>` : ""} is reserved.
                  Your T-shirt and medal are dispatched together after your activity is verified — you will get one parcel, not two.
                </p>
              </div>`
    : "";

  return {
    subject: `Registration Confirmed – Valley Run ${event?.title || ""}`,
    html: `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="UTF-8">
          <style>
            body{font-family:Arial,sans-serif;background:#f5f5f5;margin:0;padding:0}
            .container{max-width:600px;margin:30px auto;background:white;border-radius:12px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.08)}
            .header{background:linear-gradient(135deg,#dc2626,#b91c1c);padding:32px;text-align:center}
            .header h1{color:white;margin:0;font-size:24px}
            .header p{color:rgba(255,255,255,0.85);margin:8px 0 0;font-size:14px}
            .body{padding:32px}
            .greeting{font-size:17px;font-weight:bold;color:#111;margin-bottom:12px}
            .message{color:#555;line-height:1.7;font-size:14px;margin-bottom:24px}
            .details-box{background:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;padding:20px;margin-bottom:24px}
            .details-box h3{font-size:12px;color:#888;text-transform:uppercase;letter-spacing:1px;margin:0 0 14px}
            .detail-row{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #f0f0f0;font-size:14px}
            .detail-row:last-child{border-bottom:none}
            .detail-label{color:#888}
            .detail-value{color:#111;font-weight:600;text-align:right}
            .steps h3{font-size:15px;font-weight:bold;color:#111;margin-bottom:14px}
            .step{display:flex;align-items:flex-start;gap:12px;margin-bottom:14px}
            .step-num{background:#dc2626;color:white;width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:bold;flex-shrink:0;margin-top:2px}
            .step-text{color:#555;font-size:14px;line-height:1.6}
            .step-text strong{color:#111}
            .footer{background:#f9fafb;padding:20px 32px;text-align:center;border-top:1px solid #e5e7eb}
            .footer p{color:#888;font-size:12px;margin:4px 0}
            .footer a{color:#dc2626;text-decoration:none}
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>🏅 Registration Confirmed!</h1>
              <p>You are officially in. Now go train!</p>
            </div>
            <div class="body">
              <div class="greeting">Hello ${esc(name)},</div>
              <p class="message">
                Thank you for registering for <strong>Valley Run – ${esc(event?.title)}</strong>.
                Your registration is confirmed. Here are your details:
              </p>
              <div class="details-box">
                <h3>Registration Details</h3>
                ${row("Event", esc(event?.title))}
                ${bibRow}
                ${row("Category", esc(safeCategory))}
                ${kitRows}
                ${row("Run Dates", esc(event?.dates))}
                ${amountRow}
                ${row("Payment ID", esc(paymentId))}
                ${row("Status", "✅ Confirmed", "color:#16a34a")}
              </div>
${kitNote}
              <div class="steps">
                <h3>How It Works</h3>
                <div class="step">
                  <div class="step-num">1</div>
                  <div class="step-text"><strong>Run anywhere</strong> — park, road, treadmill. Complete ${esc(safeCategory)}.</div>
                </div>
                <div class="step">
                  <div class="step-num">2</div>
                  <div class="step-text"><strong>Screenshot</strong> your GPS app (Strava, Nike Run Club, Garmin, Google Fit).</div>
                </div>
                <div class="step">
                  <div class="step-num">3</div>
                  <div class="step-text"><strong>Submit your activity</strong> — once registration closes, the Submit Activity option opens up. Go to <a href="https://www.valleyrun.in" style="color:#dc2626">www.valleyrun.in</a> and submit directly from the event page, or log in to your profile at <a href="https://valleyrun.in/profile" style="color:#dc2626">valleyrun.in/profile</a> and submit from your event card. Either way, add your distance, finish time and screenshot.</div>
                </div>
                <div class="step">
                  <div class="step-num">4</div>
                  <div class="step-text"><strong>Get your ${isKit ? "medal and T-shirt" : "medal"}</strong> — after verification ${isKit ? "they ship" : "it ships"} free anywhere in India. Your tracking ID and courier appear in the same profile under "Medal Tracking".</div>
                </div>
              </div>
              ${groupLink ? `
              <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:20px;margin:24px 0;text-align:center">
                <p style="margin:0 0 6px;font-size:15px;font-weight:bold;color:#166534">
                  Join the ${esc(event?.title)} WhatsApp group
                </p>
                <p style="margin:0 0 14px;font-size:13px;color:#15803d;line-height:1.5">
                  Event updates, reminders and help — all in one place with the other runners.
                </p>
                <a href="${groupLink}"
                   style="display:inline-block;background:#16a34a;color:#ffffff;text-decoration:none;
                          padding:12px 28px;border-radius:999px;font-weight:bold;font-size:14px">
                  Join Group
                </a>
              </div>` : ""}

              <p class="message">
                We are excited to have you in the Valley Run community! 💪<br><br>
                <strong>Best regards,<br>Team Valley Run</strong>
              </p>
            </div>
            <div class="footer">
              <p><strong>Valley Run Official</strong></p>
              <p><a href="https://valleyrun.in">www.valleyrun.in</a></p>
              <p>📞 8171794766 | 7060148183</p>
              <p><a href="mailto:valleyrun.official@gmail.com">valleyrun.official@gmail.com</a></p>
            </div>
          </div>
        </body>
        </html>
      `,
  };
};

module.exports = { registrationConfirmed };
