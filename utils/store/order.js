const crypto = require("crypto");

const StoreOrder    = require("../../models/store/StoreOrder");
const StoreCoupon   = require("../../models/store/StoreCoupon");
const MedalSettings = require("../../models/store/MedalSettings");
const StoreSettings = require("../../models/store/StoreSettings");
const sendEmail     = require("../sendEmail");
const { finalise, releaseOrder } = require("./stock");
const medalOrderEmail = require("../emailTemplates/medalOrder");
const storeOrderEmail = require("../emailTemplates/storeOrder");

/* ═══════════════════════════════════════════════════════════════
   STORE ORDER — payment pakka hone par kya hota hai, EK jagah

   Pehle ye `medalOrder.js` tha aur sirf medal orders dekhta tha
   (`findOne({ razorpayOrderId, kind: "medal" })`). Ab Valley Store
   ke apne orders bhi aate hain, isliye `kind` ki rok hata di gayi.

   Takkar ka dar nahi:
     - `razorpayOrderId` har Razorpay order ke liye unique hai
     - event registration bilkul alag collection (`Registration`)
       mein hai, StoreOrder mein aata hi nahi

   `kind` ab sirf EK jagah dekha jaata hai — email bhejte waqt, ki
   medal wali chitthi jaaye ya store wali. Paisa, stock aur status
   ka hisaab dono ke liye bilkul ek jaisa hai.

   Do raaste ispar aate hain: frontend ka verify call, aur Razorpay
   ka webhook. Dono ek saath aa sakte hain, ya webhook paanch baar
   aa sakta hai. Saara bachav yahin andar hai, callers ko kuch
   sochna nahi padta.
   ═══════════════════════════════════════════════════════════════ */

/** Razorpay ka signature — verify call ke liye. */
const validSignature = ({ orderId, paymentId, signature }) => {
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!secret || !signature) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  // Lambai alag ho to timingSafeEqual khud throw karta hai
  if (expected.length !== String(signature).length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
};

/* ───────────────────────────────────────────────────────────────
   markPaid — order ko paid karo aur stock sach mein ghatao

   Idempotent. Dobara bulao to `alreadyDone: true` milta hai aur
   kuch nahi hota: na stock dobara ghatta, na email dobara jaati,
   na coupon ki ginti dobara badhti.
─────────────────────────────────────────────────────────────── */
const markPaid = async ({ razorpayOrderId, paymentId }) => {
  const order = await StoreOrder.findOne({ razorpayOrderId });
  if (!order) return { ok: false, reason: "Order not found" };

  /* Stock pehle. `finalise` ke andar `stockApplied` par atomic
     taala hai — paanch call ek saath aayein to ek hi aage badhti
     hai. Jo jeeti, wahi email bhejegi aur coupon ginegi. */
  const done = await finalise(order._id);

  if (done.alreadyDone) {
    return { ok: true, alreadyDone: true, order };
  }

  await StoreOrder.updateOne(
    { _id: order._id },
    {
      $set: {
        paymentStatus: "paid",
        orderStatus:   "confirmed",
        razorpayPaymentId: paymentId || "",
        paidAt: new Date(),
        stockReserved: false,     // rok ab bikri ban chuki hai
      },
      $push: {
        statusHistory: { status: "confirmed", note: "Payment received", by: "system", at: new Date() },
      },
    }
  );

  const fresh = await StoreOrder.findById(order._id).lean();

  /* Coupon ki ginti yahin badhti hai, checkout par nahi — warna
     adhoore payment bhi coupon kha jaate aur "100 baar chalega"
     wala coupon 10 bikri mein khatam ho jaata.

     `stockApplied` wala taala upar jeet chuka hai, isliye ye ek
     hi baar chalta hai chahe webhook kitni baar aaye. */
  if (fresh.couponCode) {
    await StoreCoupon.updateOne(
      { code: String(fresh.couponCode).toUpperCase() },
      {
        $inc: { usedCount: 1 },
        $push: {
          usedBy: {
            email:   fresh.email,
            orderNo: fresh.orderNo,
            discount: fresh.discount || 0,
            at: new Date(),
          },
        },
      }
    ).catch((e) => console.error("coupon count:", e.message));
  }

  /* Email bhejna order ko nahi rok sakta — paisa aa chuka hai.
     Isliye fire-and-forget, apne catch ke saath. */
  sendOrderEmails(fresh).catch((e) => console.error("store order email:", e.message));

  return { ok: true, alreadyDone: false, order: fresh };
};

/* ───────────────────────────────────────────────────────────────
   Customer ko confirmation, aur admin ko khabar.

   Yahi ek jagah hai jahan medal aur store alag hote hain — kyunki
   dono ki apni settings aur apni chitthi hai.
─────────────────────────────────────────────────────────────── */
const sendOrderEmails = async (order) => {
  const isMedal = order.kind === "medal";

  const settings = isMedal ? await MedalSettings.get() : await StoreSettings.get();
  const storeLabel = isMedal
    ? "Valley Run Medal Store"
    : (settings.storeName || "Valley Store");

  await sendEmail({
    to: order.email,
    subject: `Order confirmed — ${order.orderNo} · ${storeLabel}`,
    html: isMedal
      ? medalOrderEmail({ order, settings })
      : storeOrderEmail({ order, settings }),
  });

  const admins = (isMedal ? settings.notifyEmails : settings.orderNotifyEmails) || [];
  const list = admins.filter(Boolean);
  if (list.length) {
    const lines = order.items
      .map((i) => `${i.qty} × ${i.name}${i.variant ? ` (${i.variant})` : ""}`)
      .join("<br>");
    await sendEmail({
      to: list.join(","),
      subject: `New order ${order.orderNo} — ₹${order.total}`,
      html:
        `<p><strong>${order.orderNo}</strong></p><p>${lines}</p>` +
        `<p>${order.name || ""}<br>${order.phone}<br>${order.email}</p>` +
        `<p>${[order.address?.line1, order.address?.line2, order.address?.landmark,
               order.address?.city, order.address?.state, order.address?.pincode]
               .filter(Boolean).join(", ")}</p>` +
        `<p>Total ₹${order.total} (shipping ₹${order.shipping})</p>`,
    }).catch(() => {});
  }
};

/* ───────────────────────────────────────────────────────────────
   markFailed — payment fail / cancel

   Rok hat jaati hai, `stock` ko kuch hua hi nahi tha.
─────────────────────────────────────────────────────────────── */
const markFailed = async ({ razorpayOrderId, reason = "Payment failed" }) => {
  const order = await StoreOrder.findOne({ razorpayOrderId });
  if (!order) return { ok: false };

  // Paid ho chuka hai to haath mat lagao
  if (order.paymentStatus === "paid") return { ok: true, alreadyPaid: true };

  await releaseOrder(order._id, "cancel");

  await StoreOrder.updateOne(
    { _id: order._id, paymentStatus: { $ne: "paid" } },
    {
      $set: { paymentStatus: "failed", orderStatus: "cancelled", cancelledAt: new Date() },
      $push: { statusHistory: { status: "cancelled", note: reason, by: "system", at: new Date() } },
    }
  );

  return { ok: true };
};

module.exports = { validSignature, markPaid, markFailed, sendOrderEmails };
