const express = require("express");
const router  = express.Router();

const KitReview    = require("../models/KitReview");
const Registration = require("../models/Registration");
const Event        = require("../models/Event");
const { protectUser, optionalUser } = require("../middleware/userAuth");

/* Premium Race Kit ke reviews — public padhna, verified likhna.
 *
 * Do baatein jaan-boojh kar sakht hain:
 *
 * 1. Review tabhi ban sakta hai jab usi bande ki usi event+package
 *    ki PAID registration ho. "Verified" ka badge isi se nikalta
 *    hai, kisi flag se nahi — isliye wo jhootha ho hi nahi sakta.
 *
 * 2. Admin ke dekhe bina kuch public nahi hota. Naya review
 *    `pending` par baithta hai.
 */

const publicReview = (r) => ({
  id:         r._id,
  name:       r.displayName,
  rating:     r.rating,
  text:       r.text,
  photo:      r.photo || "",
  tshirtSize: r.tshirtSize || "",
  date:       r.createdAt,
  verified:   true,          // approved review hamesha ek paid registration se bandha hai
});

/* ── Padhna (public) ──────────────────────────────────────
   Sirf approved. Saath mein ye bhi batate hain ki jo banda abhi
   dekh raha hai wo review likh sakta hai ya nahi — taaki page use
   form dikha sake. */
router.get("/:eventSlug/:packageId", optionalUser, async (req, res) => {
  try {
    const { eventSlug, packageId } = req.params;

    const event = await Event.findOne({ slug: eventSlug }).select("_id").lean();
    if (!event) return res.status(404).json({ success: false, message: "Event not found" });

    const rows = await KitReview.find({
      event: event._id, packageId, status: "approved",
    }).sort({ createdAt: -1 }).limit(100).lean();

    const count = rows.length;
    const avg = count
      ? Math.round((rows.reduce((s, r) => s + (r.rating || 0), 0) / count) * 10) / 10
      : 0;

    /* ── Kya ye banda likh sakta hai ──
       Teen cheezein ek saath honi chahiye: login ho, is event +
       package ki paid registration ho, aur pehle se review na
       likha ho. */
    let canWrite = false;
    let already  = false;
    let mine     = null;

    if (req.user?._id) {
      const reg = await Registration.findOne({
        user: req.user._id, event: event._id, packageId, status: "paid",
      }).select("_id tshirtSize").lean();

      if (reg) {
        const existing = await KitReview.findOne({ registration: reg._id }).lean();
        if (existing) {
          already = true;
          /* Apna pending/rejected review khud ko dikhna chahiye —
             warna banda sochta hai submit hua hi nahi aur dobara
             likhne ki koshish karta hai. */
          mine = {
            rating: existing.rating,
            text:   existing.text,
            status: existing.status,
            note:   existing.moderationNote || "",
          };
        } else {
          canWrite = true;
        }
      }
    }

    res.json({
      success: true,
      count,
      average: avg,
      reviews: rows.map(publicReview),
      canWrite,
      already,
      mine,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ── Likhna (sirf verified khareedar) ────────────────────── */
router.post("/:eventSlug/:packageId", protectUser, async (req, res) => {
  try {
    const { eventSlug, packageId } = req.params;

    const rating = Math.round(Number(req.body.rating) || 0);
    const text   = String(req.body.text || "").trim();
    const photo  = String(req.body.photo || "").trim();

    if (rating < 1 || rating > 5) {
      return res.status(400).json({ success: false, message: "Please give a rating from 1 to 5." });
    }
    if (text.length < 10) {
      return res.status(400).json({ success: false, message: "Please write at least a line or two." });
    }
    if (text.length > 2000) {
      return res.status(400).json({ success: false, message: "That is a bit too long — please keep it under 2000 characters." });
    }

    const event = await Event.findOne({ slug: eventSlug }).select("_id slug").lean();
    if (!event) return res.status(404).json({ success: false, message: "Event not found" });

    /* Asli tasdeek yahi hai */
    const reg = await Registration.findOne({
      user: req.user._id, event: event._id, packageId, status: "paid",
    }).select("_id tshirtSize").lean();

    if (!reg) {
      return res.status(403).json({
        success: false,
        code: "NOT_A_BUYER",
        message: "Only runners who bought this package can review it.",
      });
    }

    /* Naam registration se, bheji hui body se nahi — warna koi bhi
       kisi aur ke naam se review likh sakta tha. */
    const displayName = req.user.name || "Valley Run Runner";

    try {
      await KitReview.create({
        event: event._id,
        eventSlug: event.slug,
        packageId,
        user: req.user._id,
        registration: reg._id,
        displayName,
        tshirtSize: reg.tshirtSize || "",
        rating,
        text,
        photo,
        status: "pending",
      });
    } catch (err) {
      /* unique index — do tab se ek saath submit */
      if (err.code === 11000) {
        return res.status(409).json({
          success: false,
          code: "ALREADY_REVIEWED",
          message: "You have already reviewed this package.",
        });
      }
      throw err;
    }

    res.json({
      success: true,
      message: "Thank you. Your review will appear once our team has read it.",
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
