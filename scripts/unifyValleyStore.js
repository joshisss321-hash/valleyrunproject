#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════
   VALLEY STORE — CONSOLIDATION MIGRATION

   Medal Store ko Valley Store mein milane ke liye jo data chahiye.


   ⚠️ KUCH BHI MITATA NAHI.

   Ye script teen kaam karti hai:
     1. chaar category banati hai (jo pehle se ho use chhod deti hai)
     2. maujooda 10 medal products par "Medals & Collectibles"
        LAGATI hai — unka koi aur field chhuti nahi
     3. StoreSettings banati hai, MedalSettings ki copy se

   Product mitta nahi, naya banta nahi, slug nahi badalta, daam
   nahi badalta, stock nahi badalta, soldCount nahi badalta,
   order ko haath nahi lagta.


   ── Chalane ka tareeka ──

     node scripts/unifyValleyStore.js                 # sirf dikhata hai, badalta kuch nahi
     node scripts/unifyValleyStore.js --apply         # sach mein badlega
     node scripts/unifyValleyStore.js --rollback      # wapas palat do (dry-run)
     node scripts/unifyValleyStore.js --rollback --apply

   MONGODB_URI se jo DB juda hai, usi par chalegi. Test par chalane
   ke liye wahi URI pass karein:
     MONGODB_URI=mongodb://... node scripts/unifyValleyStore.js --apply

   ⚠️ Live par chalane se pehle test DB par chalakar dekhna hai,
   aur rollback bhi chalakar dekhna hai.
   ═══════════════════════════════════════════════════════════════ */

require("dotenv").config();
const mongoose = require("mongoose");

const APPLY    = process.argv.includes("--apply");
const ROLLBACK = process.argv.includes("--rollback");

/* Ye chaar category. `slug` hi pehchaan hai — dobara chalane par
   wahi slug mile to nayi nahi banti. */
const CATEGORIES = [
  {
    slug: "medals-collectibles",
    name: "Medals & Collectibles",
    description: "Real finisher medals from our past challenges.",
    sortOrder: 1,
    isPublished: true,
    isFeatured: true,
    /* ⚠️ Medals aaj tak free bheje ja rahe hain. Ye line wahi
       fayda bachati hai. Ise badalne se purane customer par
       achanak shipping lag jayegi. */
    shippingMode: "free",
  },
  {
    slug: "clothing-apparel",
    name: "Clothing & Apparel",
    description: "Tees, hoodies and everyday wear built for the trail.",
    sortOrder: 2,
    isPublished: true,
    shippingMode: "inherit",
  },
  {
    slug: "valley-pure",
    name: "Valley Pure",
    description: "Food from the hills, sourced and packed with care.",
    sortOrder: 3,
    isPublished: true,
    shippingMode: "inherit",
  },
  {
    slug: "wellness-natural",
    name: "Wellness & Natural Products",
    description: "Natural products, honestly described.",
    sortOrder: 4,
    isPublished: true,
    shippingMode: "inherit",
  },
];

const MEDAL_SLUG = "medals-collectibles";

const line = (s = "") => console.log(s);
const step = (s) => console.log("\n── " + s + " " + "─".repeat(Math.max(0, 52 - s.length)));

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) { console.error("MONGODB_URI nahi mila"); process.exit(1); }

  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  const Cat  = db.collection("storecategories");
  const Prod = db.collection("storeproducts");
  const Set_ = db.collection("storesettings");

  line(`\nDB      : ${mongoose.connection.name}`);
  line(`Mode    : ${ROLLBACK ? "ROLLBACK" : "MIGRATE"} ${APPLY ? "(APPLY — sach mein badlega)" : "(dry run — kuch nahi badlega)"}`);

  /* ── Pehle ki ginti — baad mein milane ke liye ── */
  const before = {
    categories: await Cat.countDocuments(),
    products:   await Prod.countDocuments(),
    medals:     await Prod.countDocuments({ kind: "medal" }),
    orders:     await db.collection("storeorders").countDocuments(),
    paidOrders: await db.collection("storeorders").countDocuments({ paymentStatus: "paid" }),
    settings:   await Set_.countDocuments(),
  };
  step("PEHLE");
  Object.entries(before).forEach(([k, v]) => line(`  ${k.padEnd(12)} ${v}`));

  /* ═══════════════════════════════════════════════════════
     ROLLBACK
  ═══════════════════════════════════════════════════════ */
  if (ROLLBACK) {
    step("ROLLBACK");

    const cat = await Cat.findOne({ slug: MEDAL_SLUG });
    if (cat) {
      const tagged = await Prod.countDocuments({ kind: "medal", categories: cat._id });
      line(`  ${tagged} medal par se category hategi`);
      if (APPLY) {
        /* Sirf WAHI category hatti hai jo humne lagayi. `$pull`
           isliye — product par koi aur category ho to wo bachi
           rahe. */
        await Prod.updateMany({ kind: "medal" }, { $pull: { categories: cat._id } });
      }
    } else {
      line("  medals-collectibles category hai hi nahi");
    }

    for (const c of CATEGORIES) {
      const found = await Cat.findOne({ slug: c.slug });
      if (!found) { line(`  ${c.slug.padEnd(22)} hai hi nahi`); continue; }

      /* ⚠️ Jis category par koi aur product laga hua hai use NAHI
         hataate — wo shayad aapne khud lagayi ho. */
      const used = await Prod.countDocuments({ categories: found._id });
      if (used > 0) {
        line(`  ${c.slug.padEnd(22)} ROKA — ${used} product abhi bhi isme hain`);
        continue;
      }
      line(`  ${c.slug.padEnd(22)} hategi`);
      if (APPLY) await Cat.deleteOne({ _id: found._id });
    }

    line("\n  ⚠️ StoreSettings ko haath nahi lagaya — usme aapki apni");
    line("     policies aur support details ho sakti hain.");
  }

  /* ═══════════════════════════════════════════════════════
     MIGRATE
  ═══════════════════════════════════════════════════════ */
  if (!ROLLBACK) {
    step("1. CATEGORIES");
    const ids = {};
    for (const c of CATEGORIES) {
      const found = await Cat.findOne({ slug: c.slug });
      if (found) {
        ids[c.slug] = found._id;
        line(`  ${c.slug.padEnd(22)} pehle se hai — chhod diya`);
        continue;
      }
      line(`  ${c.slug.padEnd(22)} banegi`);
      if (APPLY) {
        const r = await Cat.insertOne({
          ...c,
          image: "", imageAlt: "",
          shippingFlat: 0, shippingPerKg: 0, freeShippingOver: 0,
          seoTitle: "", seoDescription: "",
          createdAt: new Date(), updatedAt: new Date(),
        });
        ids[c.slug] = r.insertedId;
      }
    }

    step("2. MEDALS KO CATEGORY MEIN DAALO");
    const medalCat = ids[MEDAL_SLUG];
    if (!medalCat && APPLY) {
      line("  ⚠️ medals-collectibles ki id nahi mili — ruk gaya");
    } else {
      const todo = await Prod.find({ kind: "medal" })
        .project({ name: 1, slug: 1, categories: 1 }).toArray();

      for (const p of todo) {
        const has = medalCat && (p.categories || []).some((c) => String(c) === String(medalCat));
        line(`  ${(p.name || "").slice(0, 32).padEnd(34)} ${has ? "pehle se lagi" : "lagegi"}`);
      }

      if (APPLY && medalCat) {
        /* `$addToSet` — dobara chalane par duplicate nahi hoti,
           aur product ki koi aur category bhi bachi rehti hai.
           SIRF `categories` field chhuti hai. */
        const r = await Prod.updateMany(
          { kind: "medal" },
          { $addToSet: { categories: medalCat } }
        );
        line(`\n  ${r.modifiedCount} product par lagi`);
      }
    }

    step("3. STORE SETTINGS");
    const existing = await Set_.findOne({ key: "store" });
    if (existing) {
      line("  StoreSettings pehle se hai — chhod diya");
    } else {
      const ms = await db.collection("medalsettings").findOne({});
      line("  StoreSettings banegi" + (ms ? " (MedalSettings se support/policy copy hogi)" : ""));
      if (APPLY) {
        await Set_.insertOne({
          key: "store",
          storeName: "Valley Store",
          tagline: "Curated Lifestyle. Rooted in the Himalayas.",

          /* Support aur policies MedalSettings se — wahi jo
             customer aaj tak padh raha hai. Kuch naya gadha nahi. */
          supportEmail:  ms?.supportEmail  || "",
          supportPhone:  ms?.supportPhone  || "",
          shippingPolicy: ms?.shippingPolicy || "",
          returnPolicy:   ms?.returnPolicy   || "",
          orderNotifyEmails: ms?.notifyEmails || [],

          /* ⚠️ Shipping 0 se shuru — medals aaj free hain aur
             baaki category abhi khali hain. Admin jab kapde/khana
             daale tab yahan rate bhare. Pehle se charge laga dena
             galat hota. */
          shippingMode: "flat",
          shippingFlat: 0,
          shippingPerKg: 0,
          freeShippingOver: 0,

          codEnabled: false, codCharge: 0, codMaxOrder: 0,
          taxEnabled: false, taxPercent: 0,
          serviceablePincodes: [],
          currency: "INR",
          faqs: [],
          createdAt: new Date(), updatedAt: new Date(),
        });
      }
    }
  }

  /* ── Baad ki ginti ── */
  const after = {
    categories: await Cat.countDocuments(),
    products:   await Prod.countDocuments(),
    medals:     await Prod.countDocuments({ kind: "medal" }),
    orders:     await db.collection("storeorders").countDocuments(),
    paidOrders: await db.collection("storeorders").countDocuments({ paymentStatus: "paid" }),
    settings:   await Set_.countDocuments(),
  };
  step("BAAD");
  Object.entries(after).forEach(([k, v]) => {
    const d = v - before[k];
    line(`  ${k.padEnd(12)} ${String(v).padStart(4)}   ${d === 0 ? "" : (d > 0 ? `(+${d})` : `(${d})`)}`);
  });

  /* ── Suraksha ki jaanch ── */
  step("SURAKSHA");
  const ok = (name, cond) => line(`  ${cond ? "✓" : "✗"} ${name}`);
  ok("products ki ginti nahi badli", after.products === before.products);
  ok("medals ki ginti nahi badli",   after.medals === before.medals);
  ok("orders ki ginti nahi badli",   after.orders === before.orders);
  ok("paid orders nahi badle",       after.paidOrders === before.paidOrders);

  if (!APPLY) {
    line("\n  Ye sirf dikhawa tha. Sach mein karne ke liye --apply lagayein.");
  }

  line("");
  await mongoose.disconnect();
})().catch((e) => { console.error("ERR", e); process.exit(1); });
