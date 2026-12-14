const Registration = require("../models/Registration");
const OrderKit = require("../models/OrderKit");
const { applyKit } = require("./eventPackages");
const { generateBib } = require("./bib");
const { markCouponUsed, creditReferral } = require("./referral");
const sendEmail = require("./sendEmail");

/* ── Marketing attribution ──────────────────────────────────────
   Order banate waqt tay ho chuki thi aur OrderAttribution mein
   orderId ke saath rakhi thi. Yahan bas uthani hai.

   ⚠️ Ye kabhi throw nahi karti. Attribution ek hisaab-kitaab ki
   cheez hai; kisi ka paisa kat chuka hai aur uski registration
   isliye nahi ruk sakti ki hum ginn nahi paaye. Na mile to
   registration bina attribution ke banti hai — bilkul waise jaise
   is feature se pehle banti thi.                                   */
const pickAttribution = async (orderId, eventId) => {
  if (!orderId) return null;
  try {
    const OrderAttribution = require("../models/OrderAttribution");
    const row = await OrderAttribution.findOne({ orderId }).lean();
    if (!row) return null;

    /* Event ka dobara milaan — order ke baad kuch badal gaya ho to
       bhi galat influencer ko credit na chale jaye. */
    const influencer =
      row.influencer && String(row.event || "") === String(eventId || "")
        ? row.influencer
        : null;

    return {
      influencer,
      code:     influencer ? row.code : "",
      source:   row.source   || "",
      medium:   row.medium   || "",
      campaign: row.campaign || "",
      content:  row.content  || "",
      term:     row.term     || "",
      firstTouchSource:   row.firstTouchSource   || "",
      firstTouchMedium:   row.firstTouchMedium   || "",
      firstTouchCampaign: row.firstTouchCampaign || "",
      lastTouchSource:    row.lastTouchSource    || "",
      lastTouchMedium:    row.lastTouchMedium    || "",
      lastTouchCampaign:  row.lastTouchCampaign  || "",
      paidAmount: Number(row.payable) || 0,
      at: new Date(),
    };
  } catch (err) {
    console.error("attribution uthane mein dikkat (registration par asar nahi):", err.message);
    return null;
  }
};

/**
 * Payment ke baad registration banata hai — BIB, coupon usage aur
 * referral credit sab ek jagah.
 *
 * verify-payment aur webhook DONO isko call karte hain. Agar dono
 * ek saath chalein to `{user, event}` ka unique index duplicate rok
 * deta hai, aur side-effects (coupon/referral) sirf ek baar chalte hain.
 */
const completeRegistration = async ({
  user,
  event,
  paymentId,
  orderId       = "",
  category      = "General",
  amountPaid    = 0,
  couponCode    = "",
  discountAmount = 0,
  referrerId    = null,
}) => {
  // Pehle se hai? Kuch mat karo.
  const existing = await Registration.findOne({ user: user._id, event: event._id });
  if (existing) {
    console.log("⚠️ Already registered:", user.email, event.slug);
    return { registration: existing, created: false };
  }

  const bibNumber = await generateBib(event.slug);

  // Order ke waqt tay hui attribution — na mile to null, aur sab
  // waise hi chalta hai jaise pehle chalta tha
  const attribution = await pickAttribution(orderId, event._id);

  /* ── Package ka parcha ────────────────────────────────────
     Order banate waqt likha gaya tha. verify-payment aur webhook
     DONO yahi function call karte hain, isliye dono ko package aur
     size mil jaata hai — aur webhook ki file chhuni nahi padti.

     Na mile (yaani Medal Only) to neeche sab kuch bilkul waise hi
     chalta hai jaise aaj tak chal raha hai.

     Daam bhi yahin se: `amountPaid` jo bheja gaya hai wo event.price
     se bana hai, aur kit ka daam usse alag hai. Dobara hisaab lagane
     se record jhootha ho jaata. */
  let kit = null;
  try {
    kit = orderId ? await OrderKit.findOne({ orderId }).lean() : null;
  } catch (err) {
    console.error("⚠️ OrderKit padhne mein dikkat:", err.message);
  }

  const finalAmount = kit ? kit.payable : amountPaid;

  let registration;
  try {
    registration = await Registration.create({
      user:        user._id,
      event:       event._id,
      eventSlug:   event.slug,
      category,
      paymentId,
      orderId,
      amount:      finalAmount,
      ...(kit ? {
        packageId:    kit.packageId,
        packageLabel: kit.packageLabel,
        tshirtSize:   kit.tshirtSize || "",
      } : {}),
      status:      "paid",
      medalStatus: "pending",
      bibNumber,
      couponCode,
      discountAmount,
      ...(attribution ? { attribution } : {}),
      statusHistory: [{ status: "pending", note: "Registration confirmed", at: new Date() }],
    });
  } catch (err) {
    // E11000 = doosra path (webhook/verify) ne milliseconds pehle bana diya
    if (err.code === 11000) {
      const race = await Registration.findOne({ user: user._id, event: event._id });
      console.log("⚠️ Race avoided, registration already exists:", user.email);
      return { registration: race, created: false };
    }
    throw err;
  }

  console.log(`✅ Registration saved: ${user.email} | ${event.slug} | ${bibNumber}`);

  /* ── Ab stock sach mein ghatao ───────────────────────────
     Registration ban jaane ke BAAD, pehle nahi: order ulta hota to
     registration fail hone par stock ghat chuka hota.

     `held → applied` ka flip atomic hai, isliye webhook aur verify
     dono ek saath aa jaayein to bhi ye ek hi baar chalta hai. Upar
     wala `existing` waala raasta yahan tak aata hi nahi, to dobara
     ghatne ka sawaal hi nahi. */
  if (kit && kit.status === "held") {
    try {
      await applyKit(orderId);
    } catch (err) {
      /* Stock ki ginti bigadna bura hai, par registration ban chuki
         hai aur paisa aa chuka hai — use rokna usse zyada bura
         hoga. Shor machao, aage badho. */
      console.error(`❌ Kit stock apply fail (${orderId}):`, err.message);
    }
  }

  // ── Side-effects: sirf pehli baar, aur inme se koi fail ho to
  //    registration par asar nahi padta (dono khud errors nigalte hain)
  if (couponCode) {
    await markCouponUsed({
      couponCode,
      userId:   user._id,
      email:    user.email,
      orderId,
      discount: discountAmount,
    });
  }

  /* Streak challenge hai to enrollment bana do — window aaj hi tay ho
     jaana chahiye. Fail ho jaye to bhi registration surakshit hai: paisa
     kat chuka hai, aur enrollment baad mein ban sakti hai. */
  if (event.challengeType === "streak") {
    try {
      const { createStreakEnrollment } = require("./streakEnroll");
      await createStreakEnrollment({ user, event, registration, optionLabel: category });
    } catch (err) {
      console.error("❌ Streak enrollment nahi bani:", user.email, event.slug, err.message);
    }
  }

  if (referrerId) {
    // Is user ko permanently mark karo — ek hi baar referral discount milta hai
    if (!user.referredBy) {
      try {
        user.referredBy     = referrerId;
        user.referredByCode = couponCode;
        await user.save();
      } catch (err) {
        console.error("❌ referredBy set nahi hua:", err.message);
      }
    }

    await creditReferral({
      referrerId,
      refereeEmail: user.email,
      refereeName:  user.name,
    });
  }

  /* ── Confirmation email ──────────────────────────────────
     Yahan se isliye bhejte hain ki verify-payment aur webhook DONO
     yahi function call karte hain. Pehle dono apni-apni copy se
     bhejte the — do alag HTML, aur T-shirt ki line ek mein jud kar
     doosri mein reh gayi thi.

     Ab ek hi template, aur webhook ki file chhue bina uski email
     bhi theek. Webhook apni purani email abhi bhi bhejne ki koshish
     karta hai, par `sendEmail` ka duplicate guard use rok deta hai
     (wahi guard Razorpay ke webhook retries se bhi bachata hai).

     Sirf tab jab registration SACH MEIN ab bani ho — `existing`
     wala raasta upar hi laut jaata hai, to dobara email nahi. */
  try {
    const { registrationConfirmed } = require("./emailTemplates/registrationConfirmed");
    const mail = registrationConfirmed({
      event,
      name: user.name || "Runner",
      paymentId,
      registration,
    });

    /* Email ke liye registration rokna nahi hai — paisa aa chuka
       hai aur entry ban chuki hai. Isliye await nahi, aur fail
       hone par sirf shor. */
    sendEmail({ to: user.email, subject: mail.subject, html: mail.html })
      .catch((err) => console.error("❌ Confirmation email fail:", err.message));
  } catch (err) {
    console.error("❌ Confirmation email ban hi nahi payi:", err.message);
  }

  return { registration, created: true };
};

module.exports = { completeRegistration };
