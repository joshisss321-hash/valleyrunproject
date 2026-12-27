const mongoose = require("mongoose");

/**
 * Discount coupon.
 *
 * Teen kism ke coupons:
 *  - "referral_welcome" : jo naya banda kisi ke code se aaya — 5% instant
 *  - "referral_reward"  : referrer ko 3 paid referrals ke baad — 6%
 *  - "manual"           : admin ka banaya hua (EARLYBIRD etc.)
 *
 * `owner` set ho to coupon sirf usi user ka email use kar sakta hai.
 */
const couponSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },

    kind: {
      type: String,
      enum: ["referral_welcome", "referral_reward", "manual", "loyalty"],
      default: "manual",
    },

    /* ── Loyalty wale coupon ke liye ──
       Baaki sab kind par ye khali rehte hain. */

    campaign: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "LoyaltyCampaign",
      default: null,
    },

    discountType: {
      type: String,
      enum: ["percent", "flat"],
      default: "percent",
    },

    // percent ho to 6 = 6%, flat ho to 50 = ₹50
    value: { type: Number, required: true, min: 0 },

    // percent discount pe max cap (0 = koi cap nahi)
    maxDiscount: { type: Number, default: 0 },

    // Itne amount se upar hi lagega (0 = koi limit nahi)
    minAmount: { type: Number, default: 0 },

    // ── Kaun use kar sakta hai ────────────────────────────
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    ownerEmail: { type: String, default: "", lowercase: true, trim: true },

    /* ── Normalised phone — loyalty ka asli maalik ──

       ⚠️ Owner ab bhi ek hi account hai (`owner`). Ye field uske
       alawa isliye hai ki ek hi insaan ke do account ho sakte hain
       (ek hi number par), aur use do coupon nahi milne chahiye.

       Hamesha `utils/tracking.normalisePhone` se bhara jaata hai —
       wahi function jo registration ki duplicate rok use karti hai,
       taaki dono jagah "ek hi number" ka matlab ek jaisa rahe. */
    ownerPhone: { type: String, default: null },

    // Khaali = sabhi events pe chalega
    eventSlug: { type: String, default: "" },

    // ── Usage limits ──────────────────────────────────────
    maxUses:   { type: Number, default: 1 },
    usedCount: { type: Number, default: 0 },

    usedBy: {
      type: [
        {
          _id:      false,
          user:     { type: mongoose.Schema.Types.ObjectId, ref: "User" },
          email:    { type: String, default: "" },
          orderId:  { type: String, default: "" },
          discount: { type: Number, default: 0 },
          at:       { type: Date, default: Date.now },
        },
      ],
      default: [],
    },

    active:    { type: Boolean, default: true },
    expiresAt: { type: Date, default: null },

    /* ═══ RESERVATION ═══

       Coupon "use hua" tabhi ginta hai jab paisa sach mein aa
       jaye (markCouponUsed, completeRegistration se). Par uske
       pehle ek khatra hai:

       Ek hi coupon se do checkout ek saath shuru ho jayein, dono
       Razorpay order ban jayein, aur dono paid ho jayein — to ek
       hi coupon do baar chhoot de dega.

       Isliye checkout shuru hote hi coupon par rok lag jaati hai.
       Rok 20 minute ki hai (Razorpay ka window ~15 min). Payment
       fail / cancel / window band — rok turant hat jaati hai. Aur
       jo rok bina paise ke pad gayi, wo apne aap chhoot jaati hai.

       ⚠️ Rok lagana ek hi atomic findOneAndUpdate hai — do request
       ek saath aayein to ek hi jeetegi. */
    reservedFor:     { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    reservedOrderId: { type: String, default: "" },   // Razorpay order id
    reservedAt:      { type: Date, default: null },

    note: { type: String, default: "" },
  },
  { timestamps: true }
);

couponSchema.index({ ownerEmail: 1, active: 1 });

/* ── Ek user, ek loyalty coupon — DATABASE ki guarantee ──

   Sirf application mein "pehle dhoondho phir banao" likhna kaafi
   nahi: do request ek saath aayein to dono ko "nahi mila" dikhta
   hai aur dono bana deti hain.

   `partialFilterExpression` isliye ki ye rok SIRF loyalty par
   lage. Referral coupons mein ek hi owner ke kai coupon ho sakte
   hain (purane use ho chuke + naya) — unhe nahi rokna. */
/* ⚠️ Rok CAMPAIGN ke daayre mein hai, hamesha ke liye nahi.

   Pehle `{owner, kind}` par thi — matlab ek account ko zindagi mein
   ek hi loyalty coupon milta. Agle event par admin "Generate"
   dabata aur kuch na banta.

   Ab `campaign` saath hai: is campaign mein ek, agle campaign mein
   naya. Purane coupon chhede bina nayi offer chal jaati hai. */
couponSchema.index(
  { owner: 1, campaign: 1 },
  { unique: true, partialFilterExpression: { kind: "loyalty", owner: { $type: "objectId" } } }
);

/* ── Ek NUMBER, ek coupon — DATABASE ki guarantee ──

   Sirf application mein "pehle dhoondho phir banao" likhna kaafi
   nahi: do request ek saath aayein to dono ko "nahi mila" dikhta
   hai aur dono bana deti hain.

   Ye upar wale se alag kaam karta hai: upar wala ek ACCOUNT ko do
   coupon lene se rokta hai, ye ek NUMBER ko. Ek insaan ke do
   account ho sakte hain — rok dono jagah chahiye.

   `partialFilterExpression` isliye ki ye sirf loyalty par lage.
   Referral coupons mein ek hi owner ke kai coupon ho sakte hain. */
couponSchema.index(
  { ownerPhone: 1, campaign: 1 },
  { unique: true, partialFilterExpression: { kind: "loyalty", ownerPhone: { $type: "string" } } }
);

/* Sweep: rok lagi padi hui coupons dhoondhna */
couponSchema.index({ reservedAt: 1 });

/**
 * Coupon abhi use ho sakta hai ya nahi.
 * Amount aur email dono optional — sirf availability check ke liye bhi call kar sakte ho.
 */
/** Bina paise ke rok kitni der tak. Razorpay ka window ~15 min. */
const RESERVE_MINUTES = 20;

couponSchema.methods.checkUsable = function ({ email, amount, eventSlug, userId } = {}) {
  if (!this.active) {
    return { ok: false, message: "This coupon is no longer active" };
  }

  if (this.expiresAt && this.expiresAt < new Date()) {
    return { ok: false, message: "This coupon has expired" };
  }

  if (this.usedCount >= this.maxUses) {
    return { ok: false, message: "This coupon has already been used" };
  }

  /* Kisi aur ke checkout mein roka hua hai. Apne hi checkout mein
     roka ho to rokna nahi — warna customer page refresh kare aur
     apna hi coupon na laga paaye. */
  if (this.reservedAt && this.reservedFor) {
    const stale = Date.now() - this.reservedAt.getTime() > RESERVE_MINUTES * 60 * 1000;
    const mine  = userId && String(this.reservedFor) === String(userId);
    if (!stale && !mine) {
      return { ok: false, message: "This coupon is being used in another checkout right now." };
    }
  }

  if (this.ownerEmail && email && this.ownerEmail !== String(email).toLowerCase()) {
    return { ok: false, message: "This coupon belongs to a different account" };
  }

  if (this.eventSlug && eventSlug && this.eventSlug !== eventSlug) {
    return { ok: false, message: "This coupon is not valid for this event" };
  }

  if (amount != null && this.minAmount > 0 && amount < this.minAmount) {
    return { ok: false, message: `This coupon applies on orders above ₹${this.minAmount}` };
  }

  return { ok: true };
};

/** Discount rupees mein — kabhi amount se zyada nahi hoga. */
couponSchema.methods.calcDiscount = function (amount) {
  const base = Number(amount) || 0;
  if (base <= 0) return 0;

  let discount =
    this.discountType === "percent"
      ? Math.round((base * this.value) / 100)
      : Math.round(this.value);

  if (this.maxDiscount > 0) discount = Math.min(discount, this.maxDiscount);

  // Kabhi poora amount free na ho jaye — kam se kam ₹1 charge
  return Math.max(0, Math.min(discount, base - 1));
};

couponSchema.statics.RESERVE_MINUTES = RESERVE_MINUTES;

module.exports = mongoose.model("Coupon", couponSchema);
