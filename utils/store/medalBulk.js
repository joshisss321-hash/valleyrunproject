const MedalSettings = require("../../models/store/MedalSettings");

/* ═══════════════════════════════════════════════════════════════
   MEDALS KA BULK DISCOUNT — Valley Store ke checkout ke andar

   "Ek medal pura daam, har agla medal ₹X sasta."

   Ye feature pehle sirf alag medal checkout mein tha. Store milate
   waqt use chupke se hata dena galat hota, isliye yahan le aaya
   gaya — par ek bade fark ke saath:


   ⚠️ Ye SIRF medals par lagta hai.

   Cart mein T-shirt, ghee aur medal sab ho to chhoot sirf medals
   ke hisse par lagti hai. Poore cart par laga dete to ek medal ke
   saath mehengi T-shirt khareedne par bhi chhoot mil jaati —
   jiska koi matlab nahi.


   Setting kahan se: `MedalSettings.perExtraOff`, wahi purani jagah,
   wahi purana admin page. Isse aapki maujooda config jaisi ki
   waisi chalti rehti hai aur kuch migrate nahi karna padta.

   ⚠️ Hisaab hamesha server par. Frontend sirf dikhata hai.
   ═══════════════════════════════════════════════════════════════ */

/** Cart ki wo lines jo medal hain. */
const medalLines = (lines = []) => lines.filter((l) => l.kind === "medal");

/**
 * @param lines  [{ kind, qty, lineTotal }]
 * @returns { discount, qty, subtotal, perExtraOff, nextSaving }
 *
 * `nextSaving` frontend ke SavingsLadder ke liye: "ek aur lenge to
 * itna aur bachega". 0 ho to ladder dikhana hi nahi chahiye.
 */
const medalBulkDiscount = async (lines = []) => {
  const mine = medalLines(lines);

  const qty = mine.reduce((n, l) => n + (Number(l.qty) || 0), 0);
  const subtotal = mine.reduce((n, l) => n + (Number(l.lineTotal) || 0), 0);

  if (qty === 0) {
    return { discount: 0, qty: 0, subtotal: 0, perExtraOff: 0, nextSaving: 0 };
  }

  const settings = await MedalSettings.get();
  const perExtraOff = Number(settings?.perExtraOff) || 0;

  /* Purana `bulkOff` hi bulate hain — wahi ek hisaab, do jagah
     likhne par ek din dono alag ho jaate. Ab wo medal ke hisse par
     chalta hai, poore cart par nahi. */
  const discount = MedalSettings.bulkOff(settings, qty, subtotal);

  return {
    discount,
    qty,
    subtotal,
    perExtraOff,
    // Ladder tabhi dikhegi jab chhoot sach mein chalu ho
    nextSaving: perExtraOff > 0 ? perExtraOff : 0,
  };
};

module.exports = { medalBulkDiscount, medalLines };
