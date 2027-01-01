/**
 * Store ke daam aur stock ka hisaab — EK jagah.
 *
 * Product par bhi price/stock hai aur har variant par bhi. Agar har route
 * apna hisaab lagayega to listing kuch aur daam dikhayegi, cart kuch aur,
 * aur checkout teesra — Valley Run mein yahi galti category list ke saath
 * ho chuki hai. Isliye sab yahin se poochhenge.
 */

/** Variants wala product hai? */
const hasVariants = (p) => Array.isArray(p?.variants) && p.variants.some((v) => v.isActive !== false);

/** Sirf wo variants jo abhi bik rahe hain */
const activeVariants = (p) =>
  hasVariants(p) ? p.variants.filter((v) => v.isActive !== false) : [];

/**
 * Ek line ka asli daam aur stock.
 * variantId diya ho to usi ka, warna product ka apna.
 * Lautata hai: { ok, price, mrp, stock, label, sku, weightGm, reason? }
 */
const resolveLine = (product, variantId = null) => {
  if (!product) return { ok: false, reason: "Product not found" };
  if (!product.isPublished) return { ok: false, reason: "This product is not available" };

  if (hasVariants(product)) {
    if (!variantId) return { ok: false, reason: "Please choose a pack size" };

    const v = product.variants.find((x) => String(x._id) === String(variantId));
    if (!v) return { ok: false, reason: "That pack size is no longer available" };
    if (v.isActive === false) return { ok: false, reason: "That pack size is no longer available" };

    return {
      ok: true,
      price: Number(v.price) || 0,
      mrp: Number(v.mrp) || null,
      stock: Number(v.stock) || 0,
      label: v.label || "",
      /* Kapdon ke liye. Baaki variants mein khali — order par bhi
         khali hi jaate hain, jo sach hai. */
      colour: v.colour || "",
      size: v.size || "",
      sku: v.sku || "",
      weightGm: Number(v.weightGm) || 0,
    };
  }

  return {
    ok: true,
    colour: "",
    size: "",
    price: Number(product.price) || 0,
    mrp: Number(product.mrp) || null,
    stock: Number(product.stock) || 0,
    label: product.unit || "",
    sku: product.sku || "",
    weightGm: Number(product.weightGm) || 0,
  };
};

/** Listing card ke liye: sabse sasta daam, aur "₹x – ₹y" dikhana hai ya nahi */
const priceRange = (product) => {
  const list = hasVariants(product)
    ? activeVariants(product).map((v) => ({ price: Number(v.price) || 0, mrp: Number(v.mrp) || null }))
    : [{ price: Number(product?.price) || 0, mrp: Number(product?.mrp) || null }];

  const prices = list.map((x) => x.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);

  // MRP sirf tab dikhao jab wo asli daam se zyada ho — warna "discount"
  // dikhana jhooth hai
  const cheapest = list.find((x) => x.price === min) || list[0];
  const mrp = cheapest?.mrp && cheapest.mrp > min ? cheapest.mrp : null;

  return {
    priceFrom: min,
    priceTo: max,
    hasRange: max > min,
    mrp,
    discountPercent: mrp ? Math.round(((mrp - min) / mrp) * 100) : 0,
  };
};

/* ───────────────────────────────────────────────────────────────
   KITNA MAAL SACH MEIN BIK SAKTA HAI

   ⚠️ `stock` akela jhooth bolta hai. Checkout par maal pehle
   `reserved` mein jaata hai aur `stock` tabhi ghatta hai jab paisa
   aa jaye. To stock 1 aur reserved 1 ka matlab hai: kuch nahi
   bacha — par `stock > 0` dekhein to "in stock" dikhega, shopper
   cart mein daalega, aur checkout par 409 khayega.

   Isliye har jagah wahi ginti jo stock engine use karta hai:
       bik sakta hai = stock − reserved
─────────────────────────────────────────────────────────────── */
const leftOf = (x) =>
  Math.max(0, (Number(x?.stock) || 0) - (Number(x?.reserved) || 0));

/** Kahin bhi maal bacha hai? */
const totalStock = (product) =>
  hasVariants(product)
    ? activeVariants(product).reduce((n, v) => n + leftOf(v), 0)
    : leftOf(product);

const inStock = (product) => totalStock(product) > 0;

/**
 * Shipping ka hisaab — StoreSettings ke mutabik.
 * subtotal discount ke BAAD ka hona chahiye.
 */
const shippingFor = ({ settings, subtotal = 0, weightGm = 0 }) => {
  if (!settings) return 0;

  const freeOver = Number(settings.freeShippingOver) || 0;
  if (freeOver > 0 && subtotal >= freeOver) return 0;

  if (settings.shippingMode === "free") return 0;

  if (settings.shippingMode === "weight") {
    const kg = Math.max(1, Math.ceil((Number(weightGm) || 0) / 1000));
    return kg * (Number(settings.shippingPerKg) || 0);
  }

  return Number(settings.shippingFlat) || 0;
};

/** Public API ke liye product ka saaf roop — admin wale field bahar nahi jaate */
const publicProduct = (p) => {
  if (!p) return null;
  const range = priceRange(p);

  return {
    _id: p._id,
    name: p.name,
    slug: p.slug,
    shortDesc: p.shortDesc,
    longDesc: p.longDesc,
    images: p.images || [],
    featuredImage: p.featuredImage || p.images?.[0]?.url || "",
    categories: p.categories || [],
    unit: p.unit || "",

    ...range,
    inStock: inStock(p),
    // bina variant wale product ke liye — variant wale par har variant ka apna
    left: hasVariants(p) ? totalStock(p) : leftOf(p),

    variants: activeVariants(p).map((v) => {
      const left = leftOf(v);
      return {
        _id: v._id,
        label: v.label,
        /* Kapdon ka picker inhi do par chalta hai. Khali hone par
           wo khud seedhi list par gir jaata hai. */
        colour: v.colour || "",
        size: v.size || "",
        price: v.price,
        mrp: v.mrp && v.mrp > v.price ? v.mrp : null,
        inStock: left > 0,

        /* `left` jaan-bujh kar bheja ja raha hai — par ye listing par
           "ONLY 2 LEFT" ka laal sticker banane ke liye NAHI hai. Wahan
           wo sirf dabav banata hai. Size chunte waqt dikhana alag baat
           hai: wahan ye kaam ki jaankari hai, aur shopper ko checkout
           par 409 khaane se bachati hai. */
        left,
      };
    }),

    /* Product page inhi se tay karta hai ki kaunsi spec table
       dikhani hai. Khali block bhejne mein koi harj nahi — page
       khali rows chhod deta hai, aadhi bhari table se behtar. */
    productType: p.productType || "other",
    medal: p.productType === "medal" ? {
      material:      p.medal?.material      || "",
      dimensions:    p.medal?.dimensions    || "",
      finish:        p.medal?.finish        || "",
      ribbonDetails: p.medal?.ribbonDetails || "",
      packaging:     p.medal?.packaging     || "",
    } : null,
    clothing: p.productType === "clothing" ? {
      fabric:           p.clothing?.fabric           || "",
      gsm:              p.clothing?.gsm              || 0,
      fit:              p.clothing?.fit              || "",
      careInstructions: p.clothing?.careInstructions || "",
      sizeChartImage:   p.clothing?.sizeChartImage   || "",
      sizeChart:        p.clothing?.sizeChart        || [],
    } : null,

    ingredients: p.ingredients || "",
    sourceRegion: p.sourceRegion || "",
    storage: p.storage || "",
    shelfLife: p.shelfLife || "",

    /* Kanooni jaankari — khali hai to bheji hi nahi jaati, taaki frontend
       khali heading na dikhaye */
    legal: [
      p.fssaiNumber   && { label: "FSSAI Lic. No.", value: p.fssaiNumber },
      p.sellerName    && { label: "Marketed by",    value: p.sellerName },
      p.packerName    && { label: "Packed by",      value: p.packerName },
      p.countryOrigin && { label: "Country of Origin", value: p.countryOrigin },
    ].filter(Boolean),

    /* Is product par shipping free hai ya nahi — frontend ko saaf
       batana padta hai, warna wo store ki aam setting dikha deta
       hai ("₹1500 se upar free"), jo medal ke liye galat hai.

       `kind: "medal"` wahi nishaan hai jo shipping engine bhi
       dekhta hai, to dono hamesha ek baat kahenge. */
    freeShipping: p.kind === "medal",

    shippingNote: p.shippingNote || "",
    returnNote: p.returnNote || "",
    isReturnable: Boolean(p.isReturnable),

    isFeatured: Boolean(p.isFeatured),
    isBestSeller: Boolean(p.isBestSeller),
    isNewArrival: Boolean(p.isNewArrival),

    /* Rating tabhi jab asli review ho — zero par frontend kuch nahi dikhayega */
    ratingAvg: p.ratingCount > 0 ? p.ratingAvg : 0,
    ratingCount: p.ratingCount || 0,

    seoTitle: p.seoTitle || "",
    seoDescription: p.seoDescription || "",
  };
};

module.exports = {
  leftOf,
  hasVariants,
  activeVariants,
  resolveLine,
  priceRange,
  totalStock,
  inStock,
  shippingFor,
  publicProduct,
};
