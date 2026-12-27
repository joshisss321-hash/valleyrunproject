const express = require("express");
const router = express.Router();

const StoreProduct  = require("../../models/store/StoreProduct");
const StoreOrder    = require("../../models/store/StoreOrder");
const MedalSettings = require("../../models/store/MedalSettings");
const razorpay      = require("../../config/rozarpay");
const { generateOrderNo } = require("../../utils/store/orderNo");
const { reserveMany, release, releaseOrder, sweepExpired } = require("../../utils/store/medalStock");
/* Ab unified module se. Webhook bhi yahi use karta hai — dono
   raaste ek hi code se guzren, warna do alag idempotency
   implementation ek hi order par race karti. */
const { validSignature, markPaid, markFailed } = require("../../utils/store/order");

/* ═══════════════════════════════════════════════════════════════
   MEDAL STORE — checkout

   Abhi ek order mein ek hi tarah ka medal (quantity jitni marzi).
   Par order `items[]` array hi hai — aage cart jodna ho to sirf
   yahan loop lagana padega, poora dhaancha nahi badalna padega.
   ═══════════════════════════════════════════════════════════════ */

const MAX_QTY = 10;      // ek tarah ke medal ki hadd
const MAX_LINES = 8;     // ek order mein kitni alag tarah ke medal

const clean = (v, n = 120) => String(v || "").trim().slice(0, n);

const required = (form) => {
  const need = {
    name: "Full name", email: "Email", phone: "Mobile number",
    address1: "House / flat number", address2: "Street / area",
    city: "City", state: "State", pincode: "PIN code",
  };
  for (const [k, label] of Object.entries(need)) {
    if (!clean(form[k])) return `${label} is required.`;
  }
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(form.email)) return "That email does not look right.";
  if (!/^\d{10}$/.test(String(form.phone).replace(/\D/g, "").slice(-10))) {
    return "Please enter a 10-digit mobile number.";
  }
  if (!/^\d{6}$/.test(String(form.pincode).trim())) return "PIN code must be 6 digits.";
  return "";
};

/* ═══════════════════════════════════════════════
   POST /api/medal-store/checkout

   Body: { items: [{ slug, qty }], naam/pata..., note }
   Ek se zyada tarah ke medal ek hi order mein aa sakte hain.
═══════════════════════════════════════════════ */
router.post("/checkout", async (req, res) => {
  let orderDoc = null;
  let held = [];

  const unwind = async () => {
    for (const h of held) await release(h.productId, h.qty).catch(() => {});
    held = [];
  };

  try {
    /* Purane pade reservations pehle chhod do — ho sakta hai jo maal
       "khatam" dikh raha hai wo sirf kisi adhoore payment ne roka ho.
       Cron nahi hai, isliye safai wahin jahan kaam ho raha hai. */
    await sweepExpired().catch(() => {});

    const bad = required(req.body);
    if (bad) return res.status(400).json({ success: false, message: bad });

    /* ── Cart padho ── */
    const raw = Array.isArray(req.body.items) ? req.body.items : [];
    if (raw.length === 0) {
      return res.status(400).json({ success: false, message: "Your cart is empty." });
    }
    if (raw.length > MAX_LINES) {
      return res.status(400).json({
        success: false,
        message: `You can order up to ${MAX_LINES} different medals at a time.`,
      });
    }

    /* Ek hi medal do baar bheja gaya ho to jod do — warna uska stock
       do baar reserve hota aur ginti galat ho jaati. */
    const wanted = new Map();
    for (const r of raw) {
      const slug = clean(r.slug, 160);
      const qty  = Math.floor(Number(r.qty) || 0);
      if (!slug || qty < 1) continue;
      wanted.set(slug, (wanted.get(slug) || 0) + qty);
    }

    /* Hadd se zyada maanga gaya to saaf mana.
       Chup-chaap 10 par kaat dena khatarnak tha: koi 99 maangta, paisa
       10 ka kat jaata, parcel mein 10 aate — aur usne 99 maange the. */
    for (const [, qty] of wanted) {
      if (qty > MAX_QTY) {
        return res.status(400).json({
          success: false,
          message: `You can order up to ${MAX_QTY} of the same medal in one order.`,
        });
      }
    }
    if (wanted.size === 0) {
      return res.status(400).json({ success: false, message: "Your cart is empty." });
    }

    /* ── Daam SERVER se, client se nahi ── */
    const lines = [];
    let subtotal = 0;
    let totalQty = 0;

    for (const [slug, qty] of wanted) {
      const product = await StoreProduct.findOne({ slug, kind: "medal" }).lean();

      if (!product || !product.isPublished) {
        return res.status(404).json({
          success: false,
          code: "GONE",
          slug,
          message: `This medal is no longer available. Please remove it from your cart.`,
        });
      }

      /* Medals mein variants nahi hote. Agar kisi ne admin se laga
         diye to resolveLine top-level stock ko nazarandaz kar deta
         hai aur reservation ka hisaab galat ho jaata — isliye saaf
         mana, chup-chaap galat order banane se behtar. */
      if ((product.variants || []).some((v) => v.isActive !== false)) {
        console.error("⚠️ Medal " + product.slug + " par variants laga diye gaye hain — checkout roka");
        return res.status(400).json({
          success: false,
          message: "This medal cannot be bought right now. Please contact us.",
        });
      }

      const unitPrice = Number(product.price) || 0;
      if (unitPrice < 1) {
        return res.status(400).json({ success: false, message: product.name + " has no price set yet." });
      }

      subtotal += unitPrice * qty;
      totalQty += qty;

      lines.push({
        product: product._id,
        name:    product.name,
        image:   product.featuredImage || (product.images && product.images[0] ? product.images[0].url : ""),
        qty,
        unitPrice,
        lineTotal: unitPrice * qty,
        weightGm: product.weightGm || 0,
        slug:       product.slug,
        shipsAlone: !!product.shipsAlone,
      });
    }

    /* ── Jo medal doosri jagah pada hai, wo akela hi jayega ──
       Ek order ka ek hi parcel, ek hi shipping, ek hi tracking. Do
       alag jagah se saamaan ek order mein daal diya to ya to kisi
       ek ki shipping muft chali jayegi, ya parcel do baar jayega
       aur tracking ek hi dikhega.

       Frontend pehle hi rokta hai, par wo bharosa karne layak nahi
       — cart browser mein pada rehta hai aur purana ho sakta hai,
       aur request seedha bhi bheji ja sakti hai. Asli rok yahi hai.

       Ek hi medal ki do-teen copy chalengi — wo ek hi jagah se aa
       rahi hain. Rok sirf alag-alag medal milane par hai. */
    const alone = lines.filter((l) => l.shipsAlone);
    if (alone.length && lines.length > 1) {
      const names = alone.map((l) => l.name);
      return res.status(400).json({
        success: false,
        code: "SHIPS_ALONE",
        slugs: alone.map((l) => l.slug),     // frontend inhe cart se alag kar sake
        aloneNames: names,
        message:
          names.length === 1
            ? names[0] + " is kept at a different place, so it has to be ordered on its own. Please check it out separately."
            : "Some of these medals are kept at a different place and have to be ordered on their own.",
      });
    }

    const settings = await MedalSettings.get();
    const discount = MedalSettings.bulkOff(settings, totalQty, subtotal);
    const shipping = MedalSettings.shippingFor(settings, subtotal - discount);
    const total    = subtotal - discount + shipping;

    if (total < 1) {
      return res.status(400).json({ success: false, message: "That order total is not valid. Please contact us." });
    }

    /* ── Saara maal rok lo — stock ko abhi haath nahi ──
       Beech mein ek bhi fail hua to pehle wale bhi chhod diye jaate
       hain (reserveMany ke andar). */
    const grab = await reserveMany(lines.map((l) => ({ productId: l.product, qty: l.qty })));
    if (!grab.ok) {
      const which = lines.find((l) => String(l.product) === String(grab.failed.productId));
      return res.status(409).json({
        success: false,
        code: "OUT_OF_STOCK",
        name: which ? which.name : "",
        message: which ? which.name + " — " + grab.reason : grab.reason,
        left: grab.left,
      });
    }
    held = grab.held;

    /* ── Order bana do (abhi pending) ── */
    const phone10 = String(req.body.phone).replace(/[^0-9]/g, "").slice(-10);

    orderDoc = await StoreOrder.create({
      orderNo: await generateOrderNo(),
      kind: "medal",
      email: clean(req.body.email, 160).toLowerCase(),
      phone: phone10,
      name:  clean(req.body.name),
      address: {
        name:  clean(req.body.name),
        phone: phone10,
        line1: clean(req.body.address1),
        line2: clean(req.body.address2),
        landmark: clean(req.body.landmark),
        city:  clean(req.body.city),
        state: clean(req.body.state),
        pincode: clean(req.body.pincode, 6),
      },
      items: lines,
      subtotal,
      discount,
      shipping,
      total,
      paymentMethod: "razorpay",
      customerNote: clean(req.body.note, 300),
      stockReserved: true,
      statusHistory: [{ status: "pending_payment", note: "Checkout started", by: "customer", at: new Date() }],
    });

    /* ── Razorpay order ──
       ⚠️ notes mein eventSlug JAAN-BUJH KAR nahi hai. Live
       registration ka webhook notes.eventSlug na mile to turant ruk
       jaata hai — isi wajah se wo file chhune ki zaroorat nahi padi.
       Ye naam yahan kabhi mat daalna. */
    const rzp = await razorpay.orders.create({
      amount:   Math.round(total * 100),
      currency: "INR",
      receipt:  orderDoc.orderNo,
      notes: {
        medalOrderNo: orderDoc.orderNo,
        kind: "medal",
        name:  orderDoc.name,
        email: orderDoc.email,
        phone: orderDoc.phone,
      },
    });

    orderDoc.razorpayOrderId = rzp.id;
    await orderDoc.save();

    res.json({
      success: true,
      orderNo: orderDoc.orderNo,
      order: { id: rzp.id, amount: rzp.amount, currency: rzp.currency },
      amounts: { subtotal, discount, shipping, total, totalQty },
    });
  } catch (err) {
    console.error("medal checkout:", err);

    /* Razorpay ya database beech mein fail hua — rok hata do, warna
       wo maal bina bike 20 minute tak atka rehta. */
    if (orderDoc && orderDoc._id) {
      await releaseOrder(orderDoc._id, "cancel").catch(() => {});
      await StoreOrder.updateOne(
        { _id: orderDoc._id },
        { $set: { paymentStatus: "failed", orderStatus: "cancelled", cancelledAt: new Date() } }
      ).catch(() => {});
    } else {
      await unwind();
    }

    res.status(500).json({ success: false, message: "Could not start the payment. Please try again." });
  }
});

/* ═══════════════════════════════════════════════
   POST /api/medal-store/verify
   Frontend se, payment ke turant baad.
═══════════════════════════════════════════════ */
router.post("/verify", async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

    if (!validSignature({
      orderId: razorpay_order_id,
      paymentId: razorpay_payment_id,
      signature: razorpay_signature,
    })) {
      /* Signature galat — kuch mat chhedo. Paisa sach mein aaya hoga
         to webhook use pakad lega; yahan maan lena khatarnak hai. */
      return res.status(400).json({ success: false, message: "Payment verification failed." });
    }

    const r = await markPaid({
      razorpayOrderId: razorpay_order_id,
      paymentId: razorpay_payment_id,
    });

    if (!r.ok) return res.status(404).json({ success: false, message: "Order not found." });

    res.json({ success: true, orderNo: r.order.orderNo, email: r.order.email });
  } catch (err) {
    console.error("medal verify:", err);
    res.status(500).json({ success: false, message: "Something went wrong. Please contact us with your payment id." });
  }
});

/* ═══════════════════════════════════════════════
   POST /api/medal-store/cancel
   User ne Razorpay ka window band kar diya. Rok turant hata do —
   warna wo medal 20 minute tak bina wajah atka rehta.

   ⚠️ Ispar bharosa nahi kiya jaata: koi bhi ye call kar sakta hai,
   isliye ye sirf pending order ko chhodti hai, paid ko kabhi nahi.
═══════════════════════════════════════════════ */
router.post("/cancel", async (req, res) => {
  try {
    await markFailed({
      razorpayOrderId: String(req.body.razorpay_order_id || ""),
      reason: "Customer closed the payment window",
    });
    res.json({ success: true });
  } catch {
    res.json({ success: true });   // ye user ka kaam nahi rok sakta
  }
});

/* ═══════════════════════════════════════════════
   GET /api/medal-store/order/:orderNo?email=
   Order ka haal. Login nahi hai, isliye email milna zaroori —
   warna koi bhi order number badal-badal kar doosron ka pata aur
   phone padh leta.
═══════════════════════════════════════════════ */
router.get("/order/:orderNo", async (req, res) => {
  try {
    const email = clean(req.query.email, 160).toLowerCase();
    if (!email) {
      return res.status(400).json({ success: false, message: "Please enter the email you ordered with." });
    }

    const o = await StoreOrder.findOne({
      orderNo: clean(req.params.orderNo, 40).toUpperCase(),
      kind: "medal",
      email,
    }).lean();

    if (!o) {
      /* Order number galat hai ya email galat — dono ka ek hi jawab.
         Alag jawab dene se koi order number dhoondh sakta tha. */
      return res.status(404).json({
        success: false,
        message: "No order found with that number and email.",
      });
    }

    res.json({
      success: true,
      order: {
        orderNo: o.orderNo,
        placedAt: o.createdAt,
        items: o.items.map((i) => ({ name: i.name, image: i.image, qty: i.qty, lineTotal: i.lineTotal })),
        subtotal: o.subtotal,
        shipping: o.shipping,
        total: o.total,
        paymentStatus: o.paymentStatus,
        orderStatus: o.orderStatus,
        courier: o.courier,
        trackingId: o.trackingId,
        trackingUrl: o.trackingUrl,
        shippedAt: o.shippedAt,
        deliveredAt: o.deliveredAt,
        address: o.address,
        statusHistory: (o.statusHistory || []).map((h) => ({ status: h.status, note: h.note, at: h.at })),
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
