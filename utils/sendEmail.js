const https = require("https");

/* ── Ek hi email do baar na jaaye ─────────────────────────
 *
 * Confirmation DO jagah se bhejti hai: verify-payment aur webhook.
 * Dono aa jaayein to bande ko ek hi baat ki do email jaati thi. Aur
 * Razorpay webhook ko tab tak retry karta hai jab tak 200 na mile.
 *
 * Yahan rokna isliye chuna gaya ki webhook ki file badalni nahi
 * thi — wo bhi isi helper se guzarti hai.
 *
 * Sirf un subjects par jin par dobara bhejna hamesha galti hai.
 * HAR email par ye lagana khatarnak hota: OTP ka subject har baar
 * ek hi rehta hai, aur dobara maangne par wo ruk jaati — yaani
 * log in hi na kar paate. Isliye list chhoti aur soch-samajh kar.
 *
 * `allowRepeat: true` bhejkar koi bhi call isse bach sakti hai.
 */
const ONCE_ONLY = [
  /^Registration Confirmed/i,
];

const alreadySent = async ({ to, subject }) => {
  if (!ONCE_ONLY.some((re) => re.test(subject || ""))) return false;

  try {
    const EmailLog = require("../models/EmailLog");
    const key = `${String(to).toLowerCase().trim()}|${subject}`;

    /* Unique index hi asli rok hai. Pehle padhkar phir likhte to
       dono calls ek saath khali dekhtin aur dono bhej detin. */
    await EmailLog.create({ key, to, subject });
    return false;                       // pehli baar — bhejo
  } catch (err) {
    if (err?.code === 11000) {
      console.log(`↩️  Email pehle hi bhej di gayi, dobara nahi: ${to} — ${subject}`);
      return true;
    }
    /* DB mein dikkat ho to email rokna nahi hai. Ek extra email
       bura hai; koi email na jaana usse kahin zyada bura. */
    console.error("⚠️ EmailLog likhne mein dikkat:", err.message);
    return false;
  }
};

const sendEmail = async ({ to, subject, html, allowRepeat = false }) => {
  try {
    if (!allowRepeat && (await alreadySent({ to, subject }))) return true;

    console.log("📧 Sending email to:", to);

    const payload = JSON.stringify({
      sender: {
        name: "Valley Run",
        email: process.env.EMAIL_REPLY_TO,
      },
      to: [{ email: to }],
      subject,
      htmlContent: html,
    });

    const ok = await new Promise((resolve, reject) => {
      const options = {
        hostname: "api.brevo.com",
        path: "/v3/smtp/email",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "api-key": process.env.BREVO_API_KEY,
          "Content-Length": Buffer.byteLength(payload),
        },
      };

      const req = https.request(options, (res) => {
        let data = "";
        res.on("data", (chunk) => { data += chunk; });
        res.on("end", () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            /* Brevo ka messageId — isi se Brevo ke logs mein exact email
               dhoondhi ja sakti hai. Isse pehle ye phenk diya jaata tha,
               isliye "Brevo ne liya ya nahi" saabit karna namumkin tha. */
            let msgId = "";
            try { msgId = JSON.parse(data).messageId || ""; } catch {}

            console.log(
              `✅ Email sent via Brevo API → ${to}` +
              (msgId ? `  [messageId: ${msgId}]` : `  [messageId nahi mila: ${data}]`)
            );
            resolve(true);
          } else {
            // Brevo ki asli wajah saaf dikhni chahiye — code aur message dono
            let reason = data;
            try {
              const parsed = JSON.parse(data);
              reason = `${parsed.code || res.statusCode}: ${parsed.message || data}`;
            } catch { /* JSON nahi hai to raw hi theek hai */ }

            console.error(`❌ BREVO NE MANA KIYA (HTTP ${res.statusCode}) → ${to}`);
            console.error(`   Wajah: ${reason}`);
            resolve(false);
          }
        });
      });

      req.on("error", (err) => {
        console.error("❌ Email request error:", err.message);
        resolve(false);
      });

      req.setTimeout(30000, () => {
        console.error("❌ Email request timeout");
        req.destroy();
        resolve(false);
      });

      req.write(payload);
      req.end();
    });

    /* ⚠️ Yahan pehle seedha `return true` tha — upar wala promise
       true/false deta hai, par uska jawab phenk diya jaata tha.
       Isliye Brevo email reject bhi kar de to poore app ko lagta tha
       "bhej di gayi": OTP na aata, par log kehta "sent". */
    return ok;
  } catch (err) {
    console.error("❌ Email error:", err.message);
    return false;
  }
};

module.exports = sendEmail;
