const express = require("express");
const router = express.Router();

const StoreCoupon = require("../../models/store/StoreCoupon");
const { protect } = require("../../middleware/auth");

/* ═══════════════════════════════════════════════════════════════
   VALLEY STORE — ADMIN COUPONS

   ⚠️ `usedCount` aur `usedBy` yahan se kabhi nahi badalte. Wo
   bikri ka record hain, settings nahi. Admin unhe haath laga
   sake to "100 baar chalega" wali hadd ka koi matlab nahi rehta
   aur jo coupon khatam ho chuka hai wo dobara zinda ho jaata.

   Hisaab bhi yahan nahi hota — wo `utils/store/coupon.js` mein
   hai, checkout ke waqt, server par. Yahan sirf niyam likhe
   jaate hain.
   ═══════════════════════════════════════════════════════════════ */

router.use(protect);

const WRITABLE = [
  "discountType", "value", "maxDiscount", "minOrder",
  "startsAt", "expiresAt",
  "totalLimit", "perCustomerLimit",
  "productIds", "categoryIds",
  "firstOrderOnly", "active", "note",
];

const nonNeg = (v) => Math.max(0, Number(v) || 0);

const clean = (body) => {
  const d = {};
  for (const k of WRITABLE) if (body[k] !== undefined) d[k] = body[k];

  if (d.discountType !== undefined && !["percent", "flat"].includes(d.discountType)) {
    delete d.discountType;
  }
  for (const k of ["value", "maxDiscount", "minOrder", "totalLimit", "perCustomerLimit"]) {
    if (d[k] !== undefined) d[k] = nonNeg(d[k]);
  }
  if (d.active !== undefined) d.active = Boolean(d.active);
  if (d.firstOrderOnly !== undefined) d.firstOrderOnly = Boolean(d.firstOrderOnly);
  if (d.note !== undefined) d.note = String(d.note).trim().slice(0, 300);

  for (const k of ["startsAt", "expiresAt"]) {
    if (d[k] === "" || d[k] === null) { d[k] = null; continue; }
    if (d[k] !== undefined) {
      const dt = new Date(d[k]);
      if (isNaN(dt.getTime())) delete d[k];
      else d[k] = dt;
    }
  }

  for (const k of ["productIds", "categoryIds"]) {
    if (d[k] !== undefined) d[k] = Array.isArray(d[k]) ? d[k] : [];
  }

  return d;
};

/* Jo galtiyan chup-chaap bekaar coupon bana deti hain — unhe
   pehle hi pakad lo, warna admin coupon banata hai, customer
   use karta hai, aur dono pareshan hote hain. */
const problems = (d, forCreate) => {
  const out = [];
  const type = d.discountType || "percent";

  if (forCreate && !(nonNeg(d.value) > 0)) out.push("Discount value must be more than 0.");
  if (d.value !== undefined && type === "percent" && d.value > 100) {
    out.push("A percentage discount cannot be more than 100%.");
  }
  if (d.startsAt && d.expiresAt && new Date(d.startsAt) > new Date(d.expiresAt)) {
    out.push("The start date is after the end date.");
  }
  return out;
};

/* ── GET /  — saare coupon ── */
router.get("/", async (req, res) => {
  try {
    const rows = await StoreCoupon.find({}).sort({ createdAt: -1 }).lean();
    const now = new Date();

    res.json({
      success: true,
      coupons: rows.map((c) => {
        /* Admin ko ek nazar mein pata chale ki abhi chal raha hai
           ya nahi — aur agar nahi, to KYUN. Sirf "inactive" likh
           dene se wo settings mein dhoondhta rehta hai. */
        let state = "live", why = "";
        if (c.active === false)                      { state = "off";     why = "Switched off"; }
        else if (c.startsAt && now < new Date(c.startsAt))   { state = "upcoming"; why = "Starts later"; }
        else if (c.expiresAt && now > new Date(c.expiresAt)) { state = "expired";  why = "Past its end date"; }
        else if (c.totalLimit > 0 && (c.usedCount || 0) >= c.totalLimit) {
          state = "used-up"; why = "Usage limit reached";
        }

        return {
          _id: c._id, code: c.code,
          discountType: c.discountType, value: c.value,
          maxDiscount: c.maxDiscount, minOrder: c.minOrder,
          startsAt: c.startsAt, expiresAt: c.expiresAt,
          totalLimit: c.totalLimit, perCustomerLimit: c.perCustomerLimit,
          firstOrderOnly: c.firstOrderOnly,
          productIds: c.productIds || [], categoryIds: c.categoryIds || [],
          active: c.active, note: c.note,
          usedCount: c.usedCount || 0,
          state, why,
          createdAt: c.createdAt,
        };
      }),
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── GET /:id  — ek coupon, uski poori usage ke saath ── */
router.get("/:id", async (req, res) => {
  try {
    const c = await StoreCoupon.findById(req.params.id).lean();
    if (!c) return res.status(404).json({ success: false, message: "Coupon not found" });

    res.json({
      success: true,
      coupon: c,
      usedBy: (c.usedBy || []).slice(-100).reverse(),
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── POST /  — naya coupon ── */
router.post("/", async (req, res) => {
  try {
    const code = String(req.body.code || "").trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,24}$/.test(code)) {
      return res.status(400).json({
        success: false,
        message: "The code must be 3–24 characters: letters, numbers, - or _ only.",
      });
    }

    if (await StoreCoupon.findOne({ code })) {
      return res.status(409).json({ success: false, message: `${code} already exists.` });
    }

    const d = clean(req.body);
    const bad = problems(d, true);
    if (bad.length) return res.status(400).json({ success: false, message: bad.join(" ") });

    /* Ginti hamesha 0 se shuru — client kuch bhi bheje. */
    const c = await StoreCoupon.create({ ...d, code, usedCount: 0, usedBy: [] });
    res.status(201).json({ success: true, coupon: c });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── PUT /:id  — niyam badlo (code aur ginti nahi) ── */
router.put("/:id", async (req, res) => {
  try {
    const c = await StoreCoupon.findById(req.params.id);
    if (!c) return res.status(404).json({ success: false, message: "Coupon not found" });

    const d = clean(req.body);
    const bad = problems({ discountType: c.discountType, ...d }, false);
    if (bad.length) return res.status(400).json({ success: false, message: bad.join(" ") });

    /* Code jaan-bujh kar nahi badalta. Customer ke paas purana
       code pahunch chuka hota hai (WhatsApp, poster, email) — use
       badal dena matlab un sabka coupon chup-chaap mar jaana.
       Naya code chahiye to naya coupon banao. */
    Object.assign(c, d);
    await c.save();

    res.json({ success: true, coupon: c });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── PATCH /:id/active  — ek click mein on/off ── */
router.patch("/:id/active", async (req, res) => {
  try {
    const c = await StoreCoupon.findById(req.params.id);
    if (!c) return res.status(404).json({ success: false, message: "Coupon not found" });

    c.active = req.body.active !== undefined ? Boolean(req.body.active) : !c.active;
    await c.save();
    res.json({ success: true, active: c.active });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── DELETE /:id ──
   Jo coupon kabhi istemaal hua hai use mitate nahi — warna purane
   order ka `couponCode` kisi cheez se judta hi nahi aur hisaab
   lagana namumkin ho jaata hai. Use sirf band kar dete hain. */
router.delete("/:id", async (req, res) => {
  try {
    const c = await StoreCoupon.findById(req.params.id);
    if (!c) return res.status(404).json({ success: false, message: "Coupon not found" });

    if ((c.usedCount || 0) > 0) {
      c.active = false;
      await c.save();
      return res.json({
        success: true,
        archived: true,
        message: "This coupon has been used on real orders, so it was switched off instead of deleted.",
      });
    }

    await c.deleteOne();
    res.json({ success: true, deleted: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
