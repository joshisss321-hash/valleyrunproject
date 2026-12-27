#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════
   LOYALTY COUPONS — BACKFILL

   Purane runners ke liye coupon banata hai.


   ⚠️ KUCH BHI NAHI MITATA, KUCH PURANA NAHI BADALTA.

   Ye sirf NAYE coupon document banati hai. Registration, payment,
   amount, order — kisi ko haath nahi lagta. Jiska coupon pehle se
   hai, use chhod deti hai.

   Dobara chalane par kuch nahi bigadta (idempotent).


   ── Chalane ka tareeka ──

     node scripts/loyaltyBackfill.js                    # sirf dikhata hai
     node scripts/loyaltyBackfill.js --apply            # sach mein banayega
     node scripts/loyaltyBackfill.js --campaign <id>    # kis campaign se jodna
     node scripts/loyaltyBackfill.js --limit 50         # pehle thode par

   ⚠️ Email ye script NAHI bhejti. Coupon banna aur email jaana do
   alag kaam hain — email fail ho to coupon nahi rukna chahiye.
   ═══════════════════════════════════════════════════════════════ */

require("dotenv").config();
const mongoose = require("mongoose");

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : null;
};

const APPLY = process.argv.includes("--apply");
const LIMIT = Number(arg("--limit")) || 0;
const CAMPAIGN_ID = arg("--campaign");

const line = (s = "") => console.log(s);
const step = (s) => console.log("\n── " + s + " " + "─".repeat(Math.max(0, 50 - s.length)));

(async () => {
  if (!process.env.MONGODB_URI) { console.error("MONGODB_URI nahi mila"); process.exit(1); }
  await mongoose.connect(process.env.MONGODB_URI);

  const Coupon = require("../models/Coupon");
  const LoyaltyCampaign = require("../models/LoyaltyCampaign");
  const loyalty = require("../utils/loyalty");

  /* Unique index zaroori hai — "ek user, ek coupon" uspar tiki hai.
     Mongoose naya index banata hai par purana hataata nahi, isliye
     syncIndexes. */
  await Coupon.syncIndexes().catch((e) => line("  (index sync: " + e.message + ")"));

  line(`\nDB    : ${mongoose.connection.name}`);
  line(`Mode  : ${APPLY ? "APPLY — sach mein banega" : "DRY RUN — kuch nahi banega"}`);

  /* ── Campaign ── */
  let campaign = null;
  if (CAMPAIGN_ID) {
    campaign = await LoyaltyCampaign.findById(CAMPAIGN_ID);
    if (!campaign) { console.error("Campaign nahi mila: " + CAMPAIGN_ID); process.exit(1); }
  } else {
    campaign = await LoyaltyCampaign.findOne().sort({ createdAt: -1 });
  }

  if (!campaign) {
    line("\n⚠️  Koi campaign hai hi nahi. Pehle admin se campaign banayein,");
    line("    warna coupon kis offer se judega ye pata nahi chalega.");
    await mongoose.disconnect();
    process.exit(1);
  }

  line(`Campaign: ${campaign.name}`);
  line(`          ${campaign.normalPercent}% normal · ${campaign.tshirtPercent}% T-shirt`);
  line(`          events: ${campaign.eventSlugs.join(", ") || "(koi nahi)"}`);
  line(`          ${campaign.active ? "ACTIVE" : "band"}${campaign.expiresAt ? " · ends " + campaign.expiresAt.toISOString().slice(0, 10) : ""}`);

  /* ⚠️ Bina event ke campaign par coupon banana bekaar hai — wo
     kisi registration par lagenge hi nahi, aur log profile par
     dekh kar poochhenge ki chal kyun nahi raha.

     Sabse aam galti: admin ne kai campaign bana diye aur script
     ne sabse naya utha liya. Isliye naam saaf dikhakar rok dete
     hain; sahi wala `--campaign <id>` se chuna ja sakta hai. */
  if (!campaign.eventSlugs?.length) {
    line("\n⚠️  Is campaign mein ek bhi event nahi hai.");
    line("    Aise coupon kisi registration par lagenge hi nahi.");
    line("    Pehle admin se event chunein, ya sahi campaign dein:");
    line("      node scripts/loyaltyBackfill.js --campaign <id>\n");
    line("    Maujooda campaigns:");
    for (const c of await LoyaltyCampaign.find().select("name eventSlugs active").lean()) {
      line(`      ${String(c._id)}  ${c.name}  [${(c.eventSlugs || []).join(",") || "koi event nahi"}]${c.active ? " ACTIVE" : ""}`);
    }
    line("");
    await mongoose.disconnect();
    process.exit(1);
  }

  /* ── Ginti ──

     ⚠️ Ginti ab NUMBER ki hai, account ki nahi. Ek insaan ke do
     account ho sakte hain (ek hi number par) — use do coupon nahi
     milne chahiye. */
  step("ELIGIBILITY");
  const { groups, noPhone } = await loyalty.groupEligibleByPhone();
  const resolved  = groups.filter((g) => g.resolved);
  const ambiguous = groups.filter((g) => !g.resolved);
  const accounts  = groups.reduce((s, g) => s + g.accounts.length, 0);
  const alreadyHave = await Coupon.countDocuments({ kind: "loyalty", campaign: campaign._id });

  const num = (x) => x.toLocaleString("en-IN");
  line(`  Eligible accounts     : ${num(accounts)}`);
  line(`  Unique phone numbers  : ${num(groups.length)}   <- yahi ginti chalti hai`);
  line(`  …ek hi account par    : ${num(resolved.length)}   <- ye ab banenge`);
  line(`  …kai account par      : ${num(ambiguous.length)}   <- ADMIN chunega, script nahi`);
  line(`  Bina theek phone      : ${num(noPhone.length)}   <- chhoda ja raha hai`);
  line(`  Is campaign ke coupon : ${num(alreadyHave)}`);

  if (ambiguous.length) {
    line("");
    line(`  ${ambiguous.length} numbers par do ya zyada account hain.`);
    line("  Un par koi account apne aap nahi chuna jaayega —");
    line("  admin panel mein Loyalty > Shared numbers se chunein.");
  }

  /* ── Kaam ── */
  step("KAAM");
  const people = (LIMIT ? resolved.slice(0, LIMIT) : resolved)
    .map((g) => ({ ...g.accounts[0], phone: g.phone }));
  line(`  Is baar dekhe gaye    : ${num(people.length)}${LIMIT ? ` (--limit ${LIMIT})` : ""}`);

  let created = 0, existing = 0, skipped = 0;
  const skipReasons = {};
  const samples = [];

  for (const p of people) {
    if (!p.userId) {
      skipped++;
      skipReasons["no user account"] = (skipReasons["no user account"] || 0) + 1;
      continue;
    }
    if (!p.email) {
      /* Email ke bina coupon ki chitthi kahin nahi ja sakti, par
         coupon phir bhi bana dete hain — profile par to dikhega. */
      skipReasons["no email (coupon still made)"] =
        (skipReasons["no email (coupon still made)"] || 0) + 1;
    }

    if (!APPLY) {
      const has = await Coupon.exists({ owner: p.userId, kind: "loyalty" });
      if (has) existing++; else created++;
      if (samples.length < 5 && !has) {
        samples.push(`${(p.name || "(no name)").slice(0, 22).padEnd(24)} ${p.email || "(no email)"}`);
      }
      continue;
    }

    const r = await loyalty.ensureCoupon({
      userId: p.userId, name: p.name, email: p.email, phone: p.phone, campaign,
    });

    if (!r.ok) {
      skipped++;
      skipReasons[r.reason] = (skipReasons[r.reason] || 0) + 1;
      continue;
    }
    if (r.created) {
      created++;
      if (samples.length < 5) {
        samples.push(`${(p.name || "(no name)").slice(0, 22).padEnd(24)} ${r.coupon.code}`);
      }
    } else existing++;
  }

  step("NATIJA");
  line(`  Unique phone numbers  : ${num(groups.length)}`);
  line(`  Already have coupon   : ${existing.toLocaleString("en-IN")}`);
  line(`  ${APPLY ? "New coupons created " : "New coupons to create"} : ${created.toLocaleString("en-IN")}`);
  line(`  Skipped               : ${skipped.toLocaleString("en-IN")}`);

  if (Object.keys(skipReasons).length) {
    line("\n  Wajah:");
    for (const [why, n] of Object.entries(skipReasons)) line(`    ${String(n).padStart(5)}  ${why}`);
  }

  if (samples.length) {
    line(`\n  Namune${APPLY ? "" : " (jinke banenge)"}:`);
    samples.forEach((x) => line("    " + x));
  }

  /* ── Suraksha ── */
  step("SURAKSHA");
  const ok = (name, cond) => line(`  ${cond ? "✓" : "✗"} ${name}`);
  const loyaltyNow = await Coupon.countDocuments({ kind: "loyalty", campaign: campaign._id });

  const dupeOwner = await Coupon.aggregate([
    { $match: { kind: "loyalty", campaign: campaign._id } },
    { $group: { _id: "$owner", n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } },
    { $count: "x" },
  ]);
  /* Asli jaanch yahi hai — ek NUMBER par do coupon nahi hone chahiye */
  const dupePhone = await Coupon.aggregate([
    { $match: { kind: "loyalty", campaign: campaign._id, ownerPhone: { $ne: null } } },
    { $group: { _id: "$ownerPhone", n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } },
    { $count: "x" },
  ]);

  ok("kisi account ke do coupon nahi", !dupeOwner.length);
  ok("kisi NUMBER par do coupon nahi", !dupePhone.length);
  ok("ginti unique numbers se zyada nahi", loyaltyNow <= groups.length);
  ok("ambiguous par kuch nahi bana", loyaltyNow <= resolved.length + ambiguous.length);
  line(`  is campaign ke coupon ab: ${num(loyaltyNow)}`);

  if (!APPLY) {
    line("\n  Ye sirf dikhawa tha. Sach mein banane ke liye --apply lagayein.");
  }

  line("");
  await mongoose.disconnect();
})().catch((e) => { console.error("ERR", e); process.exit(1); });
