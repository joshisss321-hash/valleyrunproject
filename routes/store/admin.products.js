const express = require("express");
const router = express.Router();
const multer = require("multer");
const fs = require("fs");
const ImageKit = require("imagekit");
const sharp = require("sharp");

const { protect } = require("../../middleware/auth");
const StoreProduct = require("../../models/store/StoreProduct");
const StoreStockLog = require("../../models/store/StoreStockLog");
const { slugify, uniqueSlug } = require("../../utils/store/orderNo");
const { totalStock } = require("../../utils/store/pricing");

const imagekit = new ImageKit({
  publicKey: process.env.IMAGEKIT_PUBLIC_KEY,
  privateKey: process.env.IMAGEKIT_PRIVATE_KEY,
  urlEndpoint: process.env.IMAGEKIT_URL_ENDPOINT,
});

const upload = multer({
  dest: "uploads/",
  limits: { fileSize: 10 * 1024 * 1024 },   // 10 MB se badi photo nahi
});

/* Saara router login ke peeche. Ek-ek route par protect lagane se
   kabhi na kabhi ek chhoot jata hai — isliye poore router par. */
router.use(protect);

const cleanup = (file) => {
  if (file?.path && fs.existsSync(file.path)) {
    try { fs.unlinkSync(file.path); } catch {}
  }
};

/* Client jo bheje wo seedha schema mein nahi daalte — sirf ye fields. */
const WRITABLE = [
  "name", "shortDesc", "longDesc", "categories",
  "price", "mrp", "sku", "stock", "unit", "weightGm", "variants", "lowStockAt",
  "images", "featuredImage",
  "ingredients", "sourceRegion", "storage", "shelfLife",
  "fssaiNumber", "gstHsnCode", "sellerName", "sellerAddress",
  "packerName", "packerAddress", "countryOrigin",
  "isPublished", "isFeatured", "isBestSeller", "isNewArrival", "sortOrder",
  "shippingNote", "returnNote", "isReturnable",
  "seoTitle", "seoDescription",

  /* ⚠️ `kind` is list mein JAAN-BOOJH KAR nahi hai.

     Wo batata hai ki product kis dukaan ka hai, aur medal-store
     ka poora filter usi par chalta hai. Admin form se use badalne
     dena matlab ek medal ko galti se store mein (ya ulta) bhej
     dena — 61 live orders usi field se jude hain. */
  "productType", "medal", "clothing",
];

const pickWritable = (body) => {
  const out = {};
  for (const k of WRITABLE) if (body[k] !== undefined) out[k] = body[k];
  return out;
};

const TYPES = ["medal", "clothing", "food", "other"];

/* Daam aur stock kabhi minus mein na jaayein — galti se bhi nahi */
const sanitise = (data) => {
  const nonNeg = (v) => Math.max(0, Number(v) || 0);

  /* Anjaan kism aayi to "other" — body par bharosa nahi. Schema
     bhi mana karta, par 500 dene se behtar hai saaf value lena. */
  if (data.productType !== undefined && !TYPES.includes(data.productType)) {
    data.productType = "other";
  }

  /* Nested blocks se sirf wahi field lete hain jo schema mein
     hain. `...body.medal` aage dene se koi bhi kuch bhi chipka
     sakta tha. */
  if (data.medal && typeof data.medal === "object") {
    const { material, dimensions, finish, ribbonDetails, packaging } = data.medal;
    data.medal = { material, dimensions, finish, ribbonDetails, packaging };
  }
  if (data.clothing && typeof data.clothing === "object") {
    const c = data.clothing;
    data.clothing = {
      fabric: c.fabric, gsm: nonNeg(c.gsm), fit: c.fit,
      careInstructions: c.careInstructions,
      sizeChartImage: c.sizeChartImage,
      sizeChart: Array.isArray(c.sizeChart)
        ? c.sizeChart.slice(0, 20).map((r) => ({
            size: String(r?.size || "").slice(0, 12),
            chest: String(r?.chest || "").slice(0, 12),
            length: String(r?.length || "").slice(0, 12),
            sleeve: String(r?.sleeve || "").slice(0, 12),
          }))
        : [],
    };
  }

  if (data.price !== undefined) data.price = nonNeg(data.price);
  if (data.stock !== undefined) data.stock = nonNeg(data.stock);
  if (data.weightGm !== undefined) data.weightGm = nonNeg(data.weightGm);
  if (data.mrp !== undefined) data.mrp = data.mrp ? nonNeg(data.mrp) : null;

  if (Array.isArray(data.variants)) {
    data.variants = data.variants.map((v) => {
      /* ⚠️ `reserved` aur `soldCount` client se KABHI nahi lete.

         Pehle yahan `...v` tha, jo client ka bheja hua sab kuch
         aage de deta tha. Do tarah se nuksaan hota:

         1. Admin form in dono ko bhejta hi nahi, to save karte hi
            subdocument dobara banta aur `reserved` 0 ho jaata —
            jabki kisi ka checkout chal raha hota. Us maal par rok
            gayab, aur wahi piece doosre ko bhi bik jaata.
         2. Koi jaan-bujh kar `reserved: 0` bhej kar oversell
            kara sakta tha.

         Asli ginti DB ki hai. Niche PUT mein wo _id se wapas
         chipkayi jaati hai. */
      const { reserved, soldCount, ...rest } = v;
      return {
        ...rest,
        price: nonNeg(v.price),
        stock: nonNeg(v.stock),
        weightGm: nonNeg(v.weightGm),
        mrp: v.mrp ? nonNeg(v.mrp) : null,
      };
    });
  }
  return data;
};

/* ───────────────────────────────────────────────────────────────
   Client ke bheje variants par DB ki asli ginti wapas chipkao.

   Jo variant pehle se hai (wahi _id), uska `reserved` aur
   `soldCount` DB wala hi rahega. Naye variant par dono 0.

   Saath hi: kisi variant ka stock uske apne `reserved` se neeche
   nahi ja sakta — warna jo maal kisi ke checkout mein ruka hai wo
   "hai hi nahi" ho jaata.
─────────────────────────────────────────────────────────────── */
const keepVariantCounts = (incoming, existing) => {
  const old = new Map(
    (existing?.variants || []).map((v) => [String(v._id), v])
  );

  const problems = [];

  /* ── Hataya gaya variant ──
     Agar koi purana variant nayi list mein hai hi nahi, matlab admin
     ne use delete kiya. Jispar abhi rok lagi hai use hatane se wo
     maal gayab ho jaata jabki kisi ka checkout chal raha hota.

     Jo bik chuka hai use bhi nahi hataate — purane order ki line
     usi variantId se judi hai, aur uske bina order mein "kaun sa
     size tha" ka jawab hamesha ke liye chala jaata. */
  const sentIds = new Set(
    (incoming || []).map((v) => (v._id ? String(v._id) : "")).filter(Boolean)
  );
  for (const [id, prev] of old) {
    if (sentIds.has(id)) continue;
    if ((prev.reserved || 0) > 0) {
      problems.push(
        `${prev.label || "A size"} cannot be removed — ${prev.reserved} ` +
        `${prev.reserved === 1 ? "piece is" : "pieces are"} held in a checkout right now.`
      );
    } else if ((prev.soldCount || 0) > 0) {
      problems.push(
        `${prev.label || "A size"} cannot be removed — it has been sold ` +
        `${prev.soldCount} ${prev.soldCount === 1 ? "time" : "times"}. ` +
        `Switch it off instead, so old orders still make sense.`
      );
    }
  }

  const out = (incoming || []).map((v) => {
    const prev = v._id ? old.get(String(v._id)) : null;
    const reserved  = prev ? (prev.reserved  || 0) : 0;
    const soldCount = prev ? (prev.soldCount || 0) : 0;

    if (reserved > 0 && Number(v.stock) < reserved) {
      problems.push(
        `${v.label || "A size"}: ${reserved} ${reserved === 1 ? "piece is" : "pieces are"} ` +
        `held in a checkout right now, so its stock cannot go below ${reserved}.`
      );
    }

    return { ...v, reserved, soldCount };
  });

  return { variants: out, problems };
};

/* Medal ke products is admin se chhue hi nahi jaane chahiye — unka
   apna admin hai (`admin.medals.js`) apne niyam ke saath.

   `$ne: "medal"` likha hai, `kind: "store"` NAHI — purane products
   mein `kind` field hai hi nahi aur wo yahin se sambhale jaate
   hain. */
const NOT_MEDAL = { kind: { $ne: "medal" } };

/* ── GET /  — list, filter, paginate ── */
router.get("/", async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));

    /* Medal Store ke products yahan nahi — unka apna admin hai.
       `$ne` isliye ki purane products mein `kind` hai hi nahi. */
    const filter = { kind: { $ne: "medal" } };
    if (req.query.category) filter.categories = req.query.category;
    if (req.query.published === "1") filter.isPublished = true;
    if (req.query.published === "0") filter.isPublished = false;
    if (req.query.search) {
      const safe = String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.name = new RegExp(safe, "i");
    }

    const [rows, total] = await Promise.all([
      StoreProduct.find(filter)
        .populate("categories", "name slug")
        .sort({ updatedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      StoreProduct.countDocuments(filter),
    ]);

    res.json({
      success: true,
      products: rows.map((p) => ({ ...p, totalStock: totalStock(p) })),
      total, page, totalPages: Math.ceil(total / limit),
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── GET /:id ── */
router.get("/:id", async (req, res) => {
  try {
    const p = await StoreProduct.findOne({ _id: req.params.id, ...NOT_MEDAL })
      .populate("categories", "name slug");
    if (!p) return res.status(404).json({ success: false, message: "Product not found" });
    res.json({ success: true, product: p });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── POST /  — naya product ── */
router.post("/", async (req, res) => {
  try {
    const data = sanitise(pickWritable(req.body));

    if (!data.name || !String(data.name).trim()) {
      return res.status(400).json({ success: false, message: "Product name is required" });
    }

    data.slug = await uniqueSlug(StoreProduct, req.body.slug || data.name);

    /* Naya product hamesha general store ka. `kind` WRITABLE mein hai
       hi nahi, par yahan saaf likh dena behtar — koi galti se medal
       na bana de. */
    data.kind = "store";

    /* Naye variants par ginti hamesha 0 se — client ki bheji hui
       nahi (sanitise ne hata di hai, ye sirf pakka karne ko). */
    if (Array.isArray(data.variants)) {
      data.variants = data.variants.map((v) => ({ ...v, reserved: 0, soldCount: 0 }));
    }

    const product = await StoreProduct.create(data);

    if (totalStock(product) > 0) {
      await StoreStockLog.create({
        product: product._id, delta: totalStock(product),
        before: 0, after: totalStock(product),
        reason: "restock", by: req.admin?.email || "admin",
        note: "Pehla stock",
      });
    }

    res.status(201).json({ success: true, product });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── PUT /:id ── */
router.put("/:id", async (req, res) => {
  try {
    const existing = await StoreProduct.findOne({ _id: req.params.id, ...NOT_MEDAL });
    if (!existing) return res.status(404).json({ success: false, message: "Product not found" });

    const before = totalStock(existing);
    const data = sanitise(pickWritable(req.body));

    /* ── Rok lage hue maal ka bachav ──
       Product ke apne stock par: wo `reserved` se neeche nahi ja
       sakta, warna kisi ke checkout ka maal gayab ho jaata. */
    if (data.stock !== undefined && data.stock < (existing.reserved || 0)) {
      return res.status(409).json({
        success: false,
        code: "HELD_STOCK",
        message:
          `${existing.reserved} ${existing.reserved === 1 ? "piece is" : "pieces are"} held in a ` +
          `checkout right now, so stock cannot go below ${existing.reserved}. ` +
          `Try again in a few minutes.`,
      });
    }

    /* Variant par wahi rok, aur DB ki asli ginti wapas chipkana */
    if (data.variants !== undefined) {
      const kept = keepVariantCounts(data.variants, existing);
      if (kept.problems.length) {
        return res.status(409).json({
          success: false,
          code: "HELD_STOCK",
          problems: kept.problems,
          message: kept.problems.join(" "),
        });
      }
      data.variants = kept.variants;
    }

    // Slug tabhi badlo jab admin ne khud bheja ho — purane link na tootein
    if (req.body.slug && req.body.slug !== existing.slug) {
      data.slug = await uniqueSlug(StoreProduct, req.body.slug, existing._id);
    }

    Object.assign(existing, data);
    await existing.save();

    const after = totalStock(existing);
    if (after !== before) {
      await StoreStockLog.create({
        product: existing._id, delta: after - before, before, after,
        reason: "admin_edit", by: req.admin?.email || "admin",
      });
    }

    res.json({ success: true, product: existing });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── PATCH /:id/publish  — ek click mein live / band ── */
router.patch("/:id/publish", async (req, res) => {
  try {
    const p = await StoreProduct.findOne({ _id: req.params.id, ...NOT_MEDAL });
    if (!p) return res.status(404).json({ success: false, message: "Product not found" });

    p.isPublished = req.body.isPublished !== undefined
      ? Boolean(req.body.isPublished)
      : !p.isPublished;
    await p.save();

    res.json({ success: true, isPublished: p.isPublished });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── DELETE /:id ──
   Jo product kabhi bika hai use mita nahi sakte, warna purane order ki
   line toot jaati hai. Aise product ko sirf band kar dete hain. */
router.delete("/:id", async (req, res) => {
  try {
    const p = await StoreProduct.findOne({ _id: req.params.id, ...NOT_MEDAL });
    if (!p) return res.status(404).json({ success: false, message: "Product not found" });

    /* Jiska maal abhi kisi ke checkout mein ruka hai use mat hatao —
       20 minute mein ya to bik jayega ya rok khud chhoot jayegi. */
    if ((p.reserved || 0) > 0) {
      return res.status(409).json({
        success: false,
        code: "HELD_STOCK",
        message: "Someone is checking out with this product right now. Try again in a few minutes.",
      });
    }

    if ((p.soldCount || 0) > 0) {
      p.isPublished = false;
      await p.save();
      return res.json({
        success: true,
        archived: true,
        message: "This product has orders, so it was unpublished instead of deleted.",
      });
    }

    await p.deleteOne();
    res.json({ success: true, deleted: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── POST /upload-image ──
   Wahi ImageKit account jo poori site use karti hai. Pehle compress,
   phir upload — phone se aayi 8 MB ki photo seedha nahi jaati. */
router.post("/upload-image", upload.single("image"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: "No image received" });

    const buffer = await sharp(req.file.path)
      .resize(1600, 1600, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();

    const uploaded = await imagekit.upload({
      file: buffer,
      fileName: `product_${Date.now()}.jpg`,
      folder: "/valleystore/products",
    });

    cleanup(req.file);
    res.json({ success: true, url: uploaded.url, fileId: uploaded.fileId });
  } catch (err) {
    cleanup(req.file);
    console.error("store image upload:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
