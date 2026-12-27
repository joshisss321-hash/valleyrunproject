/* ═══════════════════════════════════════════════════════════════
   PACKAGE KE DESIGNS SAAF KARO — event save hone se pehle

   ⚠️ Ye guard isliye hai ki galti HUMARI apni thi.

   `utils/eventPackages.designsFor(cfg, false)` hamesha ek
   synthetic design SABSE PEHLE daalta hai jiski `id` KHALI hoti
   hai. Wo package ke `product` se banaya jaata hai — DB mein
   alag se hota hi nahi. Admin GET use lautata hai, aur admin
   page poora package object wapas bhej deta tha. Phir schema
   `designs[].id` ko `required` paakar poora save rok deta:

     Validation failed: packages.0.designs.0.id: Path 'id' is required.

   Admin ko sirf "Validation failed" dikhta tha. Kahin nahi likha
   hota ki jis design ki shikayat hai wo asal mein maujood hi
   nahi — isliye wo apne banaye hue designs mein galti dhoondhta
   rehta.

   Frontend bhi theek kar diya gaya hai (ab wo `designs` bhejta hi
   nahi), par rok yahan bhi honi chahiye: koi bhi caller GET kiya
   hua package wapas bhej sakta hai, aur "har jagah yaad rakhna"
   bharosa maangta hai.

   ⚠️ Bina id wala design CHUPCHAAP CHHODA jaata hai, MITAYA nahi.
   Wo DB mein kabhi tha hi nahi — har request par naye sire se
   banta hai. Jinki id hai wo sab jyun ke tyun aage jaate hain.
   ═══════════════════════════════════════════════════════════════ */

const cleanPackages = (packages) => {
  if (!Array.isArray(packages)) return packages;

  return packages.map((p) => {
    if (!p || !Array.isArray(p.designs)) return p;

    return {
      ...p,
      designs: p.designs.filter((d) => d && String(d.id || "").trim()),
    };
  });
};

/** Poore request body par — `packages` ho to usay saaf karke lauta do. */
const cleanEventBody = (body) => {
  if (!body || body.packages === undefined) return body;
  return { ...body, packages: cleanPackages(body.packages) };
};

module.exports = { cleanPackages, cleanEventBody };
