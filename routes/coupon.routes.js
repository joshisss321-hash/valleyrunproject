const express = require("express");
const router  = express.Router();

const Event = require("../models/Event");
const { resolveDiscount } = require("../utils/referral");
const { optionalUser } = require("../middleware/userAuth");
const loyalty = require("../utils/loyalty");
const pkgs = require("../utils/eventPackages");

/* ═══════════════════════════════════════════════════════════
   POST /api/coupon/validate
   Body: { code, eventSlug, email }

   Amount SERVER se aata hai (Event.price) — client jo bheje
   usse koi farak nahi padta. Ye checkout se pehle sirf preview
   hai; asli discount create-order mein dobara compute hota hai.
═══════════════════════════════════════════════════════════ */
router.post("/validate", optionalUser, async (req, res) => {
  try {
    const { code, eventSlug, email, packageId, tshirtSize, designId } = req.body;

    if (!code || !String(code).trim()) {
      return res.status(400).json({ success: false, message: "Please enter a coupon code" });
    }

    const event = await Event.findOne({ slug: eventSlug });
    if (!event) {
      return res.status(404).json({ success: false, message: "Event not found" });
    }

    /* ── Daam SERVER se, package ke hisaab se ──

       Pehle yahan hamesha `event.price` (medal only) lagta tha.
       Ab loyalty ki do darein hain, aur T-shirt wali tabhi lagti
       hai jab package sach mein T-shirt ka ho — isliye poora
       selection resolve karna padta hai.

       ⚠️ `hasTshirt` yahi se aata hai, client ke kisi flag se
       nahi. Warna koi bhi 16% maang leta. */
    const selection = await pkgs.resolveSelection({
      event, packageId, tshirtSize, designId,
    }).catch(() => null);

    const amount = selection?.ok
      ? Number(selection.price) || 0
      : Number(event.price) || 0;

    const hasTshirt = !!(selection?.ok && !selection.isMedalOnly);

    /* ── 1. Loyalty coupon? ── */
    const lq = await loyalty.quote({
      code,
      userId: req.user?._id,
      email,
      eventSlug,
      amount,
      hasTshirt,
    });

    if (lq.ok) {
      return res.json({
        success:        true,
        code:           lq.code,
        kind:           "loyalty",
        percent:        lq.percent,
        discount:       lq.discount,
        originalAmount: amount,
        finalAmount:    amount - lq.discount,
        hasTshirt,
        message:        `${lq.percent}% off for returning runners`,
      });
    }

    if (!lq.notLoyalty) {
      /* Loyalty tha par chala nahi. Login hi nahi hai to alag
         jawab, taaki frontend "sign in" ka raasta dikha sake. */
      if (!req.user) {
        return res.status(401).json({
          success: false,
          code: "LOGIN_REQUIRED",
          message: "Please sign in with the account that received this coupon.",
        });
      }
      return res.status(400).json({ success: false, message: lq.message });
    }

    /* ── 2. Purana raasta — referral / manual ──
       Inpar coupon sirf medal wale hisse par lagta hai, jaisa
       pehle se tha. Ek line nahi badli. */
    const legacyBase = selection?.ok && !selection.isMedalOnly
      ? selection.medalPart
      : amount;

    const result = await resolveDiscount({
      code,
      email,
      amount: legacyBase,
      eventSlug,
    });

    if (!result.ok) {
      return res.status(400).json({ success: false, message: result.message });
    }

    res.json({
      success:        true,
      code:           result.couponCode,
      kind:           result.kind,
      discount:       result.discount,
      originalAmount: amount,
      finalAmount:    amount - result.discount,
      message:        result.message,
    });
  } catch (err) {
    console.error("coupon validate error:", err);
    res.status(500).json({ success: false, message: "We could not check that coupon" });
  }
});

/* ═══════════════════════════════════════════════════════════
   GET /api/coupon/rewards-offer   (public, bina login)

   Homepage banner, event page promo — sabko yahi se number milte
   hain. Isliye:

   ⚠️ Yahan KOI coupon code nahi jaata. Na kisi ka, na namuna.
   Sirf campaign ki darein aur event ke naam. Code sirf
   /api/profile/loyalty se milta hai, apne token ke saath.

   Campaign band ho to `live: false` — tab banner dikhta hi nahi,
   taaki band offer ka wada na ho.
═══════════════════════════════════════════════════════════ */
router.get("/rewards-offer", async (req, res) => {
  try {
    const LoyaltyCampaign = require("../models/LoyaltyCampaign");

    const campaign = await LoyaltyCampaign.findOne({ active: true })
      .sort({ createdAt: -1 });

    /* Band, ya koi event hi nahi — banner mat dikhao */
    if (!campaign || !campaign.isLive() || !campaign.eventSlugs?.length) {
      return res.json({ success: true, live: false });
    }

    const events = await Event.find({ slug: { $in: campaign.eventSlugs } })
      .select("title slug price isRegistrationOpen")
      .lean();

    res.json({
      success: true,
      live: true,
      normalPercent: campaign.normalPercent,
      tshirtPercent: campaign.tshirtPercent,
      maxPercent: Math.max(campaign.normalPercent, campaign.tshirtPercent),
      expiresAt: campaign.expiresAt || null,
      events: events.map((e) => ({
        title: e.title, slug: e.slug, price: e.price,
        open: e.isRegistrationOpen !== false,
      })),
    });
  } catch (err) {
    console.error("rewards-offer error:", err);
    /* Banner ke liye 500 bhejna bekaar hai — chup-chaap chhupa do */
    res.json({ success: true, live: false });
  }
});

/* ═══════════════════════════════════════════════════════════
   POST /api/coupon/rewards-track   (public)

   Banner dikha, CTA daba, code copy hua — bas itni ginti.

   ⚠️ Koi coupon code, email ya user id yahan se nahi guzarti. Body
   mein sirf ek tay-shuda naam aata hai; baaki sab phenk diya jaata
   hai. Isliye analytics mein kabhi kisi ka personal code nahi
   pahunch sakta.

   Jawab hamesha 204 — tracking kabhi page ko na rokey.
═══════════════════════════════════════════════════════════ */
const TRACK_FIELDS = {
  banner_view:   "stats.bannerViews",
  cta_click:     "stats.ctaClicks",
  page_view:     "stats.pageViews",
  copy_click:    "stats.copyClicks",
  validate_ok:   "stats.validateOk",
  validate_fail: "stats.validateFail",
};

router.post("/rewards-track", async (req, res) => {
  /* Pehle jawab, phir kaam — browser ko intezaar na karna pade */
  res.status(204).end();

  try {
    const field = TRACK_FIELDS[String(req.body?.event || "")];
    if (!field) return;                       // anjaan naam — chup-chaap chhodo

    const LoyaltyCampaign = require("../models/LoyaltyCampaign");
    await LoyaltyCampaign.updateOne(
      { active: true },
      { $inc: { [field]: 1 } },
      { sort: { createdAt: -1 } }
    );
  } catch {
    /* Ginti kho jaana koi masla nahi. Chup rehna hi theek hai. */
  }
});

module.exports = router;
