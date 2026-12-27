const stock = require("./stock");

/* ═══════════════════════════════════════════════════════════════
   MEDAL STORE — STOCK ENGINE (ab sirf naam)

   Asli engine `stock.js` mein chala gaya hai, jahan variant-wise
   stock bhi sambhalta hai. Ye file ab sirf purana naam zinda
   rakhti hai, taaki medal ke teen route (checkout, public, admin)
   waise ke waise chalte rahein.

   ⚠️ Yahan `kind: "medal"` aur `noun: "medal"` jaan-bujh kar jode
   jaate hain. Purana engine ye khud lagata tha; naya engine inhe
   parameter se leta hai. Isse medal ka vyavhaar RATTI BHAR nahi
   badalta:

     - reserve sirf medal product par lagti hai
     - sweep sirf medal order chhodti hai
     - error message mein "medal" hi likha aata hai

   Ye barabari andaze par nahi hai. `test-medalregression.js` 17
   scenario dono engine par chalakar DB ki har ginti (stock,
   reserved, soldCount, log count) aur har jawab milata hai.

   Naya kaam `stock.js` ko seedha import kare, is file ko nahi.
   ═══════════════════════════════════════════════════════════════ */

const MEDAL = { kind: "medal", noun: "medal" };

module.exports = {
  HOLD_MINUTES: stock.HOLD_MINUTES,

  available: stock.available,

  reserve: (productId, qty, opts = {}) =>
    stock.reserve(productId, qty, { ...MEDAL, ...opts }),

  release: stock.release,

  reserveMany: (lines, opts = {}) =>
    stock.reserveMany(lines, { ...MEDAL, ...opts }),

  releaseOrder: stock.releaseOrder,

  finalise: stock.finalise,

  sweepExpired: (minutes = stock.HOLD_MINUTES, opts = {}) =>
    stock.sweepExpired(minutes, { kind: "medal", ...opts }),
};
