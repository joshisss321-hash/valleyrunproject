const mongoose = require("mongoose");

/* ═══════════════════════════════════════════════════════════════
   WEBSITE KE TESTIMONIALS

   Pehle ye sirf admin bharta tha, aur jo bana wo turant live.
   Ab participants khud bhi bhej sakte hain (`/reviews/submit`),
   par unka review admin ke haan kahe bina kabhi nahi dikhta.

   ⚠️ Naya model NAHI banaya. Wahi purana, kuch field zyada —
   warna do review system ho jaate aur homepage ko dono se data
   jodna padta.
   ═══════════════════════════════════════════════════════════════ */

const reviewSchema = new mongoose.Schema({
  name:   { type: String, required: true, trim: true },
  review: { type: String, required: true, trim: true },

  /* ⚠️ Pehle `required: true` tha.

     Public form par photo OPTIONAL hai — har koi medal ki tasveer
     lekar nahi baithta, aur sirf isliye review rok dena bekaar
     hai. Admin wala raasta pehle jaisa hi hai: us route ki apni
     jaanch abhi bhi photo maangti hai, isliye admin ke liye kuch
     nahi badla. */
  imageUrl: { type: String, default: "" },

  rating: { type: Number, default: 5, min: 1, max: 5 },

  /* Website par dikhega ya nahi — admin ka purana toggle.
     `status` se alag hai: approved review ko bhi admin chhupa
     sakta hai bina reject kiye. */
  active: { type: Boolean, default: true },

  /* ── Moderation ──

     ⚠️ Default "approved" JAAN-BOOJH KAR hai.

     Purane 'n' reviews mein ye field hai hi nahi, aur admin ka
     POST bhi ise nahi bhejta. Default "pending" rakhte to:
       - admin ka banaya review turant live na hota (aaj hota hai)
       - aur purane reviews ka status `undefined` rehta
     Public submit route ise khud "pending" par set karta hai —
     wahi ek jagah hai jahan bharosa nahi kiya ja sakta. */
  status: {
    type: String,
    enum: ["pending", "approved", "rejected"],
    default: "approved",
    index: true,
  },

  /* Kahan se aaya — admin panel se ya public form se */
  source: {
    type: String,
    enum: ["admin", "public"],
    default: "admin",
  },

  /* Kis event ka review. Public form par participant chunta hai. */
  eventSlug:  { type: String, default: "", trim: true },
  eventTitle: { type: String, default: "", trim: true },

  /* ⚠️ "I allow ValleyRun to display my review publicly…"

     Bina tick kiye bheja gaya review website par NAHI jaata,
     chahe admin approve kar de. Form par checkbox optional hai,
     par uska matlab "haan" nahi hota — aur bina ijazat kisi ka
     naam aur photo lagana galat hai.

     Admin wale reviews par ye hamesha true: wo khud daal raha
     hai, ijazat uske paas pehle se hoti hai. */
  consent: { type: Boolean, default: true },

  /* Admin ne reject kyun kiya — sirf admin ko dikhta hai */
  moderationNote: { type: String, default: "" },

  /* Spam aur duplicate rokne ke liye. Kabhi public API se
     bahar nahi jaata. */
  submitIp: { type: String, default: "", select: false },
}, { timestamps: true });

/* Admin panel pending reviews pehle dikhata hai */
reviewSchema.index({ status: 1, createdAt: -1 });

/* ── Public par kaun dikhe ──

   ⚠️ Yahan ek purana jaal hai: `{ status: "approved" }` likhte to
   har PURANA review gayab ho jaata, kyunki unme ye field hai hi
   nahi. MongoDB mein missing field kisi value se match nahi karta.

   Isliye `$ne: "pending"` + `$ne: "rejected"` — missing field
   dono se guzar jaata hai aur purane reviews waise hi dikhte
   rehte hain. Koi migration nahi chahiye.

   `consent: { $ne: false }` bhi isi wajah se — purane reviews
   mein consent nahi hai, par wo admin ke daale hue hain. */
reviewSchema.statics.publicFilter = () => ({
  active: true,
  status: { $nin: ["pending", "rejected"] },
  consent: { $ne: false },
});

module.exports = mongoose.models.Review || mongoose.model("Review", reviewSchema);
