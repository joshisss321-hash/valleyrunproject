const mongoose = require("mongoose");

/* Variant = ek hi product ke alag pack size: 250g / 500g / 1kg.
   Jaan-bujh kar product ke ANDAR rakha hai, alag collection mein nahi —
   stock ghatana ek hi document par atomic update ho jata hai, isliye do
   log ek saath khareedein to bhi stock minus mein nahi jaata. */
const variantSchema = new mongoose.Schema(
  {
    /* ⚠️ `label` abhi bhi ASLI pehchaan hai.

       Purane variants ek hi axis ke hain ("500 g"). Kapdon ko do
       chahiye — rang aur size. Naya parallel system banane ke
       bajay usi array mein do field jode gaye hain, aur `label`
       un dono se ban jaata hai ("Black / L").

       Isse cart, stock engine, pricing aur orders — kisi ko pata
       bhi nahi chalta ki kuch badla hai. Do jagah stock ka hisaab
       rakhna hi sabse aasaani se toot'ta hai. */
    label: { type: String, required: true, trim: true },  // "500 g" ya "Black / L"
    sku:   { type: String, default: "", trim: true },

    /* Kapdon ke liye. Baaki products mein khali rehte hain. */
    colour: { type: String, default: "", trim: true },
    size:   { type: String, default: "", trim: true },

    price: { type: Number, required: true, min: 0 },
    mrp:   { type: Number, default: null },               // kaata hua daam

    stock:    { type: Number, default: 0, min: 0 },
    weightGm: { type: Number, default: 0 },               // shipping ka hisaab

    /* Checkout par roka hua maal — product ke top-level `reserved`
       jaisa hi, par is variant ka apna.

       Dikhne wala maal = stock − reserved.

       `stock` tabhi ghatta hai jab paisa sach mein aa jaye; tab tak
       sirf yahan rok lagti hai. Isse ek saath do log aakhri M size
       nahi le sakte, aur payment fail hone par maal wapas khul
       jaata hai. */
    reserved:  { type: Number, default: 0, min: 0 },

    /* Is variant ka apna bika hua — admin ko "kaunsa size chalta
       hai" dekhne ke liye. Product ka apna soldCount alag se chalta
       rehta hai. */
    soldCount: { type: Number, default: 0, min: 0 },

    isActive: { type: Boolean, default: true },           // bik raha hai ya nahi
  },
  { _id: true }
);

const storeProductSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },

    shortDesc: { type: String, default: "" },
    longDesc:  { type: String, default: "" },

    categories: [{ type: mongoose.Schema.Types.ObjectId, ref: "StoreCategory" }],

    /* Images — pehli wali featured maani jaati hai, par featuredImage
       alag se bhi set ho sakti hai. ImageKit ke URL yahan aate hain,
       file kabhi database mein nahi. */
    /* `view` se product page jaanta hai kaunsi tasveer kahan
       lagani hai — front/back gallery, ya lifestyle shot. Purane
       products mein ye khali hai, jo "gallery" maana jaata hai. */
    images: [{
      url: String,
      alt:  { type: String, default: "" },
      view: { type: String, enum: ["front", "back", "lifestyle", "gallery", ""], default: "" },
    }],
    featuredImage: { type: String, default: "" },

    /* ── Daam aur stock ──
       Variants hain to unka price/stock chalta hai; nahi hain to ye wale.
       Dono jagah ka hisaab utils/storePricing.js ek jagah karta hai. */
    price:    { type: Number, default: 0, min: 0 },
    mrp:      { type: Number, default: null },
    sku:      { type: String, default: "", trim: true },
    stock:    { type: Number, default: 0, min: 0 },
    unit:     { type: String, default: "" },              // "500 g", "1 L"
    weightGm: { type: Number, default: 0 },

    /* ── Checkout ne rok rakha hai, bika nahi ──
       Jab tak payment verify nahi hota, `stock` ko haath nahi lagate —
       sirf `reserved` badhta hai. Dikhne wala maal = stock - reserved.

       Isse teen cheezein ek saath hoti hain: payment fail ho to stock
       ko kuch hua hi nahi tha; do log aakhri medal ek saath nahi le
       sakte; aur jo sach mein bika wahi `stock` se ghatta hai.

       Khud se expire nahi hota — utils/store/medalStock.js ka
       sweepExpired() purane pade reservations chhodta hai. */
    reserved: { type: Number, default: 0, min: 0 },

    variants: { type: [variantSchema], default: [] },

    // Stock itna ya kam bacha to admin ko dashboard par dikhega
    lowStockAt: { type: Number, default: 5 },

    /* ── Ye kis kism ka product hai ──

       ⚠️ `kind` se ALAG hai, uski jagah nahi.

       `kind: store|medal` batata hai ki product kis DUKAAN ka hai —
       61 live orders aur poora medal-store uske filter par chalte
       hain, isliye use chhua nahi gaya.

       `productType` batata hai ki product KYA hai — isse admin ka
       form aur product page tay hote hain. Default "other" hai
       taaki purane 12 products bina migration ke bhi theek chalein;
       migration unhe unki sahi kism de deti hai. */
    productType: {
      type: String,
      enum: ["medal", "clothing", "food", "other"],
      default: "other",
      index: true,
    },

    /* ── Medal ki apni jaankari ──
       Khali chhodne par product page par ye hissa dikhta hi nahi —
       aadhi bhari hui spec table se behtar hai koi table na ho. */
    medal: {
      material:      { type: String, default: "" },   // "Zinc alloy"
      dimensions:    { type: String, default: "" },   // "75 mm"
      finish:        { type: String, default: "" },   // "Antique gold"
      ribbonDetails: { type: String, default: "" },
      packaging:     { type: String, default: "" },
    },

    /* ── Kapdon ki apni jaankari ── */
    clothing: {
      fabric:           { type: String, default: "" },  // "100% combed cotton"
      gsm:              { type: Number, default: 0 },
      fit:              { type: String, default: "" },  // "Regular" / "Oversized"
      careInstructions: { type: String, default: "" },
      sizeChartImage:   { type: String, default: "" },
      /* Size chart ki rows — image na ho to bhi table dikh jaaye.
         Har row: { size: "M", chest: "40", length: "28" } */
      sizeChart: {
        type: [{
          _id:    false,
          size:   { type: String, default: "" },
          chest:  { type: String, default: "" },
          length: { type: String, default: "" },
          sleeve: { type: String, default: "" },
        }],
        default: [],
      },
    },

    /* ── Khane ke saamaan ki jaankari ── */
    ingredients:  { type: String, default: "" },
    sourceRegion: { type: String, default: "" },          // "Chamoli, Uttarakhand"
    storage:      { type: String, default: "" },
    shelfLife:    { type: String, default: "" },

    /* ── Kanooni jaankari ──
       Abhi khali hai. FSSAI/GST aane par sirf ye bharne hain — schema
       ya code dobara nahi badalna padega. Jab tak khali hai, product
       page par ye hissa dikhega hi nahi (jhoota dava nahi karenge). */
    fssaiNumber:  { type: String, default: "" },
    gstHsnCode:   { type: String, default: "" },
    sellerName:   { type: String, default: "" },
    sellerAddress:{ type: String, default: "" },
    packerName:   { type: String, default: "" },
    packerAddress:{ type: String, default: "" },
    countryOrigin:{ type: String, default: "India" },

    /* ── Dikhna / na dikhna ── */
    /* ── Ye product kis dukaan ka hai ──
       "store" = Valley Store (Pahadi saamaan), "medal" = Medal Store
       (pichhle events ke bache hue medal).

       Purane documents mein ye field hai hi nahi, isliye Pahadi ki
       taraf filter hamesha `{ kind: { $ne: "medal" } }` lagta hai,
       `{ kind: "store" }` nahi — warna saare purane products gayab
       ho jaate. */
    kind: { type: String, enum: ["store", "medal"], default: "store", index: true },

    /* ── Akela jaane wala saamaan ──
       Kuch medal doosri jagah rakhe hain. Unhe baaki medals ke saath
       ek hi parcel mein nahi bheja ja sakta, aur ek order ka ek hi
       address aur ek hi shipping hota hai.

       Isliye aisa medal apne akele order mein hi khareeda ja sakta
       hai. Slug hardcode karne ke bajaye flag isliye — agli baar
       kisi aur medal ke saath yahi baat hui to admin se tick kar
       dena, code chhedna nahi padega. */
    shipsAlone: { type: Boolean, default: false },

    isPublished:  { type: Boolean, default: false },      // default BAND
    isFeatured:   { type: Boolean, default: false },
    isBestSeller: { type: Boolean, default: false },
    isNewArrival: { type: Boolean, default: false },
    sortOrder:    { type: Number,  default: 0 },

    /* ── Shipping / return, per product ── */
    shippingNote: { type: String, default: "" },
    returnNote:   { type: String, default: "" },
    isReturnable: { type: Boolean, default: false },      // khane ka saamaan — default nahi

    seoTitle:       { type: String, default: "" },
    seoDescription: { type: String, default: "" },

    /* Bikri ka hisaab — best sellers isi se nikalte hain, har baar
       orders gin-gin kar nahi */
    soldCount: { type: Number, default: 0 },

    ratingAvg:   { type: Number, default: 0 },
    ratingCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

/* Listing page ke liye: sirf published, category ke hisaab se, kram se */
storeProductSchema.index({ isPublished: 1, sortOrder: 1, createdAt: -1 });
storeProductSchema.index({ kind: 1, isPublished: 1, sortOrder: 1 });
storeProductSchema.index({ categories: 1, isPublished: 1 });
storeProductSchema.index({ productType: 1, isPublished: 1, sortOrder: 1 });
storeProductSchema.index({ isPublished: 1, isFeatured: 1 });
storeProductSchema.index({ isPublished: 1, isBestSeller: 1 });
// Search — naam, chhota description aur ilaaka
storeProductSchema.index({ name: "text", shortDesc: "text", sourceRegion: "text" });

module.exports = mongoose.model("StoreProduct", storeProductSchema);
