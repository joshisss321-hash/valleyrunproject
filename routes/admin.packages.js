const express = require("express");
const router  = express.Router();

const { protect } = require("../middleware/auth");
const Event    = require("../models/Event");
const KitSize  = require("../models/KitSize");
const OrderKit = require("../models/OrderKit");
const Registration = require("../models/Registration");
const { listPackages, sizesFor, designsFor, designQuery, sweepHolds, kitEnabled } = require("../utils/eventPackages");

/* Event ke packages ka admin hissa.
 *
 * Package ki CONFIG (naam, daam, photo, description) Event ke andar
 * rehti hai aur maujooda admin event form se hi save hoti hai — wo
 * route poora `req.body` likhta hai, isliye wahan kuch badalna nahi
 * pada.
 *
 * Yahan sirf wo cheezein hain jo us form se nahi ho saktin:
 * size ki ginti (atomic honi chahiye) aur bikri ki report.
 *
 * ⚠️ Ye saara admin hissa feature flag ke BINA bhi chalta hai —
 * taaki aap pehle sab bhar sako, photo lagao, stock daalo, aur
 * flag baad mein on karo. Public taraf flag ke bina kuch nahi
 * dikhta.
 */

/* Har route par login zaroori — ek hi line, taaki aage koi naya
   route jodte waqt `protect` lagana bhoolna mumkin hi na ho.
   (admin.medals.js bhi yahi karta hai.) */
router.use(protect);

/* ── Overview: kis event par kya laga hai ───────────────── */
router.get("/:eventId", async (req, res) => {
  try {
    const event = await Event.findById(req.params.eventId).lean();
    if (!event) return res.status(404).json({ success: false, message: "Event not found" });

    await sweepHolds().catch(() => {});

    /* listPackages flag band hone par extra packages chhupa deta
       hai — par admin ko to dikhne hi chahiye, warna wo bharega
       kaise. Isliye yahan seedha raw config. */
    /* Purana unique index hata do.
     *
     * Pehle index {event, packageId, label} par tha — ek hi design
     * ke zamane ka. Do design hone par dono ka "M" ek hi key banta
     * hai aur doosra design save hi nahi hota.
     *
     * Mongoose naya index bana to deta hai par purana HATAATA NAHI.
     * `syncIndexes()` wahi karta hai. Ye idempotent hai — pehli baar
     * ke baad kuch nahi karta — aur admin ke kholne par chalta hai,
     * yaani kisi runner ke raaste mein nahi aata. */
    try {
      await KitSize.syncIndexes();
    } catch (err) {
      console.error("⚠️ KitSize index sync fail:", err.message);
    }

    /* Purani rows mein designId field hai hi nahi (wo design wale
       badlav se pehle bani thin). Unhe bhar dete hain, warna admin
       ka upsert unhe dhoondh nahi paata aur DUPLICATE row bana
       deta — yaani ek hi size ki do ginti.

       Ye idempotent hai: pehli baar ke baad kuch nahi karta. */
    try {
      await KitSize.updateMany(
        { designId: { $exists: false } },
        { $set: { designId: "" } }
      );
    } catch (err) {
      console.error("⚠️ designId backfill fail:", err.message);
    }

    const sizeRows = async (pkgId, designId) =>
      (await KitSize.find({ event: event._id, packageId: pkgId, designId: designQuery(designId) })
        .sort({ sortOrder: 1, label: 1 }).lean())
        .map((s) => ({
          label:     s.label,
          isActive:  s.isActive !== false,
          stock:     s.stock || 0,
          reserved:  s.reserved || 0,
          available: Math.max(0, (s.stock || 0) - (s.reserved || 0)),
          soldCount: s.soldCount || 0,
          sortOrder: s.sortOrder || 0,
        }));

    const packages = [];
    for (const p of event.packages || []) {
      const sold = await Registration.countDocuments({
        event: event._id, packageId: p.id, status: "paid",
      });

      /* Admin ko sab designs dikhne chahiye — band kiye hue aur
         bina photo wale bhi, warna wo unhe theek kaise karega */
      const designs = [];
      for (const d of designsFor(p, false)) {
        designs.push({ ...d, sizes: await sizeRows(p.id, d.id) });
      }

      packages.push({
        ...p,
        sold,
        designs,
        /* `sizes` pehle design ki — purana admin page isi par chalta
           tha, to ise todna nahi hai */
        sizes: designs.find((d) => d.id === "")?.sizes || [],
      });
    }

    res.json({
      success: true,
      featureEnabled:   kitEnabled(),
      medalOnlyEnabled: event.medalOnlyEnabled !== false,
      medalOnlyPrice:   event.price,
      livePackages:     listPackages(event).map((p) => p.id),
      packages,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── Sizes set karo ──────────────────────────────────────
   Poori list ek saath: [{ label, isActive, stock, sortOrder }]

   Stock SET hota hai, jodta nahi. Par `reserved` ko haath nahi
   lagaya jaata — wo abhi chal rahe payments ki rok hai.

   Stock ko `reserved` se neeche nahi le ja sakte: jo log abhi paise
   de rahe hain unka saaman chheen lena sabse bura hoga. */
router.put("/:eventId/:packageId/sizes", async (req, res) => {
  try {
    const { eventId, packageId } = req.params;
    const rows = Array.isArray(req.body.sizes) ? req.body.sizes : [];

    /* Kaunse design ka stock. Khali = pehla design (jo `product`
       mein hai). Purane calls jo designId bhejte hi nahi, wo apne
       aap pehle design par chalte rehte hain. */
    const designId = String(req.body.designId || "");

    const event = await Event.findById(eventId).lean();
    if (!event) return res.status(404).json({ success: false, message: "Event not found" });

    const cfg = (event.packages || []).find((p) => p.id === packageId);
    if (!cfg) return res.status(404).json({ success: false, message: "Package not found" });

    if (designId && !(cfg.designs || []).some((d) => d.id === designId)) {
      return res.status(404).json({ success: false, message: "Design not found" });
    }

    /* Index purana ho to doosre design ka stock save hi nahi hoga */
    try { await KitSize.syncIndexes(); }
    catch (err) { console.error("⚠️ KitSize index sync fail:", err.message); }

    /* Purani rows mein designId field hai hi nahi (wo design wale
       badlav se pehle bani thin). Unhe bhar dete hain, warna admin
       ka upsert unhe dhoondh nahi paata aur DUPLICATE row bana
       deta — yaani ek hi size ki do ginti.

       Ye idempotent hai: pehli baar ke baad kuch nahi karta. */
    try {
      await KitSize.updateMany(
        { designId: { $exists: false } },
        { $set: { designId: "" } }
      );
    } catch (err) {
      console.error("⚠️ designId backfill fail:", err.message);
    }


    await sweepHolds().catch(() => {});

    const problems = [];
    const seen = new Set();

    for (const [i, r] of rows.entries()) {
      const label = String(r.label || "").trim().toUpperCase();
      if (!label) continue;
      if (seen.has(label)) { problems.push(`${label} is listed twice.`); continue; }
      seen.add(label);

      const stock = Math.max(0, Math.floor(Number(r.stock) || 0));

      const existing = await KitSize.findOne({ event: eventId, packageId, designId, label }).lean();
      const heldNow  = existing?.reserved || 0;

      if (stock < heldNow) {
        problems.push(
          `${label}: ${heldNow} runner${heldNow === 1 ? " is" : "s are"} paying right now, ` +
          `so stock cannot go below ${heldNow}. Try again in a few minutes.`
        );
        continue;
      }

      await KitSize.findOneAndUpdate(
        { event: eventId, packageId, designId, label },
        {
          $set: {
            isActive:  r.isActive !== false,
            stock,
            sortOrder: Number(r.sortOrder) || i,
          },
          $setOnInsert: { reserved: 0, soldCount: 0 },
        },
        { upsert: true, new: true }
      );
    }

    /* Jo list mein nahi bheji gayi wo hata do — par sirf tab jab
       uspar na stock bacha ho na koi rok. Warna chup-chaap bikne
       wali size gayab ho jaati. */
    const keep = [...seen];
    const extras = await KitSize.find({ event: eventId, packageId, designId, label: { $nin: keep } }).lean();
    for (const e of extras) {
      if ((e.reserved || 0) > 0 || (e.soldCount || 0) > 0) {
        problems.push(
          `${e.label} was not removed — it has sales or a payment in progress. ` +
          `Untick "On sale" to stop selling it instead.`
        );
        continue;
      }
      await KitSize.deleteOne({ _id: e._id });
    }

    const sizes = await sizesFor(eventId, packageId, designId);
    res.json({ success: true, sizes, problems });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── Kaunsi size kitni bik gayi ──────────────────────────
   Packing list — admin ko yahi chahiye hota hai dispatch ke din. */
router.get("/:eventId/:packageId/orders", async (req, res) => {
  try {
    const { eventId, packageId } = req.params;

    const regs = await Registration.find({ event: eventId, packageId, status: "paid" })
      .populate("user", "name email phone address1 address2 landmark city state pincode")
      .sort({ createdAt: 1 })
      .lean();

    /* Packing wale din do ginti chahiye: kaunsa design kitna, aur
       us design mein kaunsi size kitni. Sirf size ki ginti se parcel
       nahi pack ho sakta jab do design hon. */
    const bySize = {};
    const byDesign = {};
    for (const r of regs) {
      const sz = r.tshirtSize || "—";
      const dn = r.tshirtDesign || "(first design)";
      bySize[sz] = (bySize[sz] || 0) + 1;
      byDesign[dn] = byDesign[dn] || {};
      byDesign[dn][sz] = (byDesign[dn][sz] || 0) + 1;
    }

    res.json({
      success: true,
      total: regs.length,
      bySize,
      byDesign,
      rows: regs.map((r, i) => ({
        sr:          i + 1,
        bibNumber:   r.bibNumber || "",
        name:        r.user?.name  || "",
        email:       r.user?.email || "",
        phone:       r.user?.phone || "",
        tshirtDesign: r.tshirtDesign || "",
        tshirtSize:   r.tshirtSize   || "",
        amount:      r.amount      || 0,
        medalStatus: r.medalStatus || "pending",
        trackingId:  r.trackingId  || "",
        address:     [r.user?.address1, r.user?.address2, r.user?.landmark,
                      r.user?.city, r.user?.state, r.user?.pincode]
                       .filter(Boolean).join(", "),
        date: r.createdAt ? new Date(r.createdAt).toLocaleDateString("en-IN") : "",
      })),
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── Abhi kitni rok lagi hui hai ─────────────────────────
   Debug ke liye: stock kam dikhe to yahan se pata chalta hai ki
   kitne payment beech mein atke hain. */
router.get("/:eventId/:packageId/holds", async (req, res) => {
  try {
    await sweepHolds().catch(() => {});
    const holds = await OrderKit.find({
      event: req.params.eventId, packageId: req.params.packageId, status: "held",
    }).sort({ heldAt: -1 }).lean();

    res.json({
      success: true,
      total: holds.length,
      holds: holds.map((h) => ({
        orderId: h.orderId, email: h.email, size: h.tshirtSize,
        payable: h.payable, heldAt: h.heldAt,
      })),
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── Reviews — padho aur faisla karo ─────────────────────
   Alag admin file nahi banayi: package ka hissa hai, aur admin ko
   ek hi jagah par sab milna chahiye. */
router.get("/:eventId/:packageId/reviews", async (req, res) => {
  try {
    const KitReview = require("../models/KitReview");
    const status = req.query.status || "";

    const q = { event: req.params.eventId, packageId: req.params.packageId };
    if (status) q.status = status;

    const rows = await KitReview.find(q)
      .populate("user", "name email")
      .sort({ status: 1, createdAt: -1 })
      .limit(300)
      .lean();

    const counts = { pending: 0, approved: 0, rejected: 0 };
    for (const r of await KitReview.find(
      { event: req.params.eventId, packageId: req.params.packageId }
    ).select("status").lean()) {
      counts[r.status] = (counts[r.status] || 0) + 1;
    }

    res.json({
      success: true,
      counts,
      reviews: rows.map((r) => ({
        id:         r._id,
        name:       r.displayName,
        email:      r.user?.email || "",
        rating:     r.rating,
        text:       r.text,
        photo:      r.photo || "",
        tshirtSize: r.tshirtSize || "",
        status:     r.status,
        note:       r.moderationNote || "",
        date:       r.createdAt,
      })),
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* Approve / reject. Review ka text yahan se badla nahi ja sakta —
   kisi aur ke shabd badal kar publish karna review ko jhooth bana
   deta hai. Sirf dikhana ya na dikhana. */
router.put("/review/:reviewId", async (req, res) => {
  try {
    const KitReview = require("../models/KitReview");
    const status = String(req.body.status || "");

    if (!["pending", "approved", "rejected"].includes(status)) {
      return res.status(400).json({ success: false, message: "Unknown status" });
    }

    const r = await KitReview.findByIdAndUpdate(
      req.params.reviewId,
      { $set: { status, moderationNote: String(req.body.note || "").slice(0, 500) } },
      { new: true }
    );
    if (!r) return res.status(404).json({ success: false, message: "Review not found" });

    res.json({ success: true, status: r.status });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
