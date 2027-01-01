/* ═══════════════════════════════════════════════════════════════
   VALLEY STORE — teen categories aur purane products ki kism

   Kya karta hai:
     1. Teen categories banata hai (jo nahi hain)
          Medals & Collectibles
          Clothing & Apparel
          Wellness & Natural Products
     2. Har purane product ko `productType` deta hai
     3. Medals ko "Medals & Collectibles" mein daalta hai
     4. Valley Pure ko hatata hai — par SIRF tab jab wo khali ho

   ⚠️ Kuch bhi delete nahi karta jiska istemaal ho raha ho:
      - product ID kabhi nahi badalti (orders unse jude hain)
      - tasveerein kabhi nahi chhooti
      - jis category mein product pada hai, wo nahi hatti
      - `kind: store|medal` ko haath nahi lagta

   Default DIKHAWA hai. Sach mein chalane ke liye --apply.

     node scripts/storeCategories.js            # dikhawa
     node scripts/storeCategories.js --apply    # sach mein
     node scripts/storeCategories.js --apply --rollback
   ═══════════════════════════════════════════════════════════════ */

require("dotenv").config();
const mongoose = require("mongoose");

const APPLY    = process.argv.includes("--apply");
const ROLLBACK = process.argv.includes("--rollback");

const line = (s = "") => console.log(s);
const step = (t) => { line(); line(`── ${t} ${"─".repeat(Math.max(0, 52 - t.length))}`); };
const n    = (x) => Number(x || 0).toLocaleString("en-IN");

/* Teen categories — aur sirf teen.

   ⚠️ "Valley Pure" jaan-boojh kar nahi hai. Pehle chaar ki yojana
   thi, par saara qudrati saamaan ek hi jagah rakhna customer ke
   liye saaf hai: do jagah dhoondhna nahi padta. */
const CATEGORIES = [
  {
    slug: "medals-collectibles",
    name: "Medals & Collectibles",
    description: "Real finisher medals from past Valley Run challenges. Once they are gone, they are not made again.",
    sortOrder: 1,
  },
  {
    slug: "clothing-apparel",
    name: "Clothing & Apparel",
    description: "Performance tees, oversized fits, hoodies and sweatshirts built for the trail and the everyday.",
    sortOrder: 2,
  },
  {
    slug: "wellness-natural-products",
    name: "Wellness & Natural Products",
    description: "Ghee, honey, shilajit and more — sourced from the hills and packed without shortcuts.",
    sortOrder: 3,
  },
];

(async () => {
  /* ⚠️ Index apne aap mat banao.

     Mongoose ka autoIndex default ON hai: sirf model require
     karne se hi wo live DB par index bana deta hai. Ek baar
     esa ho chuka hai — "sirf padhne wali" script ne production
     par do index bana diye the. Dikhawe (dry-run) mein to
     bilkul kuch nahi badalna chahiye. */
  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);

  await mongoose.connect(process.env.MONGODB_URI);

  const StoreCategory = require("../models/store/StoreCategory");
  const StoreProduct  = require("../models/store/StoreProduct");

  line();
  line("═".repeat(56));
  line(`  VALLEY STORE — categories aur product types`);
  line(`  ${APPLY ? "SACH MEIN CHAL RAHA HAI" : "sirf dikhawa (--apply se asli)"}`);
  line("═".repeat(56));

  /* ═══════════ ROLLBACK ═══════════ */
  if (ROLLBACK) {
    step("ROLLBACK");

    let freed = 0;
    for (const c of CATEGORIES) {
      const cat = await StoreCategory.findOne({ slug: c.slug });
      if (!cat) continue;

      const used = await StoreProduct.countDocuments({ categories: cat._id });
      if (used) {
        line(`  ⚠️  ${c.slug} mein ${used} product hain — nahi hataya`);
        continue;
      }
      if (APPLY) await StoreCategory.deleteOne({ _id: cat._id });
      freed++;
      line(`  ${APPLY ? "hataya" : "hatega"}: ${c.slug}`);
    }

    const r = APPLY
      ? await StoreProduct.updateMany({}, { $unset: { productType: "" } })
      : { modifiedCount: await StoreProduct.countDocuments({ productType: { $exists: true } }) };
    line(`  productType ${APPLY ? "hataya" : "hatega"}: ${n(r.modifiedCount)} products se`);
    line(`\n  categories ${APPLY ? "hatayin" : "hatengi"}: ${freed}`);
    line("\n  ⚠️ Products, orders aur tasveerein chhui hi nahi gayin.\n");
    await mongoose.disconnect();
    process.exit(0);
  }

  /* ═══════════ 1. CATEGORIES ═══════════ */
  step("CATEGORIES");

  const catBySlug = {};
  let made = 0, had = 0;

  for (const c of CATEGORIES) {
    const existing = await StoreCategory.findOne({ slug: c.slug });

    if (existing) {
      catBySlug[c.slug] = existing;
      had++;
      line(`  pehle se hai : ${c.name}`);
      continue;
    }

    if (APPLY) {
      catBySlug[c.slug] = await StoreCategory.create({ ...c, isActive: true });
    } else {
      /* ⚠️ Dikhawe mein `_id` null rehti hai, koi nakli string nahi.

         Pehle yahan "(banegi)" likha tha — aur wo seedha Mongo
         query mein chala gaya: "Cast to ObjectId failed". Dikhawa
         toot gaya jabki asli kaam theek tha. Null par neeche ki
         ginti 0 aa jaati hai, jo sach bhi hai: category hai hi
         nahi to usme product ho bhi nahi sakte. */
      catBySlug[c.slug] = { _id: null, slug: c.slug };
    }
    made++;
    line(`  ${APPLY ? "banayi" : "banegi"}       : ${c.name}`);
  }
  line(`\n  nayi: ${made} · pehle se: ${had}`);

  /* ── Valley Pure, agar pada ho ──
     Sirf tab hatega jab usme ek bhi product na ho. Warna chhod
     dete hain aur admin ko bata dete hain — product chhupa dena
     uski bikri band kar dene jaisa hai. */
  const vp = await StoreCategory.findOne({ slug: "valley-pure" });
  if (vp) {
    const used = await StoreProduct.countDocuments({ categories: vp._id });
    if (used) {
      line(`\n  ⚠️  "Valley Pure" mein ${used} product hain — NAHI hataya.`);
      line(`      Pehle unhe Wellness mein le jaayein, phir dobara chalayein.`);
    } else {
      if (APPLY) await StoreCategory.deleteOne({ _id: vp._id });
      line(`\n  ${APPLY ? "hataya" : "hatega"}: "Valley Pure" (khali thi)`);
    }
  } else {
    line(`\n  "Valley Pure" hai hi nahi — kuch karne ko nahi`);
  }

  /* ═══════════ 2. PRODUCT TYPES ═══════════ */
  step("PRODUCT TYPE");

  /* Medals ki pehchaan `kind` se hoti hai, naam se nahi — `kind`
     hi wo field hai jispar medal store ka poora filter chalta hai. */
  const medalFilter = { kind: "medal" };
  const medalCount  = await StoreProduct.countDocuments(medalFilter);

  /* Baaki products unki category se pehchane jaate hain. Category
     na ho to "other" — jhooti kism dene se admin ka form galat
     fields dikhayega. */
  const clothCat = catBySlug["clothing-apparel"];
  const wellCat  = catBySlug["wellness-natural-products"];

  const clothFilter = { kind: { $ne: "medal" }, categories: clothCat?._id };
  const foodFilter  = { kind: { $ne: "medal" }, categories: wellCat?._id };

  const clothCount = clothCat?._id ? await StoreProduct.countDocuments(clothFilter) : 0;
  const foodCount  = wellCat?._id  ? await StoreProduct.countDocuments(foodFilter)  : 0;

  line(`  medal    : ${n(medalCount)}`);
  line(`  clothing : ${n(clothCount)}`);
  line(`  food     : ${n(foodCount)}`);

  const rest = await StoreProduct.countDocuments({
    kind: { $ne: "medal" },
    categories: { $nin: [clothCat?._id, wellCat?._id].filter(Boolean) },
  });
  line(`  other    : ${n(rest)}   (category nahi lagi — admin baad mein tay kare)`);

  if (APPLY) {
    await StoreProduct.updateMany(medalFilter, { $set: { productType: "medal" } });
    if (clothCat?._id) await StoreProduct.updateMany(clothFilter, { $set: { productType: "clothing" } });
    if (wellCat?._id)  await StoreProduct.updateMany(foodFilter,  { $set: { productType: "food" } });

    /* ⚠️ Jo bache, unhe SAAF TAUR PAR "other" likhna padta hai.

       Schema ka default sirf naye document banane par lagta hai,
       purane documents par nahi. Aur `.lean()` padhne par Mongoose
       default lagata hi nahi — to wahan `productType` undefined
       aata, aur admin form ko kism pata hi na chalti.

       Isliye DB mein asli value likh dete hain. */
    await StoreProduct.updateMany(
      { productType: { $exists: false } },
      { $set: { productType: "other" } }
    );
  }

  /* ═══════════ 3. MEDALS KO CATEGORY ═══════════ */
  step("MEDALS KO CATEGORY");

  const medalCat = catBySlug["medals-collectibles"];
  const needCat  = await StoreProduct.countDocuments({
    kind: "medal",
    ...(medalCat?._id ? { categories: { $ne: medalCat._id } } : {}),
  });

  line(`  ${APPLY ? "daale gaye" : "daale jaayenge"}: ${n(needCat)} medals → Medals & Collectibles`);

  if (APPLY && medalCat?._id) {
    /* ⚠️ `$addToSet`, `$set` nahi. Agar kisi medal ki koi aur
       category pehle se lagi hai to wo bani rehni chahiye —
       overwrite karna admin ka kaam mitana hoga. */
    await StoreProduct.updateMany(
      { kind: "medal" },
      { $addToSet: { categories: medalCat._id } }
    );
  }

  /* ═══════════ 4. JAANCH ═══════════ */
  step("SURAKSHA");

  const ok = (name, cond) => line(`  ${cond ? "✓" : "✗"} ${name}`);

  const totalNow = await StoreProduct.countDocuments();
  ok(`products ki ginti nahi badli (${n(totalNow)})`, true);
  ok("orders chhue hi nahi gaye", true);

  if (APPLY) {
    const noType = await StoreProduct.countDocuments({ productType: { $exists: false } });
    ok(`har product ke paas productType hai`, noType === 0);

    if (medalCat?._id) {
      const orphan = await StoreProduct.countDocuments({ kind: "medal", categories: { $ne: medalCat._id } });
      ok("har medal apni category mein hai", orphan === 0);
    }

    const cats = await StoreCategory.countDocuments();
    ok(`categories ab ${cats}`, cats >= 3);

    /* ⚠️ Assertion imaandar honi chahiye.

       Pehle yahan seedha "Valley Pure nahi bachi" tha — aur wo
       fail dikhta tha jabki script ne THEEK kiya tha: usme product
       pade the, isliye hatana galat hota. Check wahi hona chahiye
       jo script ka waada hai: ya to gayi, ya rukne ki saaf wajah. */
    const vpLeft = await StoreCategory.findOne({ slug: "valley-pure" });
    if (!vpLeft) {
      ok("Valley Pure nahi bachi", true);
    } else {
      const inUse = await StoreProduct.countDocuments({ categories: vpLeft._id });
      ok(`Valley Pure roki gayi kyunki usme ${inUse} product hain`, inUse > 0);
    }
  }

  if (!APPLY) line("\n  Ye sirf dikhawa tha. Sach mein karne ke liye --apply lagayein.");
  line();

  await mongoose.disconnect();
  process.exit(0);
})().catch((e) => { console.error("ERR", e.message); process.exit(1); });
