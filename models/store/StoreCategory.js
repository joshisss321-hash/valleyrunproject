const mongoose = require("mongoose");

/* Valley Store ki category — "Pahadi Ghee", "Atta & Grains" waghairah.
   Collection alag hai (storecategories), Valley Run ke kisi bhi collection
   ko chhuti nahi. */
const storeCategorySchema = new mongoose.Schema(
  {
    name:        { type: String, required: true, trim: true },
    slug:        { type: String, required: true, unique: true, lowercase: true, trim: true },
    description: { type: String, default: "" },

    image:    { type: String, default: "" },
    imageAlt: { type: String, default: "" },

    // Homepage par kis kram mein dikhe — chhota number pehle
    sortOrder:   { type: Number,  default: 0 },
    isPublished: { type: Boolean, default: false }, // soch-samajh kar live karna
    isFeatured:  { type: Boolean, default: false },

    /* ── Is category ki apni shipping ──

       "inherit" = store ki aam setting chalegi (default).
       "free"    = is category par shipping kabhi nahi lagti.

       Zaroorat kyun padi: medals aaj tak free bheje ja rahe hain.
       Unhe Valley Store mein milate waqt agar ek hi blanket charge
       laga dete, to purane medal khareedne walon par achanak
       shipping lagne lagti — jo unka maujooda fayda chheen leta.

       Mile-jule cart ka niyam `utils/store/shipping.js` mein hai,
       ek hi jagah, taaki quote aur checkout kabhi alag jawab na
       dein. */
    shippingMode:     { type: String, enum: ["inherit", "free", "flat", "weight"], default: "inherit" },
    shippingFlat:     { type: Number, default: 0 },
    shippingPerKg:    { type: Number, default: 0 },
    freeShippingOver: { type: Number, default: 0 },   // 0 = aisi koi chhoot nahi

    seoTitle:       { type: String, default: "" },
    seoDescription: { type: String, default: "" },
  },
  { timestamps: true }
);

storeCategorySchema.index({ isPublished: 1, sortOrder: 1 });

module.exports = mongoose.model("StoreCategory", storeCategorySchema);
