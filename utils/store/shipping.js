const StoreCategory = require("../../models/store/StoreCategory");

/* ═══════════════════════════════════════════════════════════════
   VALLEY STORE — SHIPPING

   Ek hi jagah jahan shipping gini jaati hai. Quote, checkout aur
   admin — teeno yahi bulate hain, taaki cart par kuch aur aur
   payment par kuch aur kabhi na dikhe.


   ── Niyam ──

   1. Har line ki apni category ka niyam dekha jaata hai.
      Category ka mode "inherit" ho (default) to store ki aam
      setting chalti hai.

   2. "free" wali lines shipping ke hisaab se BAHAR nikal di jaati
      hain — na unka daam ginti mein, na unka wazan.

      Medals yahi hain. Aaj tak free bheje ja rahe hain, aur Valley
      Store mein milate waqt wo fayda chheen lena galat hota.

   3. Bachi hui lines par shipping EK BAAR lagti hai, har line par
      nahi. Do alag category ho to dono mein se BADA charge lagta
      hai — dono jod dena do baar paisa lena hota.

   4. `freeShippingOver` bachi hui lines ke daam par lagta hai, poore
      cart par nahi. Warna ₹2000 ke medal ke saath ek ₹200 ki
      T-shirt bhi free ho jaati, jabki medal to waise hi free tha.

   5. Poora cart free wali categories ka ho → shipping 0.


   ⚠️ `kind: "medal"` ko hamesha free maana jaata hai, chahe
   category lagi ho ya nahi. Ye jaan-bujh kar hai: agar kabhi koi
   medal bina category ke reh gaya (ya nayi category galat ban
   gayi), to purane customer par achanak shipping nahi lagni
   chahiye. Suraksha ka doosra taala.
   ═══════════════════════════════════════════════════════════════ */

const num = (v) => Number(v) || 0;

/** Category ke documents, id se — ek hi query mein. */
const loadCategoryRules = async (lines) => {
  const ids = new Set();
  for (const l of lines) for (const c of l.categoryIds || []) ids.add(String(c));
  if (!ids.size) return new Map();

  const cats = await StoreCategory.find({ _id: { $in: [...ids] } })
    .select("_id name slug shippingMode shippingFlat shippingPerKg freeShippingOver")
    .lean();

  return new Map(cats.map((c) => [String(c._id), c]));
};

/**
 * Ek line ka niyam.
 * Product kai category mein ho sakta hai — aisa case mein SABSE
 * SASTA niyam lagta hai (free > inherit/flat). Customer ko fayda
 * dena behtar hai bajaye uske ki wo do category ke beech phansa
 * rahe.
 */
const ruleForLine = (line, byId) => {
  // Medal hamesha free — upar wali wajah
  if (line.kind === "medal") return { mode: "free", source: "medal" };

  const mine = (line.categoryIds || [])
    .map((c) => byId.get(String(c)))
    .filter(Boolean)
    .filter((c) => c.shippingMode && c.shippingMode !== "inherit");

  if (!mine.length) return { mode: "inherit", source: "store" };

  // Koi bhi category free kehti ho to free
  const free = mine.find((c) => c.shippingMode === "free");
  if (free) return { mode: "free", source: free.slug };

  // Warna sabse mehnga nahi — pehla non-inherit. Niche max liya jaata hai.
  const c = mine[0];
  return {
    mode: c.shippingMode,
    flat: num(c.shippingFlat),
    perKg: num(c.shippingPerKg),
    freeOver: num(c.freeShippingOver),
    source: c.slug,
  };
};

/**
 * Poore cart ki shipping.
 *
 * @param lines    [{ lineTotal, weightGm, qty, kind, categoryIds[] }]
 * @param settings StoreSettings ka document
 *
 * Lautata hai:
 *   { shipping, freeLines, chargedLines, why }
 *   `why` sirf samajhne ke liye hai — admin aur test padh sakein.
 */
const shippingForCart = async ({ lines = [], settings = {} }) => {
  const byId = await loadCategoryRules(lines);

  const charged = [];   // jin par shipping lag sakti hai
  const free = [];      // jo bilkul bahar hain
  const rules = [];     // kaunse niyam lage

  for (const l of lines) {
    const r = ruleForLine(l, byId);
    if (r.mode === "free") { free.push({ ...l, _rule: r }); continue; }
    charged.push({ ...l, _rule: r });
    rules.push(r);
  }

  if (!charged.length) {
    return {
      shipping: 0,
      freeLines: free.length,
      chargedLines: 0,
      why: free.length
        ? "Everything in this order ships free."
        : "Nothing to ship.",
    };
  }

  const subtotal = charged.reduce((n, l) => n + num(l.lineTotal), 0);
  const weightGm = charged.reduce((n, l) => n + num(l.weightGm) * num(l.qty), 0);

  /* Store ki aam setting — "inherit" wali lines ke liye */
  const storeRule = {
    mode:     settings.shippingMode || "flat",
    flat:     num(settings.shippingFlat),
    perKg:    num(settings.shippingPerKg),
    freeOver: num(settings.freeShippingOver),
  };

  /* Har alag niyam ka charge nikaalo, phir unme se SABSE BADA lo.
     Jod dena do baar paisa lena hota. */
  const seen = new Map();
  for (const r of rules) {
    const use = r.mode === "inherit" ? storeRule : r;
    const key = `${use.mode}|${use.flat}|${use.perKg}|${use.freeOver}`;
    if (!seen.has(key)) seen.set(key, use);
  }
  if (!seen.size) seen.set("store", storeRule);

  let charge = 0;
  for (const use of seen.values()) {
    /* freeOver bachi hui lines ke daam par — poore cart par nahi.
       Warna mehnge medal ke saath sasti T-shirt bhi free ho jaati. */
    if (use.freeOver > 0 && subtotal >= use.freeOver) continue;

    if (use.mode === "free") continue;

    if (use.mode === "weight") {
      const kg = Math.max(1, Math.ceil(weightGm / 1000));
      charge = Math.max(charge, kg * use.perKg);
      continue;
    }
    charge = Math.max(charge, use.flat);   // flat
  }

  return {
    shipping: Math.max(0, Math.round(charge)),
    freeLines: free.length,
    chargedLines: charged.length,
    why: free.length
      ? `${free.length} item${free.length === 1 ? "" : "s"} ship free; the rest are charged once.`
      : "Charged once for this order.",
  };
};

module.exports = { shippingForCart, ruleForLine };
