/* Event ke packages — resolve, jaanch, daam, aur size ki rok.
 *
 * Poora hisaab EK hi jagah, kyunki paisa teen jagah se guzarta hai
 * (create-order, verify, webhook) aur teeno ka jawab ek hona chahiye.
 *
 * Do pakke usool:
 *   1. Daam hamesha server se. Client jo bheje, dekha bhi nahi jaata.
 *   2. Medal Only ka raasta chhua nahi jaata. Jahan package nahi
 *      chuna gaya, sab kuch bilkul waisa chalta hai jaisa aaj chalta
 *      hai — koi naya hisaab beech mein nahi aata.
 */

const KitSize  = require("../models/KitSize");
const OrderKit = require("../models/OrderKit");
const { effectivePrice } = require("./pricing");

/* Rok kitni der tikti hai. Medal store mein bhi 20 minute hai —
   itne mein Razorpay ka page khulta, UPI aata, aur payment ho jaati
   hai. Isse kam rakha to dheere net wale ka hold beech mein chhoot
   jaata. */
const HOLD_MINUTES = 20;

const MEDAL_ONLY = "medal-only";

/* ── Master switch ────────────────────────────────────────
   Jab tak Render par ye true nahi hota, extra packages na kahin
   dikhte hain na khareede ja sakte hain — chahe admin ne event
   par on kar rakha ho. Ek hi jagah jaanch, isliye koi raasta
   isse bach nahi sakta.

   Flag off = site bilkul aaj jaisi. */
const kitEnabled = () =>
  /* trim isliye: Render ke box mein galti se space lag jaana aam hai,
     aur phir ghanton samajh nahi aata ki feature chalu kyun nahi hua.
     Sirf "true" hi chalu karta hai — "1", "yes", "on" kuch nahi. */
  String(process.env.EVENT_TSHIRT_PACKAGE_ENABLED || "").trim().toLowerCase() === "true";

/* ── Event ke saare packages, ek list mein ──────────────────
   Medal Only hamesha pehla, kyunki wahi default hai aur wahi aaj
   tak chal raha hai. */
const listPackages = (event) => {
  const out = [];

  if (event?.medalOnlyEnabled !== false) {
    out.push({
      id:    MEDAL_ONLY,
      kind:  "medal",
      label: "Medal Only",
      description: "Complete your challenge and earn your exclusive premium finisher medal.",
      price: effectivePrice(event),
      requiresSize: false,
      isActive: true,
      sortOrder: 0,
      product: null,
    });
  }

  /* Flag band = extra packages hain hi nahi */
  if (!kitEnabled()) return out;

  for (const p of event?.packages || []) {
    if (!p?.isActive) continue;
    if (!(Number(p.price) > 0)) continue;   // daam set nahi = bikega hi nahi
    out.push({
      id:    p.id,
      kind:  p.kind || "medal_tshirt",
      label: p.label || p.id,
      badge: p.badge || "",
      description: p.description || "",
      price: Number(p.price),
      /* Sirf tab bhejte hain jab admin ne bhara ho AUR wo asli
         daam se zyada ho. Barabar ya kam ho to kaat kar dikhane ka
         koi matlab hi nahi — wo sirf bhram failata. */
      compareAtPrice:
        Number(p.compareAtPrice) > Number(p.price) ? Number(p.compareAtPrice) : 0,
      requiresSize: !!p.requiresSize,
      isActive: true,
      sortOrder: Number(p.sortOrder) || 1,
      product: p.product || null,
    });
  }

  return out.sort((a, b) => a.sortOrder - b.sortOrder);
};

/* ── Purani rows ka designId ──────────────────────────────
 * Jo KitSize rows design wale badlav se PEHLE bani thin, unme
 * `designId` field hai hi nahi. Mongo mein `{designId: ""}` aise
 * documents se match NAHI karta — field ka na hona aur khali hona
 * do alag baatein hain.
 *
 * Isi se live par kit ek baar unbuyable ho gaya tha: sizes mili
 * hi nahi, to design chhoot gaya aur package bikna band.
 *
 * `{$in: ["", null]}` dono pakad leta hai — `null` missing field
 * se bhi match karta hai. Admin route purani rows ko bhar bhi
 * deta hai, par read ka raasta uska intezaar nahi kar sakta.
 */
const designQuery = (designId) =>
  designId ? designId : { $in: ["", null] };

/* ── Package ke saare designs ─────────────────────────────
   Pehla design `product` se banta hai aur uski id KHALI rehti hai.
   Uske stock rows mein bhi designId khali hai, isliye dono apne aap
   jud jaate hain — koi migration nahi.

   `onlyLive` = sirf wahi jo bik sakte hain (active + kam se kam ek
   photo). Admin ko sab dikhane hote hain, isliye wahan false. */
const designsFor = (cfg, onlyLive = true) => {
  if (!cfg) return [];

  const out = [];
  const prod = cfg.product || {};
  const prodImages = (prod.images || []).filter((i) => i.url);

  /* Design 1 — hamesha pehla, aur uski id khali */
  if (!onlyLive || prodImages.length) {
    out.push({
      id: "",
      name: prod.title || cfg.label || "Event T-Shirt",
      description: prod.description || "",
      images: prodImages,
      isActive: true,
      sortOrder: -1,
    });
  }

  for (const d of cfg.designs || []) {
    const imgs = (d.images || []).filter((i) => i.url);
    if (onlyLive && (!d.isActive || !imgs.length)) continue;
    out.push({
      id: d.id,
      name: d.name || d.id,
      description: d.description || "",
      images: imgs,
      isActive: !!d.isActive,
      sortOrder: Number(d.sortOrder) || 0,
    });
  }

  return out.sort((a, b) => a.sortOrder - b.sortOrder);
};

/* ── Ek package ka config (raw, Event ke andar se) ───────── */
const findPackage = (event, packageId) => {
  if (!packageId || packageId === MEDAL_ONLY) return null;
  return (event?.packages || []).find((p) => p.id === packageId) || null;
};

/* ── Sizes, ginti ke saath ────────────────────────────────
   `available` = stock − reserved. Admin ne size band ki ho to
   available 0 hi maana jaata hai. */
const sizesFor = async (eventId, packageId, designId = "") => {
  const rows = await KitSize.find({ event: eventId, packageId, designId: designQuery(designId) })
    .sort({ sortOrder: 1, label: 1 })
    .lean();

  return rows.map((r) => {
    const avail = Math.max(0, (r.stock || 0) - (r.reserved || 0));
    return {
      label:     r.label,
      isActive:  r.isActive !== false,
      available: r.isActive === false ? 0 : avail,
      inStock:   r.isActive !== false && avail > 0,
    };
  });
};

/* ── Public payload ──────────────────────────────────────
   Jo frontend ko bhejna hai. Exact ginti nahi bhejte — "3 left"
   tabhi jab sach mein kam ho; warna sirf "in stock"/"out". */
const publicPackages = async (event) => {
  const list = listPackages(event);
  const out = [];

  for (const p of list) {
    const row = { ...p };

    if (p.requiresSize) {
      const cfg = findPackage(event, p.id);

      /* Har design ki apni sizes — 20 black M aur 15 gold M alag
         kapde hain, ek ginti mein nahi aa sakte. */
      const designs = [];
      for (const d of designsFor(cfg, true)) {
        const sizes = await sizesFor(event._id, p.id, d.id);
        const rows = sizes.map((s) => ({
          label:   s.label,
          inStock: s.inStock,
          left:    s.available > 0 && s.available <= 5 ? s.available : null,
        }));
        /* Jis design ki ek bhi size nahi bachi, wo chunne layak
           nahi — use dikhana aur phir mana karna sabse bura hota */
        if (!rows.some((x) => x.inStock)) continue;
        designs.push({ ...d, sizes: rows });
      }

      row.designs = designs;

      /* `sizes` abhi bhi pehle design ki — purane frontend aur
         purane link isi par chalte hain, to ise todna nahi hai */
      row.sizes = designs[0]?.sizes || [];

      const anyImage = designsFor(cfg, false).some((d) => d.images.length);
      row.buyable  = designs.length > 0;
      row.notReady = !anyImage;
    } else {
      row.buyable = true;
    }

    out.push(row);
  }

  return out;
};

/* ── Chuna hua package jaancho aur uska daam nikaalo ──────
   create-order yahi call karta hai. Yahan se nikla `price` hi
   Razorpay tak jaata hai — client ka bheja number kahin use nahi
   hota.

   Lautata hai: { ok, package, price, medalPart, requiresSize } ya
   { ok: false, code, message }. */
const resolveSelection = async ({ event, packageId, tshirtSize, designId }) => {
  /* Kuch chuna hi nahi, ya Medal Only — purana raasta, bina kisi
     nayi shart ke */
  if (!packageId || packageId === MEDAL_ONLY) {
    if (event?.medalOnlyEnabled === false) {
      return {
        ok: false, code: "PACKAGE_REQUIRED",
        message: "Please choose a package to continue.",
      };
    }
    return {
      ok: true,
      isMedalOnly: true,
      packageId: MEDAL_ONLY,
      label: "Medal Only",
      price: effectivePrice(event),
      medalPart: effectivePrice(event),
      requiresSize: false,
    };
  }

  if (!kitEnabled()) {
    return {
      ok: false, code: "PACKAGE_UNAVAILABLE",
      message: "That package is not available for this event.",
    };
  }

  const cfg = findPackage(event, packageId);
  if (!cfg || !cfg.isActive) {
    return {
      ok: false, code: "PACKAGE_UNAVAILABLE",
      message: "That package is not available for this event.",
    };
  }

  const price = Number(cfg.price) || 0;
  if (price < 1) {
    return {
      ok: false, code: "PACKAGE_NO_PRICE",
      message: "That package is not available right now.",
    };
  }

  /* Photo hi nahi lagi to bechna nahi hai — banda kya khareed raha
     hai use pata hi nahi chalega */
  const liveDesigns = designsFor(cfg, true);
  if (!liveDesigns.length) {
    console.warn(`⚠️ Package ${packageId} (${event.slug}) par ek bhi design taiyaar nahi — checkout roka`);
    return {
      ok: false, code: "PACKAGE_NOT_READY",
      message: "That package is not available right now.",
    };
  }

  /* ── Design ──
     Kuch na chuna gaya ho to pehla. Purane link (jinme design hai
     hi nahi) isi se chalte rehte hain. */
  const wantDesign = designId === undefined || designId === null
    ? liveDesigns[0].id
    : String(designId).trim();

  const design = liveDesigns.find((d) => d.id === wantDesign);
  if (!design) {
    return {
      ok: false, code: "DESIGN_UNAVAILABLE",
      message: "That T-shirt design is not available. Please pick another one.",
    };
  }

  let size = "";
  if (cfg.requiresSize) {
    size = String(tshirtSize || "").trim().toUpperCase();
    if (!size) {
      return {
        ok: false, code: "SIZE_REQUIRED",
        message: "Please choose a size.",
      };
    }

    const row = await KitSize.findOne({
      event: event._id, packageId, designId: designQuery(design.id), label: size,
    }).lean();
    if (!row || row.isActive === false) {
      return {
        ok: false, code: "SIZE_UNAVAILABLE",
        message: "That size is not available. Please pick another one.",
      };
    }
    if (Math.max(0, (row.stock || 0) - (row.reserved || 0)) < 1) {
      return {
        ok: false, code: "SIZE_OUT_OF_STOCK",
        message: `Size ${size} has just gone out of stock. Please pick another one.`,
      };
    }
  }

  /* Coupon sirf medal wale hisse par lagta hai, poore kit par nahi.
     T-shirt mein asli lagat hai; 10% ka coupon kit par teen guna
     chhoot de deta.

     medalPart = us event ka abhi ka medal daam, par package daam se
     zyada kabhi nahi (admin ne kit ko medal se sasta rakh diya to
     bhi hisaab minus mein na jaaye). */
  const medalPart = Math.min(price, effectivePrice(event) || price);

  return {
    ok: true,
    isMedalOnly: false,
    packageId,
    label: cfg.label || packageId,
    kind:  cfg.kind  || "medal_tshirt",
    price,
    medalPart,
    requiresSize: !!cfg.requiresSize,
    tshirtSize: size,
    designId:   design.id,
    designName: design.name,
  };
};

/* ── Size rok lo ──────────────────────────────────────────
   Ek hi atomic update: shart ke saath `reserved` badhao. Mongo ek
   document par ek hi update chalata hai, isliye do log ek saath
   aakhri size maangein to ek hi jeetega. */
const holdSize = async ({ eventId, packageId, label, designId = "" }) => {
  const row = await KitSize.findOneAndUpdate(
    {
      event: eventId,
      packageId,
      designId: designQuery(designId),
      label,
      isActive: true,
      $expr: { $gte: [{ $subtract: ["$stock", { $ifNull: ["$reserved", 0] }] }, 1] },
    },
    { $inc: { reserved: 1 } },
    { new: true }
  );

  if (!row) return { ok: false, reason: "That size has just gone out of stock." };
  return { ok: true };
};

/* ── Rok chhod do ─────────────────────────────────────────
   0 se neeche kabhi nahi — $max se roka hua hai. */
const releaseSize = async ({ eventId, packageId, label, designId = "" }) => {
  await KitSize.findOneAndUpdate(
    { event: eventId, packageId, designId: designQuery(designId), label },
    [{ $set: { reserved: { $max: [0, { $subtract: [{ $ifNull: ["$reserved", 0] }, 1] }] } } }]
  );
};

/* ── Payment pakka: ab stock sach mein ghatao ─────────────
   `held → applied` ka flip atomic hai, isliye webhook aur verify
   dono ek saath aa jaayein to bhi ye ek hi baar chalta hai. */
const applyKit = async (orderId) => {
  const kit = await OrderKit.findOneAndUpdate(
    { orderId, status: "held" },
    { $set: { status: "applied" } },
    { new: false }
  );

  if (!kit) return null;              // pehle hi ho chuka, ya rok thi hi nahi

  if (kit.tshirtSize) {
    await KitSize.findOneAndUpdate(
      { event: kit.event, packageId: kit.packageId, designId: designQuery(kit.designId),
        label: kit.tshirtSize, stock: { $gte: 1 } },
      [{
        $set: {
          stock:     { $subtract: ["$stock", 1] },
          reserved:  { $max: [0, { $subtract: [{ $ifNull: ["$reserved", 0] }, 1] }] },
          soldCount: { $add: [{ $ifNull: ["$soldCount", 0] }, 1] },
        },
      }]
    );
  }

  return kit;
};

/* ── Size badalna, stock ke saath ──────────────────────────

   Admin registration ki T-shirt size badalta hai (M se S). Sirf
   Registration par label badal dena kaafi NAHI hai: M ka ek
   piece hamesha ke liye bika hua gina jaata rehta, aur S ka
   stock waisa ka waisa — yaani aap wahi shirt dobara bech dete
   jo aapke paas hai hi nahi.

   ⚠️ PEHLE nayi size se lo, PHIR purani wapas do.

   Ulta karte to ek pal ke liye dono taraf stock badh jaata, aur
   agar nayi size khatam nikli to hum purani already chhod chuke
   hote — do customer ek hi piece par aa jaate. Is tarteeb mein
   nayi size na mile to kuch hua hi nahi.

   Lautata hai: { ok, reason? }
──────────────────────────────────────────────────────────── */
const moveKitSize = async ({ eventId, packageId, designId = "", fromLabel, toLabel }) => {
  const from = String(fromLabel || "").trim();
  const to   = String(toLabel   || "").trim();

  if (from === to) return { ok: true, unchanged: true };

  const dq = designQuery(designId);

  /* 1. Nayi size se ek piece lo — sirf tab jab sach mein hai */
  if (to) {
    const taken = await KitSize.findOneAndUpdate(
      { event: eventId, packageId, designId: dq, label: to, stock: { $gte: 1 } },
      [{
        $set: {
          stock:     { $subtract: ["$stock", 1] },
          soldCount: { $add: [{ $ifNull: ["$soldCount", 0] }, 1] },
        },
      }],
      { new: true }
    );

    if (!taken) {
      return { ok: false, reason: `Size ${to} is out of stock, so the change was not made.` };
    }
  }

  /* 2. Purani size wapas — ab surakshit hai */
  if (from) {
    await KitSize.findOneAndUpdate(
      { event: eventId, packageId, designId: dq, label: from },
      [{
        $set: {
          stock:     { $add: ["$stock", 1] },
          soldCount: { $max: [0, { $subtract: [{ $ifNull: ["$soldCount", 0] }, 1] }] },
        },
      }]
    );
  }

  return { ok: true };
};

/* ── Bhooli hui rok saaf karo ─────────────────────────────
   Cron nahi hai, isliye safai wahin hoti hai jahan kaam ho raha
   hai — har naye order se pehle. Medal store bhi yahi karta hai. */
const sweepHolds = async () => {
  const cutoff = new Date(Date.now() - HOLD_MINUTES * 60 * 1000);
  const stale = await OrderKit.find({ status: "held", heldAt: { $lt: cutoff } }).limit(50);

  for (const kit of stale) {
    const taken = await OrderKit.findOneAndUpdate(
      { _id: kit._id, status: "held" },
      { $set: { status: "released" } }
    );
    if (!taken) continue;             // koi aur pehle le gaya
    if (kit.tshirtSize) {
      await releaseSize({
        eventId: kit.event, packageId: kit.packageId,
        designId: kit.designId || "", label: kit.tshirtSize,
      }).catch(() => {});
    }
  }

  return stale.length;
};

module.exports = {
  MEDAL_ONLY,
  HOLD_MINUTES,
  kitEnabled,
  designQuery,
  listPackages,
  publicPackages,
  findPackage,
  designsFor,
  sizesFor,
  resolveSelection,
  holdSize,
  releaseSize,
  applyKit,
  moveKitSize,
  sweepHolds,
};
