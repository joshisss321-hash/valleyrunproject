const mongoose = require("mongoose");

/* ═══════════════════════════════════════════════════════════════
   LOYALTY CAMPAIGN — lautne wale runners ka offer

   Ek campaign = "in events par, in logon ko, itni chhoot".

   Alag model isliye ki agli baar (Independence Day, Holi) admin
   ko sirf naya campaign banana pade — code chhune ki zaroorat na
   ho. Coupon khud ek hi baar banta hai aur campaign se judta hai.

   ⚠️ Chhoot ki dar YAHAN rehti hai, coupon par nahi.
   Wajah: admin ne 10% se 12% karna ho to ek jagah badalna chahiye,
   4,999 coupon par nahi. Par jo coupon REDEEM ho chuka hai uska
   hisaab Registration par likha ja chuka hai — wo kabhi nahi
   badalta, chahe campaign ki dar baad mein badle.
   ═══════════════════════════════════════════════════════════════ */

const loyaltyCampaignSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },

    /* Kin events par chalega. Khali list = kisi par nahi (jaan-bujh
       kar — "khali matlab sab" yahan khatarnak hota: galti se poore
       site par chhoot lag jaati). */
    eventSlugs: { type: [String], default: [] },

    /* ── Do darein, do tarah ke package ──
       Normal (sirf medal) aur T-shirt wala. Yahi do, aur koi tier
       nahi. */
    normalPercent: { type: Number, default: 10, min: 0, max: 100 },
    tshirtPercent: { type: Number, default: 16, min: 0, max: 100 },

    /* 0 = koi cap nahi. Bade package par chhoot ki hadd ke liye. */
    maxDiscount: { type: Number, default: 0, min: 0 },

    startsAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },

    /* Default BAND. Campaign banane aur use chalu karne ke beech
       admin ko dekhne ka mauka milna chahiye. */
    active: { type: Boolean, default: false },

    note: { type: String, default: "" },

    /* Kisne kya badla — audit. Chhoot ki dar paisa hai; uska
       record rehna chahiye. */
    history: {
      type: [
        {
          _id: false,
          what: { type: String, default: "" },
          by: { type: String, default: "" },
          at: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },

    /* ── Shared-phone groups jo admin ne chhod diye ──

       Normalised numbers. Is campaign mein inpar coupon nahi
       banega. Campaign par rakha hai, global nahi — agle campaign
       mein admin dobara faisla kar sakta hai. */
    skippedPhones: { type: [String], default: [] },

    /* ── Campaign ki kaarguzari — sirf GINTI ──

       ⚠️ Yahan kabhi koi coupon code, email ya user id nahi aati.
       Sirf counters. Isliye ye data public endpoint se badh sakta
       hai bina kisi ki niji jaankari khole.

       Registration ki ginti yahan nahi rakhte — wo Registration
       collection se seedhi nikalti hai (loyaltyPercent > 0), jo
       hamesha sach hoti hai. Counter dohra ho sakta hai. */
    stats: {
      bannerViews:   { type: Number, default: 0 },
      ctaClicks:     { type: Number, default: 0 },
      pageViews:     { type: Number, default: 0 },
      copyClicks:    { type: Number, default: 0 },
      validateOk:    { type: Number, default: 0 },
      validateFail:  { type: Number, default: 0 },
    },
  },
  { timestamps: true }
);

/** Campaign abhi chal raha hai? */
loyaltyCampaignSchema.methods.isLive = function (now = new Date()) {
  if (!this.active) return { ok: false, reason: "This offer is not active." };
  if (this.startsAt && now < this.startsAt) return { ok: false, reason: "This offer has not started yet." };
  if (this.expiresAt && now > this.expiresAt) return { ok: false, reason: "This offer has ended." };
  if (!this.eventSlugs?.length) return { ok: false, reason: "This offer is not set up for any event yet." };
  return { ok: true };
};

/** Is event par chalega? */
loyaltyCampaignSchema.methods.coversEvent = function (slug) {
  return (this.eventSlugs || []).includes(String(slug || ""));
};

/**
 * Kitni chhoot.
 *
 * ⚠️ `hasTshirt` backend ke package config se aata hai
 * (`resolveSelection().isMedalOnly`), frontend ke kisi label ya
 * flag se nahi. Warna koi bhi 16% maang leta.
 */
loyaltyCampaignSchema.methods.discountFor = function ({ amount, hasTshirt }) {
  const base = Number(amount) || 0;
  if (base <= 0) return { percent: 0, discount: 0 };

  const percent = hasTshirt ? this.tshirtPercent : this.normalPercent;
  let discount = Math.round((base * percent) / 100);

  if (this.maxDiscount > 0) discount = Math.min(discount, this.maxDiscount);

  // Kabhi poora free nahi, aur kabhi minus nahi
  discount = Math.max(0, Math.min(discount, base - 1));

  return { percent, discount };
};

module.exports = mongoose.model("LoyaltyCampaign", loyaltyCampaignSchema);
