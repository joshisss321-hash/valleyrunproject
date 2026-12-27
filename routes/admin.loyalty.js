const express = require("express");
const router = express.Router();

const Coupon = require("../models/Coupon");
const LoyaltyCampaign = require("../models/LoyaltyCampaign");
const Registration = require("../models/Registration");
const Event = require("../models/Event");
const { protect } = require("../middleware/auth");
const loyalty = require("../utils/loyalty");

/* ═══════════════════════════════════════════════════════════════
   ADMIN → MARKETING → LOYALTY COUPONS

   ⚠️ Jo coupon REDEEM ho chuka hai uski chhoot ka itihaas kabhi
   nahi badalta. Registration par jo percent aur rakam likhi gayi
   thi, wo wahi rehti hai — chahe campaign ki dar baad mein badle.
   Paisa aa chuka hai; uska record badalna hisaab bigaad dega.
   ═══════════════════════════════════════════════════════════════ */

router.use(protect);

const clean = (v, n = 200) => String(v || "").trim().slice(0, n);
const audit = (campaign, what, who) => {
  campaign.history = campaign.history || [];
  campaign.history.push({ what, by: who || "admin", at: new Date() });
  if (campaign.history.length > 200) campaign.history = campaign.history.slice(-200);
};

/* ═══════════ CAMPAIGNS ═══════════ */

router.get("/campaigns", async (_req, res) => {
  try {
    const rows = await LoyaltyCampaign.find().sort({ createdAt: -1 }).lean();
    const counts = await Coupon.aggregate([
      { $match: { kind: "loyalty" } },
      { $group: { _id: "$campaign", n: { $sum: 1 } } },
    ]);
    const byId = new Map(counts.map((c) => [String(c._id), c.n]));

    res.json({
      success: true,
      campaigns: rows.map((c) => ({ ...c, couponCount: byId.get(String(c._id)) || 0 })),
    });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.post("/campaigns", async (req, res) => {
  try {
    const c = await LoyaltyCampaign.create({
      name: clean(req.body.name) || "Loyalty Offer",
      eventSlugs: Array.isArray(req.body.eventSlugs) ? req.body.eventSlugs.map(String) : [],
      normalPercent: Math.min(100, Math.max(0, Number(req.body.normalPercent) || 10)),
      tshirtPercent: Math.min(100, Math.max(0, Number(req.body.tshirtPercent) || 16)),
      maxDiscount: Math.max(0, Number(req.body.maxDiscount) || 0),
      startsAt: req.body.startsAt ? new Date(req.body.startsAt) : null,
      expiresAt: req.body.expiresAt ? new Date(req.body.expiresAt) : null,
      active: false,           // hamesha band se shuru
      note: clean(req.body.note, 300),
      history: [{ what: "Created", by: req.admin?.email || "admin", at: new Date() }],
    });
    res.status(201).json({ success: true, campaign: c });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.put("/campaigns/:id", async (req, res) => {
  try {
    const c = await LoyaltyCampaign.findById(req.params.id);
    if (!c) return res.status(404).json({ success: false, message: "Campaign not found" });

    const changes = [];
    const setNum = (key, label, max = 100) => {
      if (req.body[key] === undefined) return;
      const v = Math.min(max, Math.max(0, Number(req.body[key]) || 0));
      if (v !== c[key]) { changes.push(`${label}: ${c[key]} → ${v}`); c[key] = v; }
    };

    if (req.body.name !== undefined) c.name = clean(req.body.name);
    if (req.body.note !== undefined) c.note = clean(req.body.note, 300);

    setNum("normalPercent", "Normal %");
    setNum("tshirtPercent", "T-shirt %");
    setNum("maxDiscount", "Max discount", 1e9);

    if (Array.isArray(req.body.eventSlugs)) {
      const next = req.body.eventSlugs.map(String);
      if (next.join(",") !== (c.eventSlugs || []).join(",")) {
        changes.push(`Events: ${(c.eventSlugs || []).join(",") || "none"} → ${next.join(",") || "none"}`);
        c.eventSlugs = next;
      }
    }
    for (const k of ["startsAt", "expiresAt"]) {
      if (req.body[k] === undefined) continue;
      c[k] = req.body[k] ? new Date(req.body[k]) : null;
      changes.push(`${k}: ${req.body[k] || "cleared"}`);
    }

    if (changes.length) audit(c, changes.join(" · "), req.admin?.email);
    await c.save();
    res.json({ success: true, campaign: c });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.patch("/campaigns/:id/active", async (req, res) => {
  try {
    const c = await LoyaltyCampaign.findById(req.params.id);
    if (!c) return res.status(404).json({ success: false, message: "Campaign not found" });

    c.active = req.body.active !== undefined ? Boolean(req.body.active) : !c.active;

    /* Chalu karne se pehle jaanch — warna admin "active" dabata hai
       aur kuch hota hi nahi, aur wajah kahin nahi dikhti. */
    if (c.active && !c.eventSlugs?.length) {
      return res.status(400).json({
        success: false,
        message: "Pick at least one event before switching this on.",
      });
    }

    audit(c, c.active ? "Switched ON" : "Switched OFF", req.admin?.email);
    await c.save();
    res.json({ success: true, active: c.active });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

/* ═══════════ OVERVIEW ═══════════ */

router.get("/overview", async (_req, res) => {
  try {
    await loyalty.sweepReservations().catch(() => {});

    const [eligible, byState, money] = await Promise.all([
      loyalty.countEligible(),

      Coupon.find({ kind: "loyalty" })
        .select("active expiresAt usedCount maxUses reservedAt campaign").lean(),

      /* Kitna paisa chhoot mein gaya aur kitni bikri hui — sirf
         LOYALTY wali registrations se (loyaltyPercent > 0). */
      Registration.aggregate([
        { $match: { status: "paid", loyaltyPercent: { $gt: 0 } } },
        { $group: {
            _id: null,
            discount: { $sum: "$discountAmount" },
            paid: { $sum: "$amount" },
            n: { $sum: 1 },
        } },
      ]),
    ]);

    const campaigns = new Map(
      (await LoyaltyCampaign.find().select("active startsAt expiresAt eventSlugs").lean())
        .map((c) => [String(c._id), c])
    );

    const tally = { active: 0, reserved: 0, used: 0, expired: 0, disabled: 0, inactive: 0 };
    for (const c of byState) {
      const camp = c.campaign ? campaigns.get(String(c.campaign)) : null;
      const st = loyalty.statusOf(
        { ...c, expiresAt: c.expiresAt ? new Date(c.expiresAt) : null,
                reservedAt: c.reservedAt ? new Date(c.reservedAt) : null },
        camp ? Object.assign(new LoyaltyCampaign(camp), camp) : null
      );
      if (tally[st] !== undefined) tally[st]++;
    }

    const m = money[0] || { discount: 0, paid: 0, n: 0 };

    /* ── Campaign ki kaarguzari ──

       Counters campaign par rehte hain (sirf ginti, koi code ya
       pehchaan nahi). Registrations counter se NAHI, Registration
       collection se seedhi aati hain — counter dohra ho sakta hai,
       paid registration kabhi jhooth nahi bolti. */
    const live = await LoyaltyCampaign.findOne({ active: true }).sort({ createdAt: -1 });
    const st = live?.stats || {};

    const funnel = {
      bannerViews:  st.bannerViews  || 0,
      ctaClicks:    st.ctaClicks    || 0,
      pageViews:    st.pageViews    || 0,
      copyClicks:   st.copyClicks   || 0,
      validateOk:   st.validateOk   || 0,
      validateFail: st.validateFail || 0,
      registrations: m.n,
    };

    /* Har kadam par kitne bache — khali par 0, taaki NaN na aaye */
    const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
    funnel.ctaRate    = pct(funnel.ctaClicks, funnel.bannerViews);
    funnel.copyRate   = pct(funnel.copyClicks, funnel.pageViews);
    funnel.applyRate  = pct(funnel.validateOk, funnel.copyClicks);
    funnel.finishRate = pct(funnel.registrations, funnel.validateOk);

    /* Phone-wise ginti — admin ko ye dikhna zaroori hai, warna
       wo samjhega sab coupon ban gaye jabki 123 chhoot gaye. */
    const { groups, noPhone } = await loyalty.groupEligibleByPhone();
    const ambiguousCount = groups.filter((g) => !g.resolved).length;

    res.json({
      success: true,
      eligibleParticipants: eligible,
      eligiblePhones: groups.length,
      ambiguous: ambiguousCount,
      noPhone: noPhone.length,
      couponsGenerated: byState.length,
      ...tally,
      totalDiscountGiven: m.discount,
      paidRegistrations: m.n,
      revenueAfterDiscount: m.paid,
      campaignName: live?.name || null,
      funnel,
    });
  } catch (err) {
    console.error("loyalty overview:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ═══════════ ELIGIBLE PREVIEW ═══════════ */

router.get("/eligible", async (req, res) => {
  try {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25));
    const campaign = req.query.campaignId
      ? await LoyaltyCampaign.findById(req.query.campaignId)
      : await LoyaltyCampaign.findOne({ active: true }).sort({ createdAt: -1 });

    const { groups, noPhone } = await loyalty.groupEligibleByPhone();
    const resolved = groups.filter((g) => g.resolved);
    const ambiguous = groups.filter((g) => !g.resolved);

    const have = campaign
      ? new Set((await Coupon.find({ kind: "loyalty", campaign: campaign._id })
          .select("ownerPhone").lean()).map((c) => c.ownerPhone))
      : new Set();

    res.json({
      success: true,
      total: groups.length,                 // alag NUMBER, accounts nahi
      accounts: resolved.length + ambiguous.reduce((s, g) => s + g.accounts.length, 0),
      resolved: resolved.length,
      ambiguous: ambiguous.length,
      noPhone: noPhone.length,
      alreadyHaveCoupon: have.size,
      preview: resolved.slice(0, limit).map((g) => ({
        ...g.accounts[0],
        phoneTail: g.phone.slice(-4),
        hasCoupon: have.has(g.phone),
      })),
    });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

/* ═══════════════════════════════════════════════
   SHARED-PHONE REVIEW QUEUE

   ⚠️ Yahan se kabhi apne aap account nahi chunta.

   Ek number par do account hain — in dono mein se kis par coupon
   jaaye, ye hum tay nahi kar sakte. Zyadatar ek hi insaan ke do
   account hote hain (ek hi naam), par kabhi parivaar bhi hota hai.
   Galat chun lene par asli runner ko reward nahi milta aur use
   pata bhi nahi chalta.

   Isliye group yahan pada rehta hai jab tak admin khud na chune.
═══════════════════════════════════════════════ */
router.get("/ambiguous", async (req, res) => {
  try {
    const campaign = req.query.campaignId
      ? await LoyaltyCampaign.findById(req.query.campaignId)
      : await LoyaltyCampaign.findOne({ active: true }).sort({ createdAt: -1 });

    const { groups } = await loyalty.groupEligibleByPhone();
    const ambiguous = groups.filter((g) => !g.resolved);

    const done = campaign
      ? new Map((await Coupon.find({ kind: "loyalty", campaign: campaign._id })
          .select("ownerPhone owner code").lean())
          .map((c) => [c.ownerPhone, c]))
      : new Map();

    const skipped = new Set(campaign?.skippedPhones || []);

    /* Naam aapas mein milte hain to lagbhag pakka ek hi insaan hai.
       Admin ko ye batana 123 faislon ko chand faislon mein badal
       deta hai — wo khud dekh kar tay karega, hum sirf ishara
       kar rahe hain. */
    const toks = (x) => new Set(String(x || "").toLowerCase()
      .replace(/[^a-z ]/g, " ").split(/\s+/).filter((t) => t.length > 2));

    res.json({
      success: true,
      total: ambiguous.length,
      campaignId: campaign?._id || null,
      groups: ambiguous.map((g) => {
        const sets = g.accounts.map((a) => toks(a.name));
        const namesMatch = sets.every((st, i) =>
          sets.some((t, j) => i !== j && [...st].some((w) => t.has(w))));
        const made = done.get(g.phone);

        return {
          phone: g.phone,
          phoneTail: g.phone.slice(-4),
          namesMatch,                       // true = shayad ek hi insaan
          decided: !!made,
          chosenOwner: made ? String(made.owner) : null,
          skipped: skipped.has(g.phone),
          accounts: g.accounts.map((a) => ({
            userId: a.userId, name: a.name, email: a.email,
            registrations: a.registrations,
            firstAt: a.firstAt, firstEventSlug: a.firstEventSlug,
          })),
        };
      }),
    });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

/* Admin ne ek account chuna — usi par coupon banao */
router.post("/ambiguous/choose", async (req, res) => {
  try {
    const { campaignId, phone, userId } = req.body;
    if (!phone || !userId) {
      return res.status(400).json({ success: false, message: "Pick a phone and an account." });
    }

    const campaign = campaignId
      ? await LoyaltyCampaign.findById(campaignId)
      : await LoyaltyCampaign.findOne({ active: true }).sort({ createdAt: -1 });
    if (!campaign) return res.status(400).json({ success: false, message: "No campaign." });

    /* ⚠️ Account sach mein is number ke group ka hai? Body par
       bharosa nahi — warna admin panel se koi bhi user id bhej kar
       kisi ko bhi coupon dilwa sakta hai. */
    const { groups } = await loyalty.groupEligibleByPhone();
    const group = groups.find((g) => g.phone === String(phone));
    if (!group) return res.status(404).json({ success: false, message: "That number is not in the eligible list." });

    const acc = group.accounts.find((a) => String(a.userId) === String(userId));
    if (!acc) return res.status(400).json({ success: false, message: "That account does not use this number." });

    const r = await loyalty.ensureCoupon({
      userId: acc.userId, name: acc.name, email: acc.email,
      phone: group.phone, campaign,
    });
    if (!r.ok) return res.status(400).json({ success: false, message: r.reason });

    /* Pehle skip kiya tha to ab wo nishaan hata do */
    if ((campaign.skippedPhones || []).includes(group.phone)) {
      campaign.skippedPhones = campaign.skippedPhones.filter((p) => p !== group.phone);
      await campaign.save();
    }

    res.json({
      success: true, created: r.created,
      code: r.coupon.code, owner: String(r.coupon.owner),
    });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

/* Admin ne chhod diya — is campaign mein is number par kuch nahi */
router.post("/ambiguous/skip", async (req, res) => {
  try {
    const { campaignId, phone, undo } = req.body;
    const campaign = campaignId
      ? await LoyaltyCampaign.findById(campaignId)
      : await LoyaltyCampaign.findOne({ active: true }).sort({ createdAt: -1 });
    if (!campaign || !phone) {
      return res.status(400).json({ success: false, message: "No campaign or phone." });
    }

    const list = new Set(campaign.skippedPhones || []);
    if (undo) list.delete(String(phone)); else list.add(String(phone));
    campaign.skippedPhones = [...list];
    await campaign.save();

    res.json({ success: true, skipped: !undo });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

/* Coupons banao — ek baar mein thode, taaki request time-out na ho */
router.post("/generate", async (req, res) => {
  try {
    const campaign = req.body.campaignId
      ? await LoyaltyCampaign.findById(req.body.campaignId)
      : await LoyaltyCampaign.findOne().sort({ createdAt: -1 });

    if (!campaign) {
      return res.status(400).json({ success: false, message: "Create a campaign first." });
    }

    await Coupon.syncIndexes().catch(() => {});

    const batch = Math.min(500, Math.max(1, Number(req.body.limit) || 200));
    const skip = Number(req.body.skip) || 0;

    /* ⚠️ SIRF un numbers par jinpar ek hi account hai.

       Jin par do account hain wo review queue mein jaate hain —
       `/ambiguous`. Un par apne aap koi account chunna galat
       hoga: zyadatar ek hi insaan ke do account hote hain, par
       kabhi parivaar bhi. Galat chuna to asli runner ko reward
       milta hi nahi aur use pata bhi nahi chalta. */
    const { groups, noPhone } = await loyalty.groupEligibleByPhone();
    const resolved = groups.filter((g) => g.resolved);
    const ambiguous = groups.length - resolved.length;

    const slice = resolved.slice(skip, skip + batch);

    let created = 0, existing = 0, failed = 0;
    for (const g of slice) {
      const a = g.accounts[0];
      const r = await loyalty.ensureCoupon({
        userId: a.userId, name: a.name, email: a.email,
        phone: g.phone, campaign,
      });
      if (!r.ok) failed++;
      else if (r.created) created++;
      else existing++;
    }

    const made = await Coupon.countDocuments({ kind: "loyalty", campaign: campaign._id });

    res.json({
      success: true,
      looked: slice.length, created, existing, failed,
      remaining: Math.max(0, resolved.length - (skip + slice.length)),
      /* Ye apne aap kabhi nahi banenge — admin ko batana zaroori hai */
      ambiguous,
      noPhone: noPhone.length,
      couponsInCampaign: made,
    });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

/* ═══════════ COUPON LIST ═══════════ */

router.get("/coupons", async (req, res) => {
  try {
    await loyalty.sweepReservations().catch(() => {});

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25));

    const filter = { kind: "loyalty" };
    const q = clean(req.query.q, 80);
    if (q) {
      const safe = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const rx = new RegExp(safe, "i");
      filter.$or = [{ code: rx }, { ownerEmail: rx }];
    }
    if (req.query.percent) filter.value = Number(req.query.percent);

    if (req.query.from || req.query.to) {
      filter.createdAt = {};
      if (req.query.from) filter.createdAt.$gte = new Date(req.query.from);
      if (req.query.to) {
        const t = new Date(req.query.to); t.setHours(23, 59, 59, 999);
        filter.createdAt.$lte = t;
      }
    }

    const all = await Coupon.find(filter)
      .sort({ createdAt: -1 })
      .populate("owner", "name email phone")
      .lean();

    const campaigns = new Map(
      (await LoyaltyCampaign.find().lean()).map((c) => [String(c._id), c])
    );

    /* Redemption ka byora Registration se — wahi asli record hai */
    const codes = all.map((c) => c.code);
    const regs = await Registration.find({ couponCode: { $in: codes }, status: "paid" })
      .select("couponCode eventSlug packageId packageLabel amount discountAmount loyaltyPercent paymentId orderId bibNumber createdAt")
      .lean();
    const byCode = new Map(regs.map((r) => [r.couponCode, r]));

    let rows = all.map((c) => {
      const camp = campaigns.get(String(c.campaign));
      const st = loyalty.statusOf(
        { ...c, expiresAt: c.expiresAt ? new Date(c.expiresAt) : null,
                reservedAt: c.reservedAt ? new Date(c.reservedAt) : null },
        camp ? Object.assign(new LoyaltyCampaign(camp), camp) : null
      );
      const reg = byCode.get(c.code);

      return {
        _id: c._id,
        code: c.code,
        name: c.owner?.name || "",
        email: c.owner?.email || c.ownerEmail || "",
        phone: c.owner?.phone || "",
        status: st,
        normalPercent: camp?.normalPercent ?? c.value,
        tshirtPercent: camp?.tshirtPercent ?? null,
        campaign: camp?.name || "",
        expiresAt: c.expiresAt,
        createdAt: c.createdAt,

        /* Redeem ho chuka ho to uska poora hisaab — ye kabhi nahi
           badalta, chahe campaign ki dar badle */
        redeemedAt: reg?.createdAt || c.usedBy?.[0]?.at || null,
        appliedEvent: reg?.eventSlug || "",
        package: reg?.packageLabel || reg?.packageId || "",
        originalAmount: reg ? (reg.amount || 0) + (reg.discountAmount || 0) : null,
        discountAmount: reg?.discountAmount ?? null,
        finalPaid: reg?.amount ?? null,
        appliedPercent: reg?.loyaltyPercent ?? null,
        registrationId: reg?.bibNumber || "",
        paymentId: reg?.paymentId || "",
      };
    });

    if (req.query.status) rows = rows.filter((r) => r.status === req.query.status);
    if (req.query.event) rows = rows.filter((r) => r.appliedEvent === req.query.event);

    const total = rows.length;

    /* CSV — jo screen par filter laga hai wahi download ho */
    if (req.query.format === "csv") {
      const head = ["Name", "Email", "Phone", "Coupon", "Status", "Normal %", "T-shirt %",
        "Redeemed", "Event", "Package", "Original", "Discount", "Paid", "Registration", "Payment"];
      const body = rows.map((r) => [
        r.name, r.email, r.phone, r.code, r.status, r.normalPercent, r.tshirtPercent ?? "",
        r.redeemedAt ? new Date(r.redeemedAt).toISOString().slice(0, 10) : "",
        r.appliedEvent, r.package, r.originalAmount ?? "", r.discountAmount ?? "",
        r.finalPaid ?? "", r.registrationId, r.paymentId,
      ]);
      const csv = [head, ...body]
        .map((line) => line.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(","))
        .join("\n");

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="loyalty-coupons-${Date.now()}.csv"`);
      return res.send(csv);
    }

    res.json({
      success: true, total, page, limit,
      pages: Math.ceil(total / limit),
      coupons: rows.slice((page - 1) * limit, page * limit),
    });
  } catch (err) {
    console.error("loyalty coupons:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/* On / off — redeem ho chuka ho to nahi */
router.patch("/coupons/:id/active", async (req, res) => {
  try {
    const c = await Coupon.findOne({ _id: req.params.id, kind: "loyalty" });
    if (!c) return res.status(404).json({ success: false, message: "Coupon not found" });

    if (c.usedCount >= c.maxUses) {
      return res.status(400).json({
        success: false,
        message: "This coupon has already been redeemed — its history cannot be changed.",
      });
    }

    c.active = req.body.active !== undefined ? Boolean(req.body.active) : !c.active;
    await c.save();
    res.json({ success: true, active: c.active });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

/* ═══════════════════════════════════════════════
   POST /notify  — coupon ki chitthi bhejo

   ⚠️ Ye apne aap NAHI chalta. Admin dabata hai, tabhi jaata hai.

   Wajah: 4,999 email ek saath bhejna ek bada kaam hai, aur agar
   wo generation ke saath juda hota to coupon banate hi sabko
   chala jaata — chahe campaign abhi chalu bhi na hua ho.

   Ek banda, ek chitthi: subject `ONCE_ONLY` mein hai aur EmailLog
   ka unique index duplicate rokta hai. Admin dobara daba de to
   bhi dobara nahi jaati.
═══════════════════════════════════════════════ */
router.post("/notify", async (req, res) => {
  try {
    const campaign = req.body.campaignId
      ? await LoyaltyCampaign.findById(req.body.campaignId)
      : await LoyaltyCampaign.findOne({ active: true }).sort({ createdAt: -1 });

    if (!campaign) {
      return res.status(400).json({ success: false, message: "No campaign selected." });
    }
    if (!campaign.eventSlugs?.length) {
      return res.status(400).json({
        success: false,
        message: "This campaign has no events — the email would point nowhere.",
      });
    }

    const events = await Event.find({ slug: { $in: campaign.eventSlugs } })
      .select("title slug").lean();

    /* Ek baar mein thode — 4,999 email ek request mein bhejna
       timeout karega. Admin baar-baar daba sakta hai; duplicate
       waise bhi nahi jaayengi. */
    const batch = Math.min(200, Math.max(1, Number(req.body.limit) || 50));

    const coupons = await Coupon.find({ kind: "loyalty", campaign: campaign._id })
      .populate("owner", "name email")
      .limit(batch)
      .lean();

    let sent = 0, alreadySent = 0, noEmail = 0, failed = 0;
    for (const c of coupons) {
      if (!c.owner?.email) { noEmail++; continue; }
      const r = await loyalty.sendCouponEmail({
        coupon: c, user: c.owner, campaign, events,
      });
      if (r.ok) sent++;
      else if (r.alreadySent) alreadySent++;
      else failed++;
    }

    res.json({
      success: true,
      looked: coupons.length,
      sent,              // sach mein gayi
      alreadySent,       // pehle ja chuki thi
      noEmail,           // email hai hi nahi
      failed,
      note: "Runners who already got this email are skipped automatically.",
    });
  } catch (err) {
    console.error("loyalty notify:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/* Events ki list — campaign form ke liye */
router.get("/events", async (_req, res) => {
  try {
    const evs = await Event.find({ active: true })
      .select("title slug price isRegistrationOpen").sort({ createdAt: -1 }).lean();
    res.json({ success: true, events: evs });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

module.exports = router;
