const express = require("express");
const router  = express.Router();
const mongoose = require("mongoose");
const { protect } = require("../middleware/auth");
const Registration = require("../models/Registration");
const Event = require("../models/Event");
const User  = require("../models/User");
const { COURIERS, courierName, buildTrackingUrl, safeTrackingUrl,
        normalisePhone, supportedCouriers } = require("../utils/tracking");
const { moveKitSize } = require("../utils/eventPackages");

// GET /api/admin/registrations?eventId=xxx&eventSlug=xxx&search=xxx
router.get("/", protect, async (req, res) => {
  try {
    const { eventSlug, eventId, category, search, medalStatus, page = 1, limit = 200 } = req.query;

    const filter = {};

    if (eventId && mongoose.Types.ObjectId.isValid(eventId)) {
      filter.event = new mongoose.Types.ObjectId(eventId);
    } else if (eventSlug) {
      const ev = await Event.findOne({ slug: eventSlug });
      if (ev) filter.event = ev._id;
    }

    if (category)    filter.category    = category;
    if (medalStatus) filter.medalStatus = medalStatus;

    let regs = await Registration.find(filter)
      .populate("user",  "name email phone address1 address2 landmark city state pincode")
      .populate("event", "title slug dates")
      .sort({ createdAt: -1 })
      .lean();

    if (search) {
      const q = search.toLowerCase();
      regs = regs.filter(r =>
        (r.user?.name  || "").toLowerCase().includes(q) ||
        (r.user?.email || "").toLowerCase().includes(q) ||
        (r.user?.phone || "").includes(q)
      );
    }

    const skip      = (parseInt(page) - 1) * parseInt(limit);
    const total     = regs.length;
    const paginated = regs.slice(skip, skip + parseInt(limit));

    res.json({ success: true, registrations: paginated, total });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/admin/registrations/export/:eventSlug
router.get("/export/:eventSlug", protect, async (req, res) => {
  try {
    const event = await Event.findOne({ slug: req.params.eventSlug });

    const regs = await Registration.find(
      event ? { event: event._id } : { eventSlug: req.params.eventSlug }
    )
      .populate("user",  "name email phone address1 address2 landmark city state pincode")
      .sort({ createdAt: 1 })
      .lean();

    const rows = regs.map((r, i) => ({
      sr:          i + 1,
      name:        r.user?.name     || "",
      email:       r.user?.email    || "",
      phone:       r.user?.phone    || "",
      category:    r.category       || "",
      /* Khali = Medal Only. Purani saari registrations khali hain
         aur unka matlab yahi hai — isliye bharte waqt bhi "Medal
         Only" likh dete hain, taaki sheet mein khaana khali na
         dikhe aur koi samjhe ki data gum ho gaya. */
      packageLabel: r.packageLabel || "Medal Only",
      tshirtDesign: r.tshirtDesign || "",
      tshirtSize:   r.tshirtSize   || "",
      address1:    r.user?.address1 || "",
      address2:    r.user?.address2 || "",
      landmark:    r.user?.landmark || "",
      city:        r.user?.city     || "",
      state:       r.user?.state    || "",
      pincode:     r.user?.pincode  || "",
      amount:      r.amount         || "",
      paymentId:   r.paymentId      || "",
      orderId:     r.orderId        || "",
      medalStatus: r.medalStatus    || "pending",
      trackingId:  r.trackingId     || "",
      date:        r.createdAt
        ? new Date(r.createdAt).toLocaleDateString("en-IN")
        : "",
    }));

    res.json({ success: true, event: event?.title || req.params.eventSlug, total: rows.length, rows });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PATCH /api/admin/registrations/:id/medal-status
router.patch("/:id/medal-status", protect, async (req, res) => {
  try {
    const { medalStatus, trackingId } = req.body;

    /* ⚠️ Pehle yahan koi jaanch nahi thi.

       `findByIdAndUpdate` default mein validators nahi chalata,
       to body mein jo bhi aata wo seedha DB mein chala jaata —
       enum ke bahar ka bhi. Aise hi "packed" jaisi value andar
       aa gayi thi, jo dropdown mein hai hi nahi: table "packed"
       dikhata tha aur select "Pending", dono alag.

       List schema se aati hai, haath se likhi nahi. */
    const allowed = Registration.schema.path("medalStatus").enumValues;
    if (medalStatus !== undefined && !allowed.includes(medalStatus)) {
      return res.status(400).json({
        success: false,
        message: `Unknown medal status "${medalStatus}". Allowed: ${allowed.join(", ")}.`,
      });
    }

    const reg = await Registration.findByIdAndUpdate(
      req.params.id,
      { medalStatus, ...(trackingId ? { trackingId } : {}) },
      { new: true }
    );
    if (!reg) return res.status(404).json({ success: false, message: "Not found" });
    res.json({ success: true, registration: reg });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ═══════════════════════════════════════════════════════════
   GET /api/admin/registrations/couriers

   Dropdown ke liye. List `utils/tracking.js` mein ek hi jagah
   hai — admin panel apni alag copy rakhta to ek din dono alag
   ho jaate aur galat tracking URL ban jaata.
═══════════════════════════════════════════════════════════ */
router.get("/couriers", protect, (_req, res) => {
  res.json({
    success: true,
    couriers: supportedCouriers.map((key) => ({ key, name: COURIERS[key].name })),
  });
});

/* ═══════════════════════════════════════════════════════════
   PATCH /api/admin/registrations/:id

   Admin panel se sab kuch theek karne ke liye — taaki database
   kholne ki zaroorat hi na pade.

   Body ke teen hisse, teenon optional:
     participant {}  → naam, email, phone, poora address   (User par)
     entry       {}  → category, T-shirt size, BIB         (Registration par)
     tracking    {}  → courier, tracking id, medal status  (Registration par)

   ⚠️ Address `User` par rehta hai, Registration par nahi. Yaani
   badalne par us bande ki SAARI registrations ka pata badal
   jaata hai. Delivery address theek karne ke liye yahi chahiye
   hota hai, par admin ko ye pata hona chahiye — UI mein likha
   hai.
═══════════════════════════════════════════════════════════ */

const clean = (v, max) => String(v ?? "").trim().slice(0, max);

router.patch("/:id", protect, async (req, res) => {
  try {
    const reg = await Registration.findById(req.params.id);
    if (!reg) return res.status(404).json({ success: false, message: "Registration not found" });

    const notes = [];
    const { participant, entry, tracking } = req.body || {};

    /* ── 1. Participant (User par) ───────────────────────── */
    if (participant && typeof participant === "object") {
      const u = await User.findById(reg.user);
      if (!u) return res.status(404).json({ success: false, message: "Participant account not found" });

      /* ⚠️ Email login ki pehchaan hai aur unique hai. Kisi
         doosre ka email de dene se wo dono account aapas mein
         ulajh jaate. Isliye pehle jaancho. */
      if (participant.email !== undefined) {
        const email = clean(participant.email, 120).toLowerCase();
        if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
          return res.status(400).json({ success: false, message: "That email address does not look right." });
        }
        if (email !== String(u.email || "").toLowerCase()) {
          const clash = await User.findOne({ email, _id: { $ne: u._id } }).select("_id name").lean();
          if (clash) {
            return res.status(409).json({
              success: false,
              message: `That email already belongs to another account (${clash.name || "unnamed"}). Pick a different one.`,
            });
          }
          notes.push(`email: ${u.email} → ${email}`);
          u.email = email;
        }
      }

      if (participant.phone !== undefined) {
        const phone = normalisePhone(participant.phone);
        if (phone.length !== 10) {
          return res.status(400).json({ success: false, message: "Phone number must be 10 digits." });
        }
        if (phone !== normalisePhone(u.phone)) {
          notes.push(`phone: ${u.phone} → ${phone}`);
          u.phone = phone;
        }
      }

      for (const f of ["name", "address1", "address2", "landmark", "city", "state"]) {
        if (participant[f] !== undefined) u[f] = clean(participant[f], 200);
      }
      if (participant.pincode !== undefined) {
        const pin = clean(participant.pincode, 10).replace(/\D/g, "");
        if (pin && pin.length !== 6) {
          return res.status(400).json({ success: false, message: "Pincode must be 6 digits." });
        }
        u.pincode = pin;
      }

      if (!String(u.name || "").trim()) {
        return res.status(400).json({ success: false, message: "Name cannot be empty." });
      }

      await u.save();
    }

    /* ── 2. Entry (Registration par) ─────────────────────── */
    if (entry && typeof entry === "object") {
      if (entry.category !== undefined) reg.category = clean(entry.category, 80);
      if (entry.bibNumber !== undefined) reg.bibNumber = clean(entry.bibNumber, 40);

      /* ⚠️ Size badalte waqt STOCK bhi hilna chahiye.

         Sirf label badal dete to purani size hamesha ke liye
         "bik gayi" gini jaati aur nayi ka stock waisa hi rehta —
         yaani aap wahi shirt dobara bech dete jo hai hi nahi. */
      if (entry.tshirtSize !== undefined && reg.packageId) {
        const to = clean(entry.tshirtSize, 10).toUpperCase();
        const from = String(reg.tshirtSize || "").toUpperCase();

        if (to !== from) {
          const moved = await moveKitSize({
            eventId: reg.event, packageId: reg.packageId,
            designId: reg.tshirtDesign || "",
            fromLabel: from, toLabel: to,
          });
          if (!moved.ok) return res.status(409).json({ success: false, message: moved.reason });

          notes.push(`T-shirt size: ${from || "—"} → ${to || "—"}`);
          reg.tshirtSize = to;
        }
      }
    }

    /* ── 3. Tracking (Registration par) ──────────────────── */
    if (tracking && typeof tracking === "object") {
      const hadId = reg.trackingId;

      if (tracking.courier !== undefined)    reg.courier    = clean(tracking.courier, 40);
      if (tracking.trackingId !== undefined) reg.trackingId = clean(tracking.trackingId, 60);

      /* URL khud ban jaata hai courier + id se. Admin apna URL
         de to wahi, par safeTrackingUrl se guzar kar — taaki
         `javascript:` jaisa kuch customer ke profile par na
         pahunche. */
      if (tracking.trackingUrl) {
        reg.trackingUrl = safeTrackingUrl(tracking.trackingUrl);
      } else if (reg.trackingId) {
        reg.trackingUrl = buildTrackingUrl(reg.courier, reg.trackingId) || reg.trackingUrl || "";
      }
      if (!reg.trackingId) reg.trackingUrl = "";

      /* ⚠️ List SCHEMA se aati hai, haath se likhi nahi.

         Pehle maine yahan ["pending","packed","dispatched",
         "delivered"] likha tha — par schema mein "packed" hai hi
         nahi, "verified" hai. Admin panel ka purana dropdown
         "Verified" bhejta hai, aur wo mera hi guard reject kar
         deta. Do jagah list rakhne ka yahi anjaam hota hai. */
      const allowed = Registration.schema.path("medalStatus").enumValues;
      if (tracking.medalStatus !== undefined) {
        if (!allowed.includes(tracking.medalStatus)) {
          return res.status(400).json({ success: false, message: "Unknown medal status." });
        }
        reg.medalStatus = tracking.medalStatus;
      } else if (reg.trackingId && !hadId && reg.medalStatus !== "delivered") {
        /* Pehli baar tracking id padi — matlab bhej diya gaya */
        reg.medalStatus = "dispatched";
      }

      if (reg.medalStatus === "dispatched" && !reg.dispatchedAt) reg.dispatchedAt = new Date();
      if (reg.medalStatus === "delivered"  && !reg.deliveredAt)  reg.deliveredAt  = new Date();

      if (reg.trackingId && reg.trackingId !== hadId) {
        notes.push(`tracking: ${courierName(reg.courier) || reg.courier || "Courier"} — ${reg.trackingId}`);
        reg.statusHistory = reg.statusHistory || [];
        reg.statusHistory.push({
          status: reg.medalStatus,
          note: `${courierName(reg.courier) || reg.courier || "Courier"} — ${reg.trackingId}`,
          at: new Date(),
        });
      }
    }

    await reg.save();

    const fresh = await Registration.findById(reg._id)
      .populate("user", "name email phone address1 address2 landmark city state pincode")
      .populate("event", "title slug dates")
      .lean();

    res.json({ success: true, registration: fresh, changes: notes });
  } catch (err) {
    console.error("admin registration edit:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;