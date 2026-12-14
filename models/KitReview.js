const mongoose = require("mongoose");

/* Premium Race Kit ke review.
 *
 * ── Homepage wale `Review` se alag kyun ──
 *
 * `Review` model homepage ke testimonials hain: naam, photo, do line.
 * Unme na event hai, na koi purchase, na koi tasdeek. Unhe utha kar
 * T-shirt ke product page par "verified review" bana dena jhooth
 * hota — banda sochta ki kisi ne ye T-shirt pehen kar likha hai,
 * jabki usne shayad medal ke baare mein likha tha.
 *
 * Isliye ye alag collection, aur isme review hamesha ek ASLI
 * registration se bandha hua hai.
 *
 * ── "Verified" ka matlab yahan ──
 *
 * Review tabhi ban sakta hai jab usi bande ki, usi event par, usi
 * package ki PAID registration maujood ho. Isliye badge jhootha
 * nahi ho sakta: wo registration se nikalta hai, kisi checkbox se
 * nahi.
 */

const kitReviewSchema = new mongoose.Schema(
  {
    event:     { type: mongoose.Schema.Types.ObjectId, ref: "Event", required: true },
    eventSlug: { type: String, default: "" },
    packageId: { type: String, required: true },

    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },

    /* Ek registration = ek review. Unique index hi asli rok hai:
       do tab ek saath submit karein to Mongo ek ko mana kar dega. */
    registration: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Registration",
      required: true,
      unique: true,
    },

    /* Jo naam dikhega. Banda chahe to apna poora naam chhupa sakta
       hai — par naam uski registration se aata hai, likha hua nahi,
       isliye koi aur ka naam nahi daal sakta. */
    displayName: { type: String, required: true, trim: true },

    /* Kaunsi size li thi — review ke saath ye dikhana sabse kaam ki
       baat hai ("M liya, thoda bada tha" se agle bande ko faayda). */
    tshirtSize: { type: String, default: "" },

    rating: { type: Number, required: true, min: 1, max: 5 },
    text:   { type: String, required: true, trim: true, maxlength: 2000 },

    /* Apni photo — marzi ki baat hai */
    photo: { type: String, default: "" },

    /* Admin ke dekhe bina kuch public nahi hota */
    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
      index: true,
    },

    /* Admin ne mana kiya to kyun — bande ko batane ke liye */
    moderationNote: { type: String, default: "" },
  },
  { timestamps: true }
);

/* Product page ki query: is event + package ke approved reviews,
   naye pehle */
kitReviewSchema.index({ event: 1, packageId: 1, status: 1, createdAt: -1 });

module.exports = mongoose.models.KitReview || mongoose.model("KitReview", kitReviewSchema);
