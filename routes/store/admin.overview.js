const express = require("express");
const router = express.Router();

const StoreProduct  = require("../../models/store/StoreProduct");
const StoreOrder    = require("../../models/store/StoreOrder");
const StoreStockLog = require("../../models/store/StoreStockLog");
const { protect } = require("../../middleware/auth");
const { sweepExpired } = require("../../utils/store/stock");

/* ═══════════════════════════════════════════════════════════════
   VALLEY STORE — ADMIN OVERVIEW

   Har ginti seedha database se. Koi cached number nahi, koi
   andaza nahi.

   ⚠️ Paisa sirf PAID order se ginte hain. Pending aur failed
   order jod dena sabse aam galti hai — dashboard par kamai asli
   se bahut zyada dikhti hai aur admin usi par bharosa kar leta
   hai.
   ═══════════════════════════════════════════════════════════════ */

router.use(protect);

const NOT_MEDAL = { kind: { $ne: "medal" } };
const PAID = { ...NOT_MEDAL, paymentStatus: "paid" };

const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);

router.get("/", async (req, res) => {
  try {
    await sweepExpired(20, { kind: "store" }).catch(() => {});

    const [
      money,
      byPayment,
      byStatus,
      productCounts,
      lowStock,
      outOfStock,
      bestSellers,
      recentOrders,
      recentStock,
      last30,
    ] = await Promise.all([
      /* Kul kamai + kitne paid order */
      StoreOrder.aggregate([
        { $match: PAID },
        { $group: {
            _id: null,
            revenue:  { $sum: "$total" },
            shipping: { $sum: "$shipping" },
            discount: { $sum: "$discount" },
            orders:   { $sum: 1 },
        } },
      ]),

      StoreOrder.aggregate([
        { $match: NOT_MEDAL },
        { $group: { _id: "$paymentStatus", n: { $sum: 1 } } },
      ]),

      StoreOrder.aggregate([
        { $match: PAID },
        { $group: { _id: "$orderStatus", n: { $sum: 1 } } },
      ]),

      StoreProduct.aggregate([
        { $match: NOT_MEDAL },
        { $group: { _id: "$isPublished", n: { $sum: 1 } } },
      ]),

      /* Kam stock — variant wale product par har variant alag se
         dekha jaata hai, kyunki M khatam ho sakti hai jabki L
         bhari padi ho. Poore product ka jod dekh lena wahi galti
         hoti jo listing par "in stock" dikha deti hai. */
      StoreProduct.aggregate([
        { $match: { ...NOT_MEDAL, isPublished: true } },
        { $project: {
            name: 1, slug: 1, lowStockAt: { $ifNull: ["$lowStockAt", 5] },
            stock: 1, reserved: { $ifNull: ["$reserved", 0] },
            variants: { $ifNull: ["$variants", []] },
        } },
        { $project: {
            name: 1, slug: 1, lowStockAt: 1,
            rows: {
              $cond: [
                { $gt: [{ $size: "$variants" }, 0] },
                { $map: {
                    input: { $filter: {
                      input: "$variants", as: "v",
                      cond: { $ne: ["$$v.isActive", false] },
                    } },
                    as: "v",
                    in: {
                      label: "$$v.label",
                      left: { $subtract: [
                        { $ifNull: ["$$v.stock", 0] },
                        { $ifNull: ["$$v.reserved", 0] },
                      ] },
                    },
                } },
                [{ label: "", left: { $subtract: ["$stock", "$reserved"] } }],
              ],
            },
        } },
        { $unwind: "$rows" },
        { $match: { $expr: { $lte: ["$rows.left", "$lowStockAt"] } } },
        { $project: { name: 1, slug: 1, label: "$rows.label", left: "$rows.left", lowStockAt: 1 } },
        { $sort: { left: 1 } },
        { $limit: 30 },
      ]),

      StoreProduct.countDocuments({
        ...NOT_MEDAL, isPublished: true,
        $expr: {
          $and: [
            { $eq: [{ $size: { $ifNull: ["$variants", []] } }, 0] },
            { $lte: [{ $subtract: ["$stock", { $ifNull: ["$reserved", 0] }] }, 0] },
          ],
        },
      }),

      StoreProduct.find({ ...NOT_MEDAL, soldCount: { $gt: 0 } })
        .sort({ soldCount: -1 }).limit(8)
        .select("name slug soldCount price featuredImage").lean(),

      StoreOrder.find(NOT_MEDAL)
        .sort({ createdAt: -1 }).limit(10)
        .select("orderNo name total paymentStatus orderStatus createdAt").lean(),

      StoreStockLog.find({})
        .sort({ createdAt: -1 }).limit(12)
        .populate("product", "name slug kind")
        .lean(),

      /* Pichhle 30 din ka din-wise paisa — chart ke liye */
      StoreOrder.aggregate([
        { $match: { ...PAID, paidAt: { $gte: daysAgo(30) } } },
        { $group: {
            _id: { $dateToString: { format: "%Y-%m-%d", date: "$paidAt" } },
            revenue: { $sum: "$total" },
            orders:  { $sum: 1 },
        } },
        { $sort: { _id: 1 } },
      ]),
    ]);

    const m = money[0] || { revenue: 0, shipping: 0, discount: 0, orders: 0 };
    const pay = Object.fromEntries(byPayment.map((r) => [r._id || "unknown", r.n]));
    const ship = Object.fromEntries(byStatus.map((r) => [r._id || "unknown", r.n]));
    const prod = Object.fromEntries(productCounts.map((r) => [r._id ? "published" : "draft", r.n]));

    res.json({
      success: true,
      money: {
        revenue:  m.revenue,
        shipping: m.shipping,
        discount: m.discount,
        paidOrders: m.orders,
        avgOrder: m.orders ? Math.round(m.revenue / m.orders) : 0,
      },
      orders: {
        paid:      pay.paid      || 0,
        pending:   pay.pending   || 0,
        failed:    pay.failed    || 0,
        cancelled: pay.cancelled || 0,
        refunded:  pay.refunded  || 0,
        total: Object.values(pay).reduce((a, b) => a + b, 0),
      },
      /* Ye sirf PAID orders ka safar hai — jinka paisa aaya aur
         ab bhejne ka kaam baki hai. */
      fulfilment: {
        confirmed:  ship.confirmed  || 0,
        processing: ship.processing || 0,
        packed:     ship.packed     || 0,
        shipped:    ship.shipped    || 0,
        delivered:  ship.delivered  || 0,
        toPack: (ship.confirmed || 0) + (ship.processing || 0),
      },
      products: {
        published: prod.published || 0,
        draft:     prod.draft     || 0,
        total:    (prod.published || 0) + (prod.draft || 0),
        outOfStock,
        lowStockCount: lowStock.length,
      },
      lowStock,
      bestSellers,
      recentOrders,
      recentStock: recentStock.map((l) => ({
        product: l.product?.name || "(deleted)",
        slug:    l.product?.slug || "",
        kind:    l.product?.kind || "store",
        variantId: l.variantId || null,
        delta: l.delta, before: l.before, after: l.after,
        reason: l.reason, by: l.by, note: l.note, at: l.createdAt,
      })),
      revenueByDay: last30.map((d) => ({ date: d._id, revenue: d.revenue, orders: d.orders })),
    });
  } catch (err) {
    console.error("store overview:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
