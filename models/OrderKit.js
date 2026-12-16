const mongoose = require("mongoose");

/* Razorpay order ke saath kaunsa package aur kaunsi size chuni gayi thi.
 *
 * ── Ye alag collection kyun hai ──
 *
 * Payment ke baad registration DO raaston se ban sakti hai:
 *   1. verify-payment  — banda page par ruka raha
 *   2. webhook         — banda paise dekar page band kar gaya
 *
 * Doosra raasta koi kam nahi hota. Agar size sirf pehle raaste se
 * aaye, to jisne paise dekar page band kiya uska T-shirt ka size
 * kahin darj hi nahi hoga — paisa liya aur bhejna kya hai, pata nahi.
 *
 * Razorpay ke notes mein ye daal sakte the, par wahan 15 ki hadd hai
 * aur 13 pehle se bhare hain.
 *
 * Isliye wahi tareeka jo attribution ne apnaya tha: order banate waqt
 * yahan likh do, aur `completeRegistration` (jise dono raaste call
 * karte hain) ise orderId se utha le. Is tarah **webhook ki file
 * chhune ki zaroorat hi nahi padti** — jo is poore kaam ki sabse badi
 * shart thi.
 *
 * ── Daam bhi yahin ──
 *
 * Jo daam order banate waqt tay hua wahi yahan likha hai. Registration
 * ka `amount` isi se bharta hai, dobara hisaab lagakar nahi — warna
 * early-bird ya admin ke daam badalne par record jhootha ho jaata.
 */

const orderKitSchema = new mongoose.Schema(
  {
    /* Razorpay ka order id — isi se dono raaste ise dhoondhte hain */
    orderId: { type: String, required: true, unique: true, index: true },

    event:     { type: mongoose.Schema.Types.ObjectId, ref: "Event", required: true },
    eventSlug: { type: String, default: "" },

    /* Kis email ke liye bana tha — sirf jaanch aur admin ke liye */
    email: { type: String, default: "", lowercase: true, trim: true },

    packageId:    { type: String, required: true },
    packageLabel: { type: String, default: "" },
    packageKind:  { type: String, default: "" },

    /* Kaunsa design chuna — khali matlab package ka pehla design */
    designId:   { type: String, default: "" },
    designName: { type: String, default: "" },

    /* Jis package ko size chahiye usi mein bharta hai */
    tshirtSize: { type: String, default: "" },

    /* ── Paise ka poora hisaab, order ke waqt ka ──
       packagePrice = bundle ka daam
       medalPart    = usme medal wala hissa (coupon isi par lagta hai)
       discount     = coupon/referral ki chhoot
       payable      = jo sach mein Razorpay ko gaya */
    packagePrice: { type: Number, default: 0, min: 0 },
    medalPart:    { type: Number, default: 0, min: 0 },
    discount:     { type: Number, default: 0, min: 0 },
    payable:      { type: Number, default: 0, min: 0 },

    couponCode: { type: String, default: "" },

    /* ── Size ki rok ──
       held     = size rok li gayi hai, payment ka intezaar
       applied  = payment pakka, stock ghata diya
       released = payment nahi hui / waqt nikal gaya, rok chhod di

       held se applied tak ka safar ek hi atomic flip hai, isliye
       webhook aur verify dono ek saath aa jaayein to bhi stock ek
       hi baar ghatta hai. */
    status: {
      type: String,
      enum: ["held", "applied", "released", "none"],
      default: "none",
    },

    heldAt: { type: Date, default: null },
  },
  { timestamps: true }
);

/* Purani rok dhoondhne ke liye — sweep isi par chalta hai */
orderKitSchema.index({ status: 1, heldAt: 1 });

module.exports = mongoose.models.OrderKit || mongoose.model("OrderKit", orderKitSchema);
