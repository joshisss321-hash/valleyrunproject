const StoreCoupon = require("../../models/store/StoreCoupon");
const StoreOrder  = require("../../models/store/StoreOrder");

/* ═══════════════════════════════════════════════════════════════
   COUPON — jaanch aur hisaab, poora SERVER par

   ⚠️ Frontend se sirf CODE aata hai. Kitna discount hai, kitna
   lagega, lag bhi sakta hai ya nahi — ye sab yahin tay hota hai.
   Frontend ka bheja hua `discount` kahin padha hi nahi jaata.

   Ginti (`usedCount`) yahan NAHI badhti. Wo tabhi badhti hai jab
   paisa sach mein aa jaye (`order.js` ka markPaid) — warna har
   adhoora checkout coupon kha jaata aur "100 baar chalega" wala
   coupon 10 bikri mein khatam ho jaata.
   ═══════════════════════════════════════════════════════════════ */

const round = (n) => Math.round(Number(n) || 0);

/**
 * @param code      customer ne jo likha
 * @param email     kis par per-customer hadd ginni hai
 * @param subtotal  shipping se PEHLE ka jod
 * @param lines     [{ productId, categoryIds: [] }] — product/category wale coupon ke liye
 *
 * Lautata hai:
 *   { ok: false, reason }                     — na lage
 *   { ok: true, coupon, discount, code }      — lage, itna
 */
const applyCoupon = async ({ code, email, subtotal, lines = [] }) => {
  const want = String(code || "").trim().toUpperCase();
  if (!want) return { ok: false, reason: "Please enter a coupon code." };

  const c = await StoreCoupon.findOne({ code: want }).lean();

  /* Hai hi nahi, ya band hai — dono ka ek hi jawab. Alag jawab dene
     se koi code andaz kar ke dhoondh sakta tha ki kaun sa asli hai. */
  if (!c || c.active === false) {
    return { ok: false, reason: "That coupon code is not valid." };
  }

  const now = new Date();
  if (c.startsAt && now < new Date(c.startsAt)) {
    return { ok: false, reason: "That coupon is not active yet." };
  }
  if (c.expiresAt && now > new Date(c.expiresAt)) {
    return { ok: false, reason: "That coupon has expired." };
  }

  if (c.totalLimit > 0 && (c.usedCount || 0) >= c.totalLimit) {
    return { ok: false, reason: "That coupon has been fully used." };
  }

  const minOrder = Number(c.minOrder) || 0;
  if (minOrder > 0 && subtotal < minOrder) {
    return {
      ok: false,
      reason: `This coupon needs an order of ₹${minOrder} or more.`,
    };
  }

  /* ── Per-customer hadd ──
     `usedBy` par ginte hain, kyunki wahi coupon ke saath hi rehta
     hai. Email se, kyunki store par login zaroori nahi. */
  const mail = String(email || "").trim().toLowerCase();
  if (c.perCustomerLimit > 0 && mail) {
    const mine = (c.usedBy || []).filter(
      (u) => String(u.email || "").toLowerCase() === mail
    ).length;
    if (mine >= c.perCustomerLimit) {
      return {
        ok: false,
        reason:
          c.perCustomerLimit === 1
            ? "You have already used this coupon."
            : `You have already used this coupon ${c.perCustomerLimit} times.`,
      };
    }
  }

  /* ── Sirf pehle order par ──
     Koi bhi paid order mila to ye pehla nahi hai. */
  if (c.firstOrderOnly && mail) {
    const had = await StoreOrder.countDocuments({ email: mail, paymentStatus: "paid" });
    if (had > 0) {
      return { ok: false, reason: "This coupon is only for your first order." };
    }
  }

  /* ── Sirf kuch products / categories par ──
     Jitna hissa un cheezon ka hai, discount usi par lagta hai. */
  const onlyProducts   = (c.productIds  || []).map(String);
  const onlyCategories = (c.categoryIds || []).map(String);

  let base = subtotal;

  if (onlyProducts.length || onlyCategories.length) {
    base = 0;
    for (const l of lines) {
      const pid  = String(l.productId || "");
      const cats = (l.categoryIds || []).map(String);

      const hitP = onlyProducts.length   && onlyProducts.includes(pid);
      const hitC = onlyCategories.length && cats.some((x) => onlyCategories.includes(x));

      if (hitP || hitC) base += Number(l.lineTotal) || 0;
    }

    if (base <= 0) {
      return { ok: false, reason: "This coupon does not apply to anything in your cart." };
    }
  }

  /* ── Ab asli hisaab ── */
  let discount =
    c.discountType === "flat"
      ? Number(c.value) || 0
      : (base * (Number(c.value) || 0)) / 100;

  const cap = Number(c.maxDiscount) || 0;
  if (cap > 0 && discount > cap) discount = cap;

  // Jitne ka saamaan hai usse zyada chhoot kabhi nahi
  if (discount > base) discount = base;

  discount = round(discount);

  if (discount < 1) {
    return { ok: false, reason: "That coupon does not reduce this order." };
  }

  return { ok: true, coupon: c, code: c.code, discount };
};

module.exports = { applyCoupon };
