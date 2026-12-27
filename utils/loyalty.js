const crypto = require("crypto");

const Coupon = require("../models/Coupon");
const LoyaltyCampaign = require("../models/LoyaltyCampaign");
const Registration = require("../models/Registration");
const User = require("../models/User");

/* ⚠️ Wahi normaliser jo registration ki duplicate-phone rok use
   karti hai. Apna doosra likhte to do jagah "ek hi number" ka
   matlab alag ho jaata, aur ginti kabhi mel na khaati. */
const { normalisePhone } = require("./tracking");

/* ═══════════════════════════════════════════════════════════════
   LOYALTY — lautne wale runners ke coupon

   Teen hisse:
     1. kaun eligible hai
     2. uska ek coupon banana (ek hi baar)
     3. checkout par rok lagana / chhodna / pakka karna


   ── Eligibility ──

   "Kam se kam ek purani SUCCESSFUL paid registration."

   Is project mein `Registration` banti hi tab hai jab payment
   verify ho chuka ho (`completeRegistration`). Fail, pending,
   cancel — unki registration kabhi banti hi nahi. Isliye eligible
   hona matlab "ek bhi registration hai".

   Phir bhi `status: "paid"` likha gaya hai — agar kabhi aage koi
   doosra status aaya, to ye filter chup-chaap sahi rahega.

   Har user ka EK coupon. `Registration.user` required hai aur live
   par bina user ki ek bhi registration nahi, isliye naam se
   milaane ki zaroorat kahin nahi padti.
   ═══════════════════════════════════════════════════════════════ */

const RESERVE_MINUTES = 20;

/* ───────────────────────────────────────────────────────────────
   CODE BANANA

   Roop: NAAM + 2 ank + 4 random akshar  →  SONU10X7K2

   - naam sirf pehchaan ke liye, suraksha uspar nahi tiki
   - random hissa `crypto` se, Math.random() se nahi — wo andaza
     lagane layak hota hai
   - I, O, 0, 1 hata diye: log inhe galat padhte hain aur phone par
     code bolna padta hai
   - ginti kram se nahi (SONU1, SONU2...) — warna koi bhi agla
     code andaz kar leta
─────────────────────────────────────────────────────────────── */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";   // bina I O 0 1

const randomPart = (n) => {
  const bytes = crypto.randomBytes(n);
  let out = "";
  for (let i = 0; i < n; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
};

const namePart = (name) => {
  const clean = String(name || "")
    .toUpperCase()
    .replace(/[^A-Z]/g, "")
    .slice(0, 4);
  return clean.length >= 3 ? clean : "RUN";
};

/**
 * Ek aisa code jo pehle se na ho.
 * Takkar ki sambhavna bahut kam hai, par 5,000 coupon par ek baar
 * bhi takkar hui to generation ruk jaati — isliye koshish karte
 * hain.
 */
const makeUniqueCode = async (name, tries = 8) => {
  for (let i = 0; i < tries; i++) {
    const code = `${namePart(name)}${randomPart(6)}`;
    if (!(await Coupon.exists({ code }))) return code;
  }
  // Aakhri sahara — lamba random, naam ke bina
  return `VR${randomPart(10)}`;
};

/* ───────────────────────────────────────────────────────────────
   ELIGIBILITY
─────────────────────────────────────────────────────────────── */

/* ⚠️ Eligibility ab PHONE par hai, account par nahi.

   Wajah asli data se aayi: 5,000 eligible accounts par sirf 4,869
   alag number hain. 123 numbers aise hain jinpar do ya zyada
   account hain — zyadatar ek hi insaan ke (ek hi naam, bas dobara
   sign-up kar liya). Account-wise dete to unhe do-do coupon mil
   jaate.

   Phone wahi `normalisePhone` se saaf hota hai jo registration ki
   duplicate rok use karti hai, taaki dono jagah "ek hi number" ka
   matlab ek jaisa rahe. */

/** Eligible accounts ko unke normalised phone par group karo.
 *
 *  Har group: { phone, accounts: [...], resolved }
 *    resolved true  = ek hi account, coupon seedha ban sakta hai
 *    resolved false = kai account, ADMIN chunega (hum nahi)
 *
 *  Bina phone (ya 10 digit se kam) wale accounts alag lautte hain —
 *  unka phone-wise coupon ban hi nahi sakta.
 */
const groupEligibleByPhone = async () => {
  const rows = await Registration.aggregate([
    { $match: { status: "paid", user: { $ne: null } } },
    { $sort: { createdAt: 1 } },
    {
      $group: {
        _id: "$user",
        firstEventSlug: { $first: "$eventSlug" },
        firstAt: { $first: "$createdAt" },
        count: { $sum: 1 },
      },
    },
    { $lookup: { from: "users", localField: "_id", foreignField: "_id", as: "u" } },
    { $unwind: { path: "$u", preserveNullAndEmptyArrays: true } },
    {
      $project: {
        _id: 0, userId: "$_id",
        name: "$u.name", email: "$u.email", phone: "$u.phone",
        firstEventSlug: 1, firstAt: 1, registrations: "$count",
      },
    },
  ]);

  const byPhone = new Map();
  const noPhone = [];

  for (const r of rows) {
    const phone = normalisePhone(r.phone);
    /* 10 digit se kam = bharosemand nahi. Registration ki rok bhi
       aise number ko chhod deti hai; hum bhi wahi karte hain. */
    if (phone.length !== 10) { noPhone.push(r); continue; }
    if (!byPhone.has(phone)) byPhone.set(phone, []);
    byPhone.get(phone).push(r);
  }

  const groups = [];
  for (const [phone, accounts] of byPhone) {
    accounts.sort((a, b) => new Date(a.firstAt) - new Date(b.firstAt));
    groups.push({ phone, accounts, resolved: accounts.length === 1 });
  }
  /* Purana runner pehle — jisne sabse pehle daudaa */
  groups.sort((a, b) => new Date(a.accounts[0].firstAt) - new Date(b.accounts[0].firstAt));

  return { groups, noPhone };
};

/** Kitne ALAG NUMBER eligible hain */
const countEligiblePhones = async () => {
  const { groups } = await groupEligibleByPhone();
  return groups.length;
};

/** Kitne alag user eligible hain (sirf ginti — bada data na khinche) */
const countEligible = async () => {
  const r = await Registration.aggregate([
    { $match: { status: "paid", user: { $ne: null } } },
    { $group: { _id: "$user" } },
    { $count: "n" },
  ]);
  return r[0]?.n || 0;
};

/**
 * Eligible users ki list, unki pehli qualifying registration ke saath.
 * @param limit 0 = sab
 */
const listEligible = async ({ limit = 0, skip = 0 } = {}) => {
  const pipeline = [
    { $match: { status: "paid", user: { $ne: null } } },
    { $sort: { createdAt: 1 } },
    {
      $group: {
        _id: "$user",
        firstEventSlug: { $first: "$eventSlug" },
        firstAt: { $first: "$createdAt" },
        count: { $sum: 1 },
      },
    },
    { $sort: { firstAt: 1 } },
  ];
  if (skip) pipeline.push({ $skip: skip });
  if (limit) pipeline.push({ $limit: limit });

  pipeline.push(
    { $lookup: { from: "users", localField: "_id", foreignField: "_id", as: "u" } },
    { $unwind: { path: "$u", preserveNullAndEmptyArrays: true } },
    {
      $project: {
        _id: 0,
        userId: "$_id",
        name: "$u.name",
        email: "$u.email",
        phone: "$u.phone",
        firstEventSlug: 1,
        firstAt: 1,
        registrations: "$count",
      },
    }
  );

  return Registration.aggregate(pipeline);
};

/* ───────────────────────────────────────────────────────────────
   COUPON BANANA — idempotent

   Ek user ka ek hi loyalty coupon. Dobara bulane par wahi coupon
   lautta hai, naya nahi banta. Profile har baar ye bula sakta hai
   aur kuch nahi bigdega.
─────────────────────────────────────────────────────────────── */
const ensureCoupon = async ({ userId, name, email, phone, campaign }) => {
  if (!userId) return { ok: false, reason: "No user account" };
  if (!campaign?._id) return { ok: false, reason: "No campaign" };

  /* Phone na mile to khud nikaal lo — caller har baar bheje, ye
     zaroori nahi, par ownerPhone bina coupon banana theek nahi:
     tab number-wali rok lagegi hi nahi. */
  let cleanPhone = normalisePhone(phone);
  if (cleanPhone.length !== 10) {
    const u = await User.findById(userId).select("phone").lean();
    cleanPhone = normalisePhone(u?.phone);
  }
  if (cleanPhone.length !== 10) {
    return { ok: false, reason: "No usable phone number" };
  }

  /* ⚠️ Rok ab CAMPAIGN ke andar hai.

     Pehle `{owner, kind}` par unique index tha — ek account, ek
     coupon, hamesha ke liye. Isliye agle campaign par purane coupon
     ko kheench kar naye campaign se jodna padta tha, jo nazuk kaam
     tha: percent, expiry, hold — sab haath se theek karo.

     Ab index `{owner, campaign}` aur `{ownerPhone, campaign}` par
     hai. Naye campaign ka matlab naya coupon. Purana jaisa hai
     waisa pada rehta hai — uska hisaab Registration par likha ja
     chuka hai, use chhune ki koi wajah nahi.

     Do jaanch, do index ki tarah:
       owner      — ek account ko do coupon na milein
       ownerPhone — ek INSAAN ko do account se do coupon na milein  */
  const existing = await Coupon.findOne({
    kind: "loyalty",
    campaign: campaign._id,
    $or: [{ owner: userId }, { ownerPhone: cleanPhone }],
  });

  if (existing) {
    /* Doosre account ka coupon isi number par pehle se hai */
    const mine = String(existing.owner || "") === String(userId);
    return { ok: true, coupon: existing, created: false, sibling: !mine };
  }

  const code = await makeUniqueCode(name);

  try {
    const coupon = await Coupon.create({
      code,
      kind: "loyalty",
      campaign: campaign._id,

      /* `value` normal package ka percent hai. T-shirt wala percent
         campaign par rehta hai — do jagah rakhte to ek din dono
         alag ho jaate. */
      discountType: "percent",
      value: campaign?.normalPercent ?? 10,
      maxDiscount: campaign?.maxDiscount || 0,

      owner: userId,
      ownerEmail: String(email || "").toLowerCase(),

      /* Ek insaan ke do account ho sakte hain. `owner` ek account
         pakadta hai, `ownerPhone` us insaan ko. Index dono par
         alag-alag lagta hai. */
      ownerPhone: cleanPhone,

      /* eventSlug khali — campaign tay karta hai kaunse events.
         Coupon par ek slug likh dete to agle event ke liye 5,000
         coupon badalne padte. */
      eventSlug: "",

      maxUses: 1,
      expiresAt: campaign?.expiresAt || null,
      note: campaign ? `Loyalty: ${campaign.name}` : "Loyalty",
    });

    return { ok: true, coupon, created: true };
  } catch (err) {
    /* Do request ek saath aayein to unique index ek ko rok dega —
       tab doosri ka bana hua coupon lauta do. */
    if (err?.code === 11000) {
      /* Dono index se takkar ho sakti hai — owner wale se bhi,
         phone wale se bhi. Isliye dono se dhoondho, warna phone
         par takkar hone par hum "fail" keh dete jabki coupon ban
         chuka hota. */
      const again = await Coupon.findOne({
        kind: "loyalty",
        campaign: campaign._id,
        $or: [{ owner: userId }, { ownerPhone: cleanPhone }],
      });
      if (again) {
        const mine = String(again.owner || "") === String(userId);
        return { ok: true, coupon: again, created: false, sibling: !mine };
      }
    }
    return { ok: false, reason: err.message };
  }
};

/* ───────────────────────────────────────────────────────────────
   CHHOOT KA HISAAB — hamesha server par

   ⚠️ `hasTshirt` backend ke package config se aata hai
   (`resolveSelection().isMedalOnly`), frontend se nahi.
─────────────────────────────────────────────────────────────── */
const quote = async ({ code, userId, email, eventSlug, amount, hasTshirt }) => {
  const clean = String(code || "").trim().toUpperCase();
  if (!clean) return { ok: false, message: "Please enter a code." };

  const coupon = await Coupon.findOne({ code: clean, kind: "loyalty" });
  if (!coupon) return { ok: false, notLoyalty: true };

  /* ── Maalik ki jaanch ──
     Sabse zaroori niyam: coupon sirf uske maalik ka. Code pata hone
     se kuch nahi hota. User id se milate hain, email se nahi —
     email badla ja sakta hai. */
  if (!userId || String(coupon.owner) !== String(userId)) {
    return { ok: false, message: "This coupon belongs to a different account." };
  }

  if (!coupon.active) return { ok: false, message: "This coupon has been switched off." };
  if (coupon.usedCount >= coupon.maxUses) {
    return { ok: false, message: "You have already used this coupon." };
  }
  if (coupon.expiresAt && coupon.expiresAt < new Date()) {
    return { ok: false, message: "This coupon has expired." };
  }

  /* Kisi aur checkout mein roka hua? Apna hi ho to theek. */
  if (coupon.reservedAt && coupon.reservedFor) {
    const stale = Date.now() - coupon.reservedAt.getTime() > RESERVE_MINUTES * 60 * 1000;
    const mine = String(coupon.reservedFor) === String(userId);
    if (!stale && !mine) {
      return { ok: false, message: "This coupon is already being used in another checkout." };
    }
  }

  const campaign = coupon.campaign ? await LoyaltyCampaign.findById(coupon.campaign) : null;
  if (!campaign) return { ok: false, message: "This offer is not available right now." };

  const live = campaign.isLive();
  if (!live.ok) return { ok: false, message: live.reason };

  if (!campaign.coversEvent(eventSlug)) {
    return { ok: false, message: "This coupon is not valid for this event." };
  }

  const { percent, discount } = campaign.discountFor({ amount, hasTshirt });
  if (discount < 1) return { ok: false, message: "This coupon does not reduce this amount." };

  return { ok: true, coupon, campaign, percent, discount, code: coupon.code };
};

/* ───────────────────────────────────────────────────────────────
   ROK LAGAO — checkout shuru hote hi

   ⚠️ Ek hi atomic findOneAndUpdate. Do request ek saath aayein to
   Mongo ek hi ko jeetne deta hai.

   Shart: coupon abhi tak use na hua ho, aur ya to rok lagi hi na
   ho, ya purani rok expire ho chuki ho, ya rok isi user ki ho.
─────────────────────────────────────────────────────────────── */
const reserve = async ({ code, userId, orderId }) => {
  const cutoff = new Date(Date.now() - RESERVE_MINUTES * 60 * 1000);

  const updated = await Coupon.findOneAndUpdate(
    {
      code: String(code).toUpperCase(),
      kind: "loyalty",
      owner: userId,
      active: true,
      $expr: { $lt: ["$usedCount", "$maxUses"] },
      $or: [
        { reservedAt: null },
        { reservedAt: { $lt: cutoff } },         // purani rok — chhod do
        { reservedFor: userId },                 // apni hi rok
      ],
    },
    { $set: { reservedFor: userId, reservedOrderId: String(orderId || ""), reservedAt: new Date() } },
    { new: true }
  );

  return updated
    ? { ok: true, coupon: updated }
    : { ok: false, message: "This coupon is already being used in another checkout." };
};

/** Rok hata do — payment fail, cancel, ya window band. */
const release = async ({ code, orderId }) => {
  if (!code) return;
  const where = { code: String(code).toUpperCase(), kind: "loyalty" };

  /* orderId diya ho to sirf USI checkout ki rok hatao. Warna agar
     user ne doosra checkout shuru kar diya ho, to purane ka cancel
     naye ki rok hata deta. */
  if (orderId) where.reservedOrderId = String(orderId);

  await Coupon.updateOne(where, {
    $set: { reservedFor: null, reservedOrderId: "", reservedAt: null },
  }).catch(() => {});
};

/** Bina paise ke padi purani rok chhodo — har checkout se pehle. */
const sweepReservations = async (minutes = RESERVE_MINUTES) => {
  const cutoff = new Date(Date.now() - minutes * 60 * 1000);
  const r = await Coupon.updateMany(
    { kind: "loyalty", reservedAt: { $ne: null, $lt: cutoff }, $expr: { $lt: ["$usedCount", "$maxUses"] } },
    { $set: { reservedFor: null, reservedOrderId: "", reservedAt: null } }
  );
  return r.modifiedCount || 0;
};

/** Profile par dikhane ke liye coupon ki haalat. */
const statusOf = (coupon, campaign) => {
  if (!coupon) return "none";
  if (coupon.usedCount >= coupon.maxUses) return "used";
  if (!coupon.active) return "disabled";
  if (coupon.expiresAt && coupon.expiresAt < new Date()) return "expired";
  if (campaign) {
    const live = campaign.isLive();
    if (!live.ok) return "inactive";
  }
  if (coupon.reservedAt &&
      Date.now() - coupon.reservedAt.getTime() <= RESERVE_MINUTES * 60 * 1000) {
    return "reserved";
  }
  return "active";
};

/* ───────────────────────────────────────────────────────────────
   COUPON KI CHITTHI

   ⚠️ Coupon banna aur email jaana DO ALAG kaam hain.

   Ye function coupon nahi banata. Agar Brevo down ho ya email
   bounce kare, to coupon phir bhi bana rehta hai aur profile par
   dikhta hai — banda bina email ke bhi use kar sakta hai.

   Ek hi chitthi: subject `ONCE_ONLY` list mein hai, aur EmailLog
   ka unique index duplicate rok deta hai.
─────────────────────────────────────────────────────────────── */
const sendCouponEmail = async ({ coupon, user, campaign, events = [] }) => {
  if (!user?.email) return { ok: false, reason: "no email" };

  const sendEmail = require("./sendEmail");
  const template = require("./emailTemplates/loyaltyCoupon");

  const subject = "Your Valley Run reward is here";

  /* ⚠️ Pehle jagah PAKDO, phir bhejo.

     `sendEmail` chhoot jaane par bhi chup-chaap success lauta
     deta hai. Us par bharosa karte to admin ko "2 sent" dikhta
     jabki ek bhi nahi gayi — aur wo samajhta ki log ko do-do
     chitthi gayi hain.

     `claimOnce` false lautaye matlab kisi ne pehle hi bhej di. */
  const mine = await sendEmail.claimOnce({ to: user.email, subject });
  if (!mine) return { ok: false, alreadySent: true, reason: "already sent" };

  try {
    /* ⚠️ `sendEmail` ka jawab PADHNA zaroori hai.

       Wo true/false lautata hai — Brevo ne li ya nahi. Pehle hum
       use phenk kar seedha ok:true keh dete the, to Brevo reject
       bhi kar de to admin ko "sent" dikhta. Ginti jhooth bolti.

       Ab jo sach mein gayi wahi gini jaati hai. Nahi gayi to
       sendEmail khud jagah chhod deta hai, isliye agli koshish
       dobara bhej sakti hai. */
    const delivered = await sendEmail({
      allowRepeat: true,   // jagah upar pakad li, dobara mat jaancho
      to: user.email,
      subject,
      html: template({
        name: user.name,
        code: coupon.code,
        offer: campaign ? {
          normalPercent: campaign.normalPercent,
          tshirtPercent: campaign.tshirtPercent,
          expiresAt: campaign.expiresAt,
          events,
        } : null,
      }),
    });
    if (!delivered) return { ok: false, reason: "email provider refused it" };
    return { ok: true };
  } catch (err) {
    /* Bhejne mein fail — jagah chhod do, taaki agli koshish ho sake */
    await sendEmail.releaseClaim?.({ to: user.email, subject }).catch(() => {});

    /* Nigal lete hain — coupon pehle se bana hua hai aur profile
       par dikh raha hai. Email na jaana kaam rokne ki wajah nahi. */
    return { ok: false, reason: err.message };
  }
};

/* ───────────────────────────────────────────────────────────────
   BHAI-ACCOUNT KA SANDESH

   ⚠️ Ye function coupon ka CODE kabhi nahi lautata.

   Haalat: ek insaan ke do account hain (ek hi number par). Coupon
   ek par bana. Doosre se login karke wo apna reward dhoondhta hai.

   Code dikha dena sabse bura hota: wo copy karke checkout par
   lagata, aur reject ho jaata — kyunki redemption `owner` ki user
   id se bandha hai. Isliye sirf itna batate hain ki reward
   maujood hai, aur support ka raasta de dete hain.
─────────────────────────────────────────────────────────────── */
const siblingCoupon = async ({ userId, campaign }) => {
  if (!userId || !campaign?._id) return null;

  const u = await User.findById(userId).select("phone").lean();
  const phone = normalisePhone(u?.phone);
  if (phone.length !== 10) return null;

  const c = await Coupon.findOne({
    kind: "loyalty",
    campaign: campaign._id,
    ownerPhone: phone,
  }).select("owner createdAt").lean();          // code jaan-boojh kar nahi

  if (!c) return null;
  if (String(c.owner) === String(userId)) return null;   // apna hi hai

  return { exists: true, phoneTail: phone.slice(-4) };
};

/* Is user ka number kisi AUR eligible account par bhi hai?

   ⚠️ Sirf "do account ek number par" kaafi nahi — doosre account
   ki apni paid registration bhi honi chahiye. Warna ek dummy
   account bana kar kisi ka bhi coupon rokna aasaan ho jaata.

   true matlab: ye group admin ke faisle ka intezaar kar raha hai,
   aur iska coupon apne aap nahi banna chahiye. */
const phoneSharedWithOther = async (userId) => {
  const me = await User.findById(userId).select("phone").lean();
  const phone = normalisePhone(me?.phone);
  if (phone.length !== 10) return false;

  const { groups } = await groupEligibleByPhone();
  const group = groups.find((g) => g.phone === phone);
  if (!group) return false;

  return group.accounts.length > 1;
};

module.exports = {
  phoneSharedWithOther,
  sendCouponEmail,
  RESERVE_MINUTES,
  makeUniqueCode,
  countEligible,
  countEligiblePhones,
  groupEligibleByPhone,
  siblingCoupon,
  listEligible,
  ensureCoupon,
  quote,
  reserve,
  release,
  sweepReservations,
  statusOf,
};
