const mongoose      = require("mongoose");
const StoreProduct  = require("../../models/store/StoreProduct");
const StoreOrder    = require("../../models/store/StoreOrder");
const StoreStockLog = require("../../models/store/StoreStockLog");

/* ═══════════════════════════════════════════════════════════════
   VALLEY STORE — STOCK ENGINE

   `medalStock.js` ka bada bhai. Wahi teen shart, wahi tareeka —
   par ab VARIANT ke level par bhi:

     1. stock sirf verified payment ke baad kate
     2. ek saath do log aakhri M size na khareed lein
     3. fail payment stock ko permanently kam na kare

   Do ginti, har jagah:

       dikhne wala maal  =  stock − reserved

       checkout     :  reserved +qty      (stock ko haath nahi)
       payment pakka:  stock −qty, reserved −qty, soldCount +qty
       payment fail :  reserved −qty      (stock ko kuch hua hi nahi)
       20 min baad  :  wahi, apne aap


   ── Variant kyun mushkil tha ──

   Medal par ek hi stock tha, to shart seedhi thi:
       $expr: { $gte: [{ $subtract: ["$stock", "$reserved"] }, n] }

   Variant array ke andar baithta hai, aur Mongo ke saadhe filter
   mein ek hi array element ke DO field ka ghataa nahi kiya ja
   sakta ($elemMatch arithmetic nahi karta). Isliye yahan:

     - filter mein `$expr` + `$filter` — us ek variant ko dhoondho
       jiska (stock − reserved) >= n ho
     - update ek pipeline hai — `$map` se sirf usi variant ka
       `reserved` badhao, baaki jyon ke tyon

   Dono ek hi findOneAndUpdate mein hain. Mongo ek document par ek
   waqt mein ek hi likhai chalata hai aur doosri ko naye document
   par filter dobara jaanchna padta hai — isliye do ek saath aayein
   to ek hi jeetega. Yahi guarantee medal engine bhi use karta hai.

   ⚠️ Read karke phir write karna yahan sabse badi galti hoti.
      Har jagah ek hi atomic update, shart ke saath.


   ── Variant wale product par top-level stock ka kya ──

   Kuch nahi. `pricing.js` ka resolveLine() bhi yahi karta hai:
   variants hon to product ka apna stock dekha hi nahi jaata. Do
   jagah stock rakhna matlab do jagah galat hona.
   ═══════════════════════════════════════════════════════════════ */

/** Jitni der tak bina paise ke maal roka ja sakta hai. Razorpay ka
 *  apna window ~15 min hai; 20 min thoda sa hashiya chhodta hai. */
const HOLD_MINUTES = 20;

const toOid = (v) => {
  if (!v) return null;
  if (v instanceof mongoose.Types.ObjectId) return v;
  try { return new mongoose.Types.ObjectId(String(v)); } catch { return null; }
};

const liveVariants = (p) =>
  (Array.isArray(p?.variants) ? p.variants : []).filter((v) => v.isActive !== false);

/** Product par variants chal rahe hain? */
const hasVariants = (p) => liveVariants(p).length > 0;

const findVariant = (p, variantId) => {
  const id = String(variantId || "");
  return (Array.isArray(p?.variants) ? p.variants : [])
    .find((v) => String(v._id) === id) || null;
};

/** Kitna maal sach mein khareeda ja sakta hai.
 *  variantId do to us variant ka, warna product ka apna. */
const available = (p, variantId = null) => {
  const src = variantId ? findVariant(p, variantId) : p;
  if (!src) return 0;
  return Math.max(0, (Number(src.stock) || 0) - (Number(src.reserved) || 0));
};

/* ───────────────────────────────────────────────────────────────
   Ek variant ka reserved badhana / ghatana — pipeline ka tukda.
   `delta` plus ya minus. Minus mein 0 par ruk jaata hai, taaki do
   baar release hone par reserved negative na ho jaye.
─────────────────────────────────────────────────────────────── */
const bumpVariantReserved = (vid, delta) => [
  {
    $set: {
      variants: {
        $map: {
          input: { $ifNull: ["$variants", []] },
          as: "v",
          in: {
            $cond: [
              { $eq: ["$$v._id", vid] },
              {
                $mergeObjects: [
                  "$$v",
                  {
                    reserved: {
                      $max: [0, { $add: [{ $ifNull: ["$$v.reserved", 0] }, delta] }],
                    },
                  },
                ],
              },
              "$$v",
            ],
          },
        },
      },
    },
  },
];

/* ───────────────────────────────────────────────────────────────
   RESERVE — checkout par

   Shart database ke andar hi lagti hai, isliye do request ek saath
   aayein to Mongo ek hi ko jeetne deta hai. Doosri ko `null` milta
   hai aur use saaf "itna hi bacha hai" bola jaata hai — paisa
   maangne se PEHLE.

   opts:
     variantId — variant wale product par zaroori
     kind      — "medal" / "store"; diya to filter mein bhi lagega
                 (medal routes apni suraksha banaye rakh sakein)
     noun      — error message mein kya kahein ("medal" / "item")
─────────────────────────────────────────────────────────────── */
const reserve = async (productId, qty, opts = {}) => {
  const { variantId = null, kind = null, noun = "item" } = opts;

  const n = Math.floor(Number(qty) || 0);
  if (n < 1) return { ok: false, reason: `Please choose at least one ${noun}.` };

  const kindFilter = kind ? { kind } : {};

  /* ── variant wala raasta ── */
  if (variantId) {
    const vid = toOid(variantId);
    if (!vid) return { ok: false, reason: "That option is not available." };

    const updated = await StoreProduct.findOneAndUpdate(
      {
        _id: productId,
        isPublished: true,
        ...kindFilter,
        // us ek variant ko dhoondho jiska (stock − reserved) >= n
        $expr: {
          $gt: [
            {
              $size: {
                $filter: {
                  input: { $ifNull: ["$variants", []] },
                  as: "v",
                  cond: {
                    $and: [
                      { $eq: ["$$v._id", vid] },
                      { $ne: ["$$v.isActive", false] },
                      {
                        $gte: [
                          {
                            $subtract: [
                              { $ifNull: ["$$v.stock", 0] },
                              { $ifNull: ["$$v.reserved", 0] },
                            ],
                          },
                          n,
                        ],
                      },
                    ],
                  },
                },
              },
            },
            0,
          ],
        },
      },
      bumpVariantReserved(vid, n),
      { new: true }
    );

    if (updated) return { ok: true, product: updated, variantId: String(vid) };

    /* Nahi mila — ab sirf wajah batani hai. Faisla upar ho chuka
       hai; ye query message banane ke liye hai. */
    const p = await StoreProduct.findById(productId).lean();
    if (!p || (kind && p.kind !== kind))
      return { ok: false, reason: "This item is not available." };
    if (!p.isPublished)
      return { ok: false, reason: "This item is not on sale right now." };

    const v = findVariant(p, vid);
    if (!v)             return { ok: false, reason: "That option is not available." };
    if (v.isActive === false)
      return { ok: false, reason: `${v.label} is not on sale right now.` };

    const left = available(p, vid);
    if (left <= 0)
      return { ok: false, left: 0, reason: `${v.label} just went out of stock.` };

    return {
      ok: false,
      left,
      reason:
        left === 1
          ? `Only 1 left in ${v.label} — please change the quantity to 1.`
          : `Only ${left} left in ${v.label} — please reduce the quantity.`,
    };
  }

  /* ── bina variant ka raasta — bilkul wahi jo medal engine karta hai ── */
  const updated = await StoreProduct.findOneAndUpdate(
    {
      _id: productId,
      isPublished: true,
      ...kindFilter,
      // (stock − reserved) >= n   — poora hisaab Mongo ke andar
      $expr: { $gte: [{ $subtract: ["$stock", { $ifNull: ["$reserved", 0] }] }, n] },
    },
    { $inc: { reserved: n } },
    { new: true }
  );

  if (updated) return { ok: true, product: updated, variantId: null };

  const p = await StoreProduct.findById(productId).lean();

  if (!p || (kind && p.kind !== kind))
    return { ok: false, reason: `This ${noun} is not available.` };
  if (!p.isPublished)
    return { ok: false, reason: `This ${noun} is not on sale right now.` };

  /* Variant wale product par bina variant ke reserve maanga gaya.
     Chup-chaap top-level stock ghatana sabse khatarnak hota — wahan
     ka stock kisi ka nahi hota. Saaf mana karte hain. */
  if (hasVariants(p))
    return { ok: false, reason: "Please choose an option before adding this to your cart." };

  const left = available(p);
  if (left <= 0) return { ok: false, left: 0, reason: `This ${noun} just went out of stock.` };

  return {
    ok: false,
    left,
    reason:
      left === 1
        ? "Only 1 left — please change the quantity to 1."
        : `Only ${left} left — please reduce the quantity.`,
  };
};

/* ───────────────────────────────────────────────────────────────
   RELEASE — payment fail, cancel, ya waqt khatam

   `stock` ko chhua hi nahi jaata, sirf rok hatti hai.
   0 par rukta hai, taaki do baar release hone par reserved minus
   mein na chala jaye.
─────────────────────────────────────────────────────────────── */
const release = async (productId, qty, opts = {}) => {
  const { variantId = null } = opts;
  const n = Math.floor(Number(qty) || 0);
  if (n < 1) return;

  if (variantId) {
    const vid = toOid(variantId);
    if (!vid) return;
    await StoreProduct.updateOne({ _id: productId }, bumpVariantReserved(vid, -n));
    return;
  }

  await StoreProduct.updateOne(
    { _id: productId },
    [
      {
        $set: {
          reserved: { $max: [0, { $subtract: [{ $ifNull: ["$reserved", 0] }, n] }] },
        },
      },
    ]
  );
};

/* ───────────────────────────────────────────────────────────────
   FINALISE — payment verify hone ke baad. YAHI jagah hai jahan
   `stock` sach mein ghatta hai.

   ⚠️ Pehle ORDER par taala, product par baad mein.
   `stockApplied: false → true` ek atomic findOneAndUpdate hai: agar
   webhook aur verify dono ek saath aayein, ya wahi webhook paanch
   baar aaye, to sirf ek hi call aage badhti hai. Baaki ko `null`
   milta hai aur wo chup-chaap laut jaati hain.
─────────────────────────────────────────────────────────────── */
const finalise = async (orderId) => {
  const order = await StoreOrder.findOneAndUpdate(
    { _id: orderId, stockApplied: false },
    { $set: { stockApplied: true } },
    { new: true }
  );

  // Koi aur pehle hi kar chuka — bilkul theek hai, dobara nahi karna
  if (!order) return { ok: true, alreadyDone: true };

  for (const item of order.items || []) {
    if (!item.product) continue;
    const n = Math.floor(Number(item.qty) || 0);
    if (n < 1) continue;

    const vid = toOid(item.variantId);

    /* ── variant wali line ──
       Filter mein `$$v.stock >= n` ki shart hai, isliye variant ka
       stock kabhi minus nahi ho sakta. */
    if (vid) {
      const before = await StoreProduct.findOneAndUpdate(
        {
          _id: item.product,
          $expr: {
            $gt: [
              {
                $size: {
                  $filter: {
                    input: { $ifNull: ["$variants", []] },
                    as: "v",
                    cond: {
                      $and: [
                        { $eq: ["$$v._id", vid] },
                        { $gte: [{ $ifNull: ["$$v.stock", 0] }, n] },
                      ],
                    },
                  },
                },
              },
              0,
            ],
          },
        },
        [
          {
            $set: {
              variants: {
                $map: {
                  input: { $ifNull: ["$variants", []] },
                  as: "v",
                  in: {
                    $cond: [
                      { $eq: ["$$v._id", vid] },
                      {
                        $mergeObjects: [
                          "$$v",
                          {
                            stock:     { $subtract: [{ $ifNull: ["$$v.stock", 0] }, n] },
                            reserved:  { $max: [0, { $subtract: [{ $ifNull: ["$$v.reserved", 0] }, n] }] },
                            soldCount: { $add: [{ $ifNull: ["$$v.soldCount", 0] }, n] },
                          },
                        ],
                      },
                      "$$v",
                    ],
                  },
                },
              },
              // product ka apna bika bhi chalta rahe — admin ke kul ginti ke liye
              soldCount: { $add: [{ $ifNull: ["$soldCount", 0] }, n] },
            },
          },
        ],
        { new: false }
      );

      if (!before) {
        /* Yahan pahunchna nahi chahiye — reserve ne jagah rok rakhi
           thi. Par admin ne beech mein stock ghata diya ho to ho
           sakta hai. Paisa aa chuka hai, isliye order rokte nahi:
           saaf log chhodte hain taaki admin ko pata chale. */
        console.error(
          `⚠️ Store stock finalise nahi hua (paisa aa chuka hai): order ${order.orderNo}, product ${item.product}, variant ${vid}, qty ${n}`
        );
        continue;
      }

      const bv = findVariant(before, vid);
      const beforeStock = Number(bv?.stock) || 0;

      await StoreStockLog.create({
        product:   item.product,
        variantId: vid,
        delta:     -n,
        before:    beforeStock,
        after:     beforeStock - n,
        reason:    "order",
        order:     order._id,
        by:        "system",
        note:      `Order ${order.orderNo}${item.variant ? ` — ${item.variant}` : ""}`,
      }).catch((err) => console.error("stock log:", err.message));

      continue;
    }

    /* ── bina variant ki line — medal engine jaisa hi ── */
    const before = await StoreProduct.findOneAndUpdate(
      { _id: item.product, stock: { $gte: n } },
      [
        {
          $set: {
            stock:     { $subtract: ["$stock", n] },
            reserved:  { $max: [0, { $subtract: [{ $ifNull: ["$reserved", 0] }, n] }] },
            soldCount: { $add: [{ $ifNull: ["$soldCount", 0] }, n] },
          },
        },
      ],
      { new: false }
    );

    if (!before) {
      console.error(
        `⚠️ Store stock finalise nahi hua (paisa aa chuka hai): order ${order.orderNo}, product ${item.product}, qty ${n}`
      );
      continue;
    }

    await StoreStockLog.create({
      product: item.product,
      delta:   -n,
      before:  before.stock,
      after:   before.stock - n,
      reason:  "order",
      order:   order._id,
      by:      "system",
      note:    `Order ${order.orderNo}`,
    }).catch((err) => console.error("stock log:", err.message));
  }

  return { ok: true, alreadyDone: false, order };
};

/* ───────────────────────────────────────────────────────────────
   RELEASE ORDER — poore order ki rok hatao (fail / cancel)

   `stockReserved: true → false` par bhi atomic taala, taaki do baar
   release hokar reserved galat na ho jaye.
─────────────────────────────────────────────────────────────── */
const releaseOrder = async (orderId, reason = "cancel") => {
  const order = await StoreOrder.findOneAndUpdate(
    { _id: orderId, stockReserved: true, stockApplied: false },
    { $set: { stockReserved: false } },
    { new: true }
  );

  if (!order) return { ok: true, alreadyDone: true };

  for (const item of order.items || []) {
    if (!item.product) continue;
    await release(item.product, item.qty, { variantId: item.variantId || null });

    /* Log mein delta 0 — kyunki `stock` sach mein kabhi ghata hi
       nahi tha, sirf rok lagi thi aur hat gayi. Jhootha +N likhna
       admin ko confuse karta ki maal wapas kahan se aaya. */
    await StoreStockLog.create({
      product:   item.product,
      variantId: item.variantId || null,
      delta:     0,
      reason,
      order:     order._id,
      by:        "system",
      note:      `Hold released (${item.qty})${item.variant ? ` — ${item.variant}` : ""} — ${order.orderNo}`,
    }).catch(() => {});
  }

  return { ok: true, alreadyDone: false, order };
};

/* ───────────────────────────────────────────────────────────────
   SWEEP — bina paise ke pade reservations chhodna

   Cron nahi hai is project mein, aur sirf iske liye lagana zyadti
   hoti. Isliye ye har checkout se pehle aur admin ke orders page
   par khud chal jaata hai — jahan kaam ho raha hai, wahin safai.

   kind diya to sirf us tarah ke order — medal store apni safai
   alag rakh sake.
─────────────────────────────────────────────────────────────── */
const sweepExpired = async (minutes = HOLD_MINUTES, opts = {}) => {
  const { kind = null } = opts;
  const cutoff = new Date(Date.now() - minutes * 60 * 1000);

  const stale = await StoreOrder.find({
    ...(kind ? { kind } : {}),
    paymentStatus: "pending",
    stockReserved: true,
    stockApplied: false,
    createdAt: { $lt: cutoff },
  })
    .select("_id")
    .limit(100)        // ek baar mein itne hi — request dheemi na ho
    .lean();

  let n = 0;
  for (const o of stale) {
    const r = await releaseOrder(o._id, "cancel");
    if (!r.alreadyDone) {
      await StoreOrder.updateOne(
        { _id: o._id },
        {
          $set: { paymentStatus: "cancelled", orderStatus: "cancelled", cancelledAt: new Date() },
          $push: {
            statusHistory: {
              status: "cancelled",
              note: `Payment not completed in ${minutes} minutes`,
              by: "system",
              at: new Date(),
            },
          },
        }
      );
      n++;
    }
  }
  return n;
};

/* ───────────────────────────────────────────────────────────────
   RESERVE MANY — cart ke liye

   ⚠️ Yahan "sab ya kuch nahi" chahiye. Agar cart mein teen cheezein
   hain aur teesri khatam ho chuki hai, to pehli do ki rok bhi
   hatani padegi — warna wo do 20 minute tak bina wajah atki
   rahengi jabki order bana hi nahi.

   Mongo mein kai document par ek saath transaction standalone
   server par nahi chalta, isliye haath se palatte hain: jo rok
   lagayi thi, wahi wapas kholte hain.
─────────────────────────────────────────────────────────────── */
const reserveMany = async (lines, opts = {}) => {
  const held = [];

  for (const line of lines) {
    const r = await reserve(line.productId, line.qty, {
      variantId: line.variantId ?? null,
      kind:      line.kind ?? opts.kind ?? null,
      noun:      opts.noun ?? "item",
    });

    if (!r.ok) {
      // Jo abhi tak roka tha, sab chhod do
      for (const h of held) {
        await release(h.productId, h.qty, { variantId: h.variantId }).catch(() => {});
      }
      return { ok: false, failed: line, reason: r.reason, left: r.left ?? 0 };
    }

    held.push({
      productId: line.productId,
      variantId: line.variantId ?? null,
      qty:       line.qty,
      product:   r.product,
    });
  }

  return { ok: true, held };
};

module.exports = {
  HOLD_MINUTES,
  available,
  hasVariants,
  findVariant,
  reserve,
  release,
  reserveMany,
  releaseOrder,
  finalise,
  sweepExpired,
};
