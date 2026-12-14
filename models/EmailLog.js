const mongoose = require("mongoose");

/* Kaunsi email ek baar bhej di gayi.
 *
 * ── Zaroorat kyun padi ──
 *
 * Registration confirmation DO jagah se bhejti thi: verify-payment
 * aur webhook. Dono aa jaayein (aur asli duniya mein aksar aate
 * hain) to bande ko ek hi baat ki do email jaati thi.
 *
 * Upar se Razorpay webhook ko retry karta hai jab tak 200 na mile.
 *
 * Memory mein ginti rakhna kaafi nahi: Render par server neend se
 * uthta-sota rehta hai, aur restart hote hi ginti saaf. Isliye DB
 * mein.
 *
 * Asli rok `key` ka unique index hai — do calls ek saath aayein to
 * Mongo ek ko E11000 de dega aur wahi hamara "pehle hi bhej di"
 * ka jawab hai. Padh kar phir likhne wala tareeka yahan kaam nahi
 * karta, kyunki dono padhne par khali dekhte aur dono bhej dete.
 */

const emailLogSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },

    to:      { type: String, default: "" },
    subject: { type: String, default: "" },
    sentAt:  { type: Date,   default: Date.now },
  },
  { timestamps: true }
);

/* 30 din baad apne aap saaf. Ye log sirf duplicate rokne ke liye
   hai, hamesha rakhne ke liye nahi — aur bina safai ke ye
   collection sabse tezi se badhne wala ban jaata. */
emailLogSchema.index({ sentAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

module.exports = mongoose.models.EmailLog || mongoose.model("EmailLog", emailLogSchema);
