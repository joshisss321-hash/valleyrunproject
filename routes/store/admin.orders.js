const express = require("express");
const router = express.Router();

const StoreOrder = require("../../models/store/StoreOrder");
const { protect } = require("../../middleware/auth");
const { releaseOrder, sweepExpired } = require("../../utils/store/stock");

/* ═══════════════════════════════════════════════════════════════
   VALLEY STORE — ADMIN ORDERS

   ⚠️ Yahan se purana order kabhi badla nahi jaata — sirf uska
   aage ka safar likha jaata hai: status, courier, tracking, note.

   Jo cheezein kabhi nahi chhui jaatin:
     - items[] (daam ka snapshot)
     - subtotal / discount / shipping / total
     - razorpayOrderId / razorpayPaymentId
     - email, phone, pata (jo khareedte waqt tha)

   Bill ek baar ban gaya to bill hai. Agar admin se daam badal
   sakta, to purana record aur Razorpay ka record alag ho jaate
   aur mahine ka hisaab kabhi nahi milta.
   ═══════════════════════════════════════════════════════════════ */

router.use(protect);

/* Medal orders yahan nahi aate — unka apna admin hai
   (`admin.medals.js`). `$ne` isliye ki purane order mein `kind`
   field na ho to bhi wo general store ka hi mana jaye. */
const NOT_MEDAL = { kind: { $ne: "medal" } };

/* Jahan se jahan ja sakte hain. Aage ka safar seedha hai; peeche
   jaane ka ek hi raasta — cancel. */
const NEXT_OK = {
  pending_payment: ["cancelled"],
  confirmed:       ["processing", "cancelled"],
  processing:      ["packed", "cancelled"],
  packed:          ["shipped", "cancelled"],
  shipped:         ["delivered", "return_requested"],
  delivered:       ["return_requested"],
  return_requested:["returned", "delivered"],
  returned:        ["refunded"],
  cancelled:       ["refunded"],
  refunded:        [],
};

const clean = (v, n = 200) => String(v || "").trim().slice(0, n);

/* ═══════════════════════════════════════════════
   GET /  — list, filter, search, paginate
═══════════════════════════════════════════════ */
router.get("/", async (req, res) => {
  try {
    /* Purani adhoori rok pehle chhod do, taaki admin ko "pending"
       wahi dikhein jo sach mein pending hain. */
    await sweepExpired(20, { kind: "store" }).catch(() => {});

    const page  = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));

    const filter = { ...NOT_MEDAL };

    if (req.query.paymentStatus) filter.paymentStatus = String(req.query.paymentStatus);
    if (req.query.orderStatus)   filter.orderStatus   = String(req.query.orderStatus);

    if (req.query.from || req.query.to) {
      filter.createdAt = {};
      if (req.query.from) filter.createdAt.$gte = new Date(req.query.from);
      if (req.query.to) {
        // "to" wale din ka poora din — raat 11:59:59 tak
        const t = new Date(req.query.to);
        t.setHours(23, 59, 59, 999);
        filter.createdAt.$lte = t;
      }
    }

    /* Khoj: order number, email, phone ya naam.
       Regex se pehle special characters bhaag do, warna "a+b"
       jaisa likhne par regex phat jaata hai. */
    const q = clean(req.query.q, 80);
    if (q) {
      const safe = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const rx = new RegExp(safe, "i");
      filter.$or = [
        { orderNo: rx }, { email: rx }, { phone: rx }, { name: rx },
        { trackingId: rx },
      ];
    }

    const [rows, total] = await Promise.all([
      StoreOrder.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .select("orderNo name email phone total paymentStatus orderStatus courier trackingId createdAt items")
        .lean(),
      StoreOrder.countDocuments(filter),
    ]);

    res.json({
      success: true,
      page, limit, total,
      pages: Math.ceil(total / limit),
      orders: rows.map((o) => ({
        _id: o._id,
        orderNo: o.orderNo,
        name: o.name, email: o.email, phone: o.phone,
        total: o.total,
        paymentStatus: o.paymentStatus,
        orderStatus: o.orderStatus,
        courier: o.courier, trackingId: o.trackingId,
        itemCount: (o.items || []).reduce((n, i) => n + (i.qty || 0), 0),
        createdAt: o.createdAt,
      })),
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ═══════════════════════════════════════════════
   GET /:id  — poora order
═══════════════════════════════════════════════ */
router.get("/:id", async (req, res) => {
  try {
    const o = await StoreOrder.findOne({ _id: req.params.id, ...NOT_MEDAL }).lean();
    if (!o) return res.status(404).json({ success: false, message: "Order not found" });

    res.json({
      success: true,
      order: o,
      canMoveTo: NEXT_OK[o.orderStatus] || [],
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ═══════════════════════════════════════════════
   PATCH /:id/status  — status aage badhao

   Cancel par rok apne aap hat jaati hai (agar lagi thi).
═══════════════════════════════════════════════ */
router.patch("/:id/status", async (req, res) => {
  try {
    const o = await StoreOrder.findOne({ _id: req.params.id, ...NOT_MEDAL });
    if (!o) return res.status(404).json({ success: false, message: "Order not found" });

    const want = clean(req.body.status, 40);
    const allowed = NEXT_OK[o.orderStatus] || [];

    if (!allowed.includes(want)) {
      /* Saaf batao ki kahan se kahan ja sakte hain — "invalid
         status" likh dene se admin andhere mein reh jaata hai. */
      return res.status(400).json({
        success: false,
        message: allowed.length
          ? `An order that is "${o.orderStatus}" can only move to: ${allowed.join(", ")}.`
          : `An order that is "${o.orderStatus}" cannot be moved any further.`,
        canMoveTo: allowed,
      });
    }

    const note = clean(req.body.note, 300);
    const by   = req.admin?.email || "admin";
    const now  = new Date();

    /* Cancel: jo maal roka hua tha wo chhod do. `releaseOrder` ke
       andar atomic taala hai — do baar cancel karne par reserved
       galat nahi hota, aur paid order ka stock wapas nahi aata
       (wahan stockApplied true hota hai). */
    if (want === "cancelled") {
      await releaseOrder(o._id, "cancel");
    }

    const set = { orderStatus: want };
    if (want === "shipped")   set.shippedAt   = o.shippedAt   || now;
    if (want === "delivered") set.deliveredAt = o.deliveredAt || now;
    if (want === "cancelled") set.cancelledAt = o.cancelledAt || now;

    /* Refund sirf "nishaan" hai — paisa Razorpay dashboard se
       wapas hota hai. Yahan likhna sirf record ke liye hai, aur
       ye saaf dikhna chahiye warna koi samjhega paisa chala gaya. */
    if (want === "refunded") set.paymentStatus = "refunded";

    await StoreOrder.updateOne(
      { _id: o._id },
      {
        $set: set,
        $push: { statusHistory: { status: want, note, by, at: now } },
      }
    );

    const fresh = await StoreOrder.findById(o._id).lean();
    res.json({
      success: true,
      order: fresh,
      canMoveTo: NEXT_OK[fresh.orderStatus] || [],
      ...(want === "refunded"
        ? { notice: "Marked as refunded here. The money must be refunded from the Razorpay dashboard separately." }
        : {}),
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ═══════════════════════════════════════════════
   PUT /:id/tracking  — courier aur tracking haath se
═══════════════════════════════════════════════ */
router.put("/:id/tracking", async (req, res) => {
  try {
    const o = await StoreOrder.findOne({ _id: req.params.id, ...NOT_MEDAL });
    if (!o) return res.status(404).json({ success: false, message: "Order not found" });

    const url = clean(req.body.trackingUrl, 500);
    /* Sirf http(s). `javascript:` jaisa link admin panel mein bhi
       khatarnak hai, aur customer ke order page par bhi jaata hai. */
    if (url && !/^https?:\/\//i.test(url)) {
      return res.status(400).json({
        success: false,
        message: "The tracking link must start with http:// or https://",
      });
    }

    await StoreOrder.updateOne(
      { _id: o._id },
      {
        $set: {
          courier:     clean(req.body.courier, 80),
          trackingId:  clean(req.body.trackingId, 80),
          trackingUrl: url,
        },
        $push: {
          statusHistory: {
            status: o.orderStatus,
            note: `Tracking updated${req.body.trackingId ? `: ${clean(req.body.trackingId, 80)}` : ""}`,
            by: req.admin?.email || "admin",
            at: new Date(),
          },
        },
      }
    );

    res.json({ success: true, order: await StoreOrder.findById(o._id).lean() });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ═══════════════════════════════════════════════
   PUT /:id/note  — admin ka apna note (customer ko nahi dikhta)
═══════════════════════════════════════════════ */
router.put("/:id/note", async (req, res) => {
  try {
    const r = await StoreOrder.updateOne(
      { _id: req.params.id, ...NOT_MEDAL },
      { $set: { adminNote: clean(req.body.adminNote, 1000) } }
    );
    if (!r.matchedCount) return res.status(404).json({ success: false, message: "Order not found" });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
