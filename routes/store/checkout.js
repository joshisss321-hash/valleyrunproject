const express = require("express");
const router = express.Router();

const StoreProduct  = require("../../models/store/StoreProduct");
const StoreOrder    = require("../../models/store/StoreOrder");
const StoreSettings = require("../../models/store/StoreSettings");
const razorpay      = require("../../config/rozarpay");
const { generateOrderNo } = require("../../utils/store/orderNo");
const { resolveLine } = require("../../utils/store/pricing");
const { shippingForCart } = require("../../utils/store/shipping");
const { medalBulkDiscount } = require("../../utils/store/medalBulk");
const { reserveMany, release, releaseOrder, sweepExpired } = require("../../utils/store/stock");
const { applyCoupon } = require("../../utils/store/coupon");
const { validSignature, markPaid, markFailed } = require("../../utils/store/order");

/* ═══════════════════════════════════════════════════════════════
   VALLEY STORE — checkout

   `medal.checkout.js` ka bada bhai. Wahi tareeka, par:
     - variants (size / pack) sambhalta hai
     - coupon lagata hai
     - shipping StoreSettings se (flat / weight / free-above)

   ⚠️ Frontend se SIRF ye aata hai: slug, variantId, qty, pata,
      aur coupon ka code. Daam, discount, shipping, total — ek bhi
      cheez client se nahi padhi jaati. Sab yahin DB se nikal kar
      dobara gina jaata hai.
   ═══════════════════════════════════════════════════════════════ */

const MAX_QTY   = 10;    // ek hi cheez (ek hi variant) ki hadd
const MAX_LINES = 12;    // ek order mein kitni alag lines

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

/* ───────────────────────────────────────────────────────────────
   Cart ko DB se dobara banao.

   Yahi poore checkout ka sabse zaroori hissa hai: jo bhi client ne
   bheja, usme se sirf "kaun si cheez, kaun sa variant, kitni" li
   jaati hai. Baaki sab yahan se.
─────────────────────────────────────────────────────────────── */
const buildLines = async (raw) => {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { bad: { status: 400, body: { success: false, message: "Your cart is empty." } } };
  }
  if (raw.length > MAX_LINES) {
    return { bad: { status: 400, body: {
      success: false,
      message: `You can order up to ${MAX_LINES} different items at a time.`,
    } } };
  }

  /* Ek hi cheez+variant do baar bheja gaya ho to jod do — warna
     uska stock do baar reserve hota aur ginti galat ho jaati.
     Key mein variantId bhi hai: ek hi T-shirt ka M aur L do alag
     lines hain, ek nahi. */
  const wanted = new Map();
  for (const r of raw) {
    const slug      = clean(r.slug, 160);
    const variantId = clean(r.variantId, 40);
    const qty       = Math.floor(Number(r.qty) || 0);
    if (!slug || qty < 1) continue;
    const key = `${slug}|${variantId}`;
    const cur = wanted.get(key) || { slug, variantId, qty: 0 };
    cur.qty += qty;
    wanted.set(key, cur);
  }

  if (wanted.size === 0) {
    return { bad: { status: 400, body: { success: false, message: "Your cart is empty." } } };
  }

  /* Hadd se zyada maanga gaya to saaf mana.
     Chup-chaap 10 par kaat dena khatarnak hota: koi 99 maangta,
     paisa 10 ka kat jaata, parcel mein 10 aate — aur usne 99
     maange the. */
  for (const w of wanted.values()) {
    if (w.qty > MAX_QTY) {
      return { bad: { status: 400, body: {
        success: false,
        message: `You can order up to ${MAX_QTY} of the same item in one order.`,
      } } };
    }
  }

  const lines = [];
  let subtotal = 0;
  let weightGm = 0;

  for (const w of wanted.values()) {
    /* ⚠️ Yahan ab MEDALS BHI bikte hain.

       Pehle yahan `kind: { $ne: "medal" }` tha, kyunki medal ka
       apna alag checkout tha apne niyam ke saath. Ab Valley Store
       hi ek dukaan hai, aur wo dono niyam yahin aa gaye hain:

         - medals par shipping free  → utils/store/shipping.js
         - medals par bulk chhoot    → utils/store/medalBulk.js

       `kind: "medal"` database mein bana hua hai aur bana rahega —
       wahi in dono niyam ko chalata hai. Customer ko kahin "Medal
       Store" nahi dikhta; ye sirf andar ka nishaan hai. */
    const product = await StoreProduct.findOne({ slug: w.slug }).lean();

    if (!product || !product.isPublished) {
      return { bad: { status: 404, body: {
        success: false, code: "GONE", slug: w.slug,
        message: "This item is no longer available. Please remove it from your cart.",
      } } };
    }

    /* resolveLine hi tay karta hai ki daam product ka hai ya
       variant ka — aur variant wale product par variant maangta
       hai. Wahi ek jagah, taaki listing aur checkout kabhi alag
       daam na dikhayein. */
    const r = resolveLine(product, w.variantId || null);
    if (!r.ok) {
      return { bad: { status: 400, body: {
        success: false, code: "PICK_OPTION", slug: w.slug,
        message: `${product.name} — ${r.reason}.`,
      } } };
    }

    if (r.price < 1) {
      return { bad: { status: 400, body: {
        success: false,
        message: `${product.name} has no price set yet.`,
      } } };
    }

    const lineTotal = r.price * w.qty;
    subtotal += lineTotal;
    weightGm += (r.weightGm || 0) * w.qty;

    lines.push({
      product:   product._id,
      variantId: w.variantId || null,
      name:      product.name,
      variant:   r.label || "",
      /* Variant ke apne field — server se, cart se nahi. Cart
         sirf variantId bhejta hai; rang/size wahi hote hain jo
         DB mein us variant par likhe hain. */
      colour:    r.colour || "",
      size:      r.size || "",
      sku:       r.sku || "",
      image:     product.featuredImage || (product.images?.[0]?.url || ""),
      qty:       w.qty,
      unitPrice: r.price,
      lineTotal,
      weightGm:  r.weightGm || 0,

      // sirf andar ke kaam ke liye, order mein nahi jaate
      slug:        product.slug,
      shipsAlone:  !!product.shipsAlone,
      categoryIds: (product.categories || []).map(String),
      kind:        product.kind || "store",   // shipping + bulk chhoot isi par
    });
  }

  return { lines, subtotal, weightGm };
};

/* Order ke items mein sirf wahi fields jaayen jo schema mein hain. */
const toOrderItems = (lines) =>
  lines.map((l) => ({
    product: l.product, variantId: l.variantId,
    name: l.name, variant: l.variant, sku: l.sku, image: l.image,
    /* ⚠️ Order ka apna mapping hai — quote se alag.

       Pehle maine sirf line-building aur quote mein colour/size
       jode the, aur ye chhoot gaya. Test ne pakda: quote mein
       "Black / L" dikhta tha par ORDER par khali jaata. Mahine
       ke baad poochhte "kitni Black L bikin" to jawab 0 hota. */
    colour: l.colour || "", size: l.size || "",
    qty: l.qty, unitPrice: l.unitPrice, lineTotal: l.lineTotal,
    weightGm: l.weightGm,
  }));

/* ═══════════════════════════════════════════════
   POST /api/store/quote
   Cart page ke liye — daam server se, bina order banaye.
   Koi stock rok nahi lagti, koi coupon nahi ginta.
═══════════════════════════════════════════════ */
router.post("/quote", async (req, res) => {
  try {
    const built = await buildLines(req.body.items);
    if (built.bad) return res.status(built.bad.status).json(built.bad.body);

    const { lines, subtotal, weightGm } = built;
    const settings = await StoreSettings.get();

    /* ── Medals ki bulk chhoot ──
       Coupon se PEHLE, aur sirf medal wali lines par. */
    const bulk = await medalBulkDiscount(lines);

    let discount = 0, couponCode = "", couponError = "";
    if (clean(req.body.couponCode, 40)) {
      const c = await applyCoupon({
        code: req.body.couponCode,
        email: clean(req.body.email, 160).toLowerCase(),
        // Coupon us daam par jo bulk chhoot ke BAAD bacha
        subtotal: Math.max(0, subtotal - bulk.discount),
        lines,
      });
      if (c.ok) { discount = c.discount; couponCode = c.code; }
      else couponError = c.reason;
    }

    const ship = await shippingForCart({ lines, settings });
    const total = Math.max(0, subtotal - bulk.discount - discount + ship.shipping);

    res.json({
      success: true,
      amounts: {
        subtotal,
        bulkDiscount: bulk.discount,
        discount,
        shipping: ship.shipping,
        total,
      },
      /* Frontend ki SavingsLadder ke liye — khud kuch nahi ginti,
         sirf dikhati hai. nextSaving 0 ho to ladder chhupi rehti hai. */
      medalBulk: {
        qty: bulk.qty,
        subtotal: bulk.subtotal,      // sirf medals ka jod — ladder isi par
        perExtraOff: bulk.perExtraOff,
        nextSaving: bulk.nextSaving,
        discount: bulk.discount,
      },
      shippingNote: ship.why,
      couponCode,
      couponError,
      items: lines.map((l) => ({
        slug: l.slug, variantId: l.variantId, name: l.name, variant: l.variant,
        /* Checkout page inhi se rang/size ke chips banata hai.
           `variant` ("White / L") ko todna frontend ka kaam nahi —
           server ke paas ye alag se hai hi. */
        colour: l.colour || "", size: l.size || "", sku: l.sku || "",
        qty: l.qty, unitPrice: l.unitPrice, lineTotal: l.lineTotal,
      })),
    });
  } catch (err) {
    console.error("store quote:", err);
    res.status(500).json({ success: false, message: "Could not price your cart. Please try again." });
  }
});

/* ═══════════════════════════════════════════════
   POST /api/store/checkout
   Body: { items: [{ slug, variantId, qty }], pata..., couponCode, note }
═══════════════════════════════════════════════ */
router.post("/checkout", async (req, res) => {
  let orderDoc = null;
  let held = [];

  const unwind = async () => {
    for (const h of held) {
      await release(h.productId, h.qty, { variantId: h.variantId }).catch(() => {});
    }
    held = [];
  };

  try {
    /* Purane pade reservations pehle chhod do — ho sakta hai jo maal
       "khatam" dikh raha hai wo sirf kisi adhoore payment ne roka
       ho. Cron nahi hai, isliye safai wahin jahan kaam ho raha hai. */
    await sweepExpired().catch(() => {});

    const bad = required(req.body);
    if (bad) return res.status(400).json({ success: false, message: bad });

    const built = await buildLines(req.body.items);
    if (built.bad) return res.status(built.bad.status).json(built.bad.body);

    const { lines, subtotal, weightGm } = built;

    /* ── Jo cheez alag jagah padi hai, wo akeli hi jayegi ──
       Ek order ka ek hi parcel, ek hi shipping, ek hi tracking. */
    const alone = lines.filter((l) => l.shipsAlone);
    if (alone.length && lines.length > 1) {
      const names = alone.map((l) => l.name);
      return res.status(400).json({
        success: false,
        code: "SHIPS_ALONE",
        slugs: alone.map((l) => l.slug),
        aloneNames: names,
        message:
          names.length === 1
            ? `${names[0]} is kept at a different place, so it has to be ordered on its own. Please check it out separately.`
            : "Some of these items are kept at a different place and have to be ordered on their own.",
      });
    }

    const settings = await StoreSettings.get();
    const email    = clean(req.body.email, 160).toLowerCase();

    /* ── Coupon ──
       Code client se, baaki sab server se. `usedCount` abhi nahi
       badhti — wo paisa aane par (order.js) badhti hai. */
    /* Bulk chhoot dobara SERVER par — quote ka jawab bharosa karne
       layak nahi, wo client se hokar aaya hai. */
    const bulk = await medalBulkDiscount(lines);

    let discount = 0, couponCode = "";
    if (clean(req.body.couponCode, 40)) {
      const c = await applyCoupon({
        code: req.body.couponCode,
        email,
        subtotal: Math.max(0, subtotal - bulk.discount),
        lines,
      });
      if (!c.ok) {
        return res.status(400).json({ success: false, code: "COUPON", message: c.reason });
      }
      discount   = c.discount;
      couponCode = c.code;
    }

    const ship = await shippingForCart({ lines, settings });
    const shipping = ship.shipping;
    const total = Math.max(0, subtotal - bulk.discount - discount + shipping);

    if (total < 1) {
      return res.status(400).json({
        success: false,
        message: "That order total is not valid. Please contact us.",
      });
    }

    /* ── Saara maal rok lo — stock ko abhi haath nahi ──
       Beech mein ek bhi fail hua to pehle wale bhi chhod diye
       jaate hain (reserveMany ke andar). */
    const grab = await reserveMany(
      lines.map((l) => ({ productId: l.product, variantId: l.variantId, qty: l.qty }))
    );
    if (!grab.ok) {
      const which = lines.find(
        (l) =>
          String(l.product) === String(grab.failed.productId) &&
          String(l.variantId || "") === String(grab.failed.variantId || "")
      );
      return res.status(409).json({
        success: false,
        code: "OUT_OF_STOCK",
        name: which ? which.name : "",
        slug: which ? which.slug : "",
        variantId: which ? which.variantId : null,
        message: which ? `${which.name} — ${grab.reason}` : grab.reason,
        left: grab.left,
      });
    }
    held = grab.held;

    /* ── Order bana do (abhi pending) ── */
    const phone10 = String(req.body.phone).replace(/[^0-9]/g, "").slice(-10);

    orderDoc = await StoreOrder.create({
      orderNo: await generateOrderNo(),
      kind: "store",
      email,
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
      items: toOrderItems(lines),
      subtotal,
      couponCode,
      bulkDiscount: bulk.discount,
      discount,
      shipping,
      total,
      paymentMethod: "razorpay",
      customerNote: clean(req.body.note, 300),
      stockReserved: true,
      statusHistory: [
        { status: "pending_payment", note: "Checkout started", by: "customer", at: new Date() },
      ],
    });

    /* ── Razorpay order ──
       ⚠️ notes mein eventSlug JAAN-BUJH KAR nahi hai. Live
       registration ka webhook notes.eventSlug na mile to turant
       ruk jaata hai — isi wajah se wo file chhune ki zaroorat
       nahi padi. Ye naam yahan kabhi mat daalna. */
    const rzp = await razorpay.orders.create({
      amount:   Math.round(total * 100),
      currency: "INR",
      receipt:  orderDoc.orderNo,
      notes: {
        storeOrderNo: orderDoc.orderNo,
        kind: "store",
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
      amounts: { subtotal, bulkDiscount: bulk.discount, discount, shipping, total },
    });
  } catch (err) {
    console.error("store checkout:", err);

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
   POST /api/store/verify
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
      /* Signature galat — kuch mat chhedo. Paisa sach mein aaya
         hoga to webhook use pakad lega; yahan maan lena khatarnak
         hai. */
      return res.status(400).json({ success: false, message: "Payment verification failed." });
    }

    const r = await markPaid({
      razorpayOrderId: razorpay_order_id,
      paymentId: razorpay_payment_id,
    });

    if (!r.ok) return res.status(404).json({ success: false, message: "Order not found." });

    res.json({ success: true, orderNo: r.order.orderNo, email: r.order.email });
  } catch (err) {
    console.error("store verify:", err);
    res.status(500).json({
      success: false,
      message: "Something went wrong. Please contact us with your payment id.",
    });
  }
});

/* ═══════════════════════════════════════════════
   POST /api/store/cancel
   User ne Razorpay ka window band kar diya. Rok turant hata do.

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
   GET /api/store/order/:orderNo?email=
   Login nahi hai, isliye email milna zaroori — warna koi bhi order
   number badal-badal kar doosron ka pata aur phone padh leta.
═══════════════════════════════════════════════ */
router.get("/order/:orderNo", async (req, res) => {
  try {
    const email = clean(req.query.email, 160).toLowerCase();
    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Please enter the email you ordered with.",
      });
    }

    const o = await StoreOrder.findOne({
      orderNo: clean(req.params.orderNo, 40).toUpperCase(),
      email,
    }).lean();

    if (!o) {
      /* Order number galat hai ya email galat — dono ka ek hi
         jawab. Alag jawab dene se koi order number dhoondh sakta
         tha. */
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
        items: o.items.map((i) => ({
          name: i.name, variant: i.variant, image: i.image,
          qty: i.qty, lineTotal: i.lineTotal,
        })),
        subtotal: o.subtotal,
        bulkDiscount: o.bulkDiscount || 0,
        discount: o.discount,
        couponCode: o.couponCode,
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
        statusHistory: (o.statusHistory || []).map((h) => ({
          status: h.status, note: h.note, at: h.at,
        })),
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
