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

  /* Loyalty ka coupon ek hi baar jaana chahiye. Admin dobara
     "send emails" daba de, ya script dobara chale — banda ko do
     chitthi nahi milni chahiye. EmailLog ka unique index ise
     database par pakka karta hai. */
  /^Your Valley Run reward/i,
];

const keyFor = ({ to, subject }) =>
  `${String(to).toLowerCase().trim()}|${subject}`;

/* Jagah pakad lo.
 *
 * true  = tumhari baari, bhejo
 * false = koi pehle hi bhej chuka, chup-chaap hat jao
 *
 * Isko ALAG se export isliye kiya hai ki kabhi-kabhi jagah pakadna
 * aur email bhejna do alag kaam hone chahiye.
 *
 * Asli wajah: `completeRegistration` email ko await nahi karta
 * (payment ko email ke liye rokna theek nahi). Par webhook uske
 * turant baad apni purani email bhejta hai. Dono `create` ek saath
 * daudte the aur koi bhi jeet sakta tha — jeet webhook ki hui to
 * bande ko bina T-shirt size wali purani email jaati thi.
 *
 * Ab completeRegistration pehle jagah PAKADTA hai (await karke,
 * jo milliseconds ka kaam hai) aur bhejta baad mein hai. Isliye
 * webhook ki email pakke taur par ruk jaati hai. */
const claimOnce = async ({ to, subject }) => {
  if (!ONCE_ONLY.some((re) => re.test(subject || ""))) return true;

  try {
    const EmailLog = require("../models/EmailLog");
    /* Unique index hi asli rok hai. Pehle padhkar phir likhte to
       dono calls ek saath khali dekhtin aur dono bhej detin. */
    await EmailLog.create({ key: keyFor({ to, subject }), to, subject });
    return true;                        // pehli baar — bhejo
  } catch (err) {
    if (err?.code === 11000) {
      console.log(`↩️  Email pehle hi bhej di gayi, dobara nahi: ${to} — ${subject}`);
      return false;
    }
    /* DB mein dikkat ho to email rokna nahi hai. Ek extra email
       bura hai; koi email na jaana usse kahin zyada bura. */
    console.error("⚠️ EmailLog likhne mein dikkat:", err.message);
    return true;
  }
};

/* Jagah chhod do — bhejne mein fail ho gaya to.
 *
 * Iske bina Brevo ke mana karne par wo email hamesha ke liye mar
 * jaati: row padi rehti aur koi dobara koshish nahi kar pata.
 * Pehle do alag koshishein hoti thin (verify ki aur webhook ki);
 * ab ek hai, isliye uska fail hona bhool nahi jaana chahiye. */
const releaseClaim = async ({ to, subject }) => {
  if (!ONCE_ONLY.some((re) => re.test(subject || ""))) return;
  try {
    const EmailLog = require("../models/EmailLog");
    await EmailLog.deleteOne({ key: keyFor({ to, subject }) });
  } catch { /* yahan fail hona sirf itna matlab rakhta hai ki retry nahi hoga */ }
};

const sendEmail = async ({ to, subject, html, allowRepeat = false }) => {
  try {
    /* allowRepeat = jagah pehle hi pakdi ja chuki hai (ya ye aisi
       email hai jo dobara jaani hi chahiye) */
    if (!allowRepeat && !(await claimOnce({ to, subject }))) return true;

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
    /* Nahi gayi to jagah chhod do, taaki agli koshish (webhook ka
       retry) sach mein bhej sake */
    if (!ok) await releaseClaim({ to, subject });

    return ok;
  } catch (err) {
    console.error("❌ Email error:", err.message);
    await releaseClaim({ to, subject }).catch(() => {});
    return false;
  }
};

sendEmail.claimOnce    = claimOnce;
sendEmail.releaseClaim = releaseClaim;

module.exports = sendEmail;
