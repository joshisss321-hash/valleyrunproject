const mongoose = require("mongoose");

/* T-shirt ki size-wise ginti.
 *
 * Ye alag collection kyun, Event ke andar nested array kyun nahi:
 *
 * Stock ki ginti atomic honi chahiye — do log ek saath aakhri M size
 * khareedein to ek hi ko milni chahiye. Mongo ek document par ek hi
 * update chalata hai, isliye flat document par
 * `findOneAndUpdate` + shart = pakki rok.
 *
 * Nested array par wahi shart lagana padta `$expr` ke saath jo
 * `$elemMatch` ke andar chalta hi nahi, ya aggregation-pipeline update
 * se — jo padhne mein gandaa aur todne mein aasan hai. Medal store ka
 * stock engine isi flat tareeke par chal raha hai aur chal raha hai,
 * isliye yahan bhi wahi.
 *
 * Config (naam, daam, photo) Event ke andar rehti hai; sirf GINTI
 * yahan hai.
 */

const kitSizeSchema = new mongoose.Schema(
  {
    event:     { type: mongoose.Schema.Types.ObjectId, ref: "Event", required: true },
    packageId: { type: String, required: true },       // event.packages[].id

    /* Kaunsa T-shirt design.
     *
     * Khali ("") = package ka PEHLA design, jo `package.product` mein
     * rehta hai. Ye khali rehna jaan-boojh kar hai: jo rows pehle se
     * padi hain unme ye field hai hi nahi, aur khali default unhe
     * apne aap design 1 se jod deta hai. Isliye koi migration nahi
     * chahiye aur purana stock jaisa ka taisa chalta rehta hai.
     *
     * Naye designs (`package.designs[]`) ko apna slug milta hai. */
    designId: { type: String, default: "" },

    label: { type: String, required: true },           // S, M, L, XL …

    /* Admin ne ye size band kar di? Stock hote hue bhi nahi bikegi. */
    isActive: { type: Boolean, default: true },

    /* ── Ginti ──
       stock    = kitne sach mein pade hain
       reserved = kitne abhi payment ke intezaar mein roke hue hain

       Dikhne wala = stock − reserved

       stock tabhi ghatta hai jab payment PAKKA ho jaaye. Fail payment
       sirf rok chhodta hai, stock ko chhuta bhi nahi. */
    stock:    { type: Number, default: 0, min: 0 },
    reserved: { type: Number, default: 0, min: 0 },

    soldCount: { type: Number, default: 0, min: 0 },

    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true }
);

/* Ek event + package + DESIGN mein ek size ek hi baar.
 *
 * ⚠️ `designId` isme hona zaroori hai. Pehle ye sirf
 * {event, packageId, label} tha — us waqt ek hi design tha. Do
 * design hone par dono ka "M" ek hi key banta tha aur doosra design
 * save hi nahi hota (E11000).
 *
 * Aur dhyan rahe: Mongoose naya index bana to deta hai par PURANA
 * hataata nahi. Isliye admin route `syncIndexes()` chalata hai —
 * wahi purane index ko hataata hai. Bina uske doosra design kabhi
 * nahi banega. */
kitSizeSchema.index({ event: 1, packageId: 1, designId: 1, label: 1 }, { unique: true });

module.exports = mongoose.models.KitSize || mongoose.model("KitSize", kitSizeSchema);
