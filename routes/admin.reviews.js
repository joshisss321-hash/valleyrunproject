const express  = require("express");
const router   = express.Router();
const multer   = require("multer");
const fs       = require("fs");
const ImageKit = require("imagekit");
const Review   = require("../models/Review");
const { protect } = require("../middleware/auth");

const imagekit = new ImageKit({
  publicKey:   process.env.IMAGEKIT_PUBLIC_KEY,
  privateKey:  process.env.IMAGEKIT_PRIVATE_KEY,
  urlEndpoint: process.env.IMAGEKIT_URL_ENDPOINT,
});

const upload = multer({ dest: "uploads/" });

// GET all reviews (admin)
router.get("/", protect, async (req, res) => {
  try {
    /* ?status=pending se chhaan sakte hain. Bina filter ke sab
       aate hain, jaise pehle aate the — purane admin page ka
       bartaav nahi badla. */
    const q = {};
    const want = String(req.query.status || "").trim();
    if (["pending", "approved", "rejected"].includes(want)) q.status = want;

    const reviews = await Review.find(q)
      .sort({ createdAt: -1 })
      .limit(Math.min(500, Math.max(1, Number(req.query.limit) || 300)));

    /* Pending ki ginti — admin ko badge dikhane ke liye.

       ⚠️ `{status: "pending"}` hi theek hai yahan: purane reviews
       mein field nahi hai, par wo pending the bhi nahi. */
    const counts = {
      pending:  await Review.countDocuments({ status: "pending" }),
      approved: await Review.countDocuments({ status: "approved" }),
      rejected: await Review.countDocuments({ status: "rejected" }),
    };

    res.json({ success: true, reviews, counts });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* ═══════════════════════════════════════════════
   MODERATION — approve / reject

   ⚠️ Approve karne par `active` bhi true hota hai, warna admin
   approve dabata aur review phir bhi website par na aata — wo
   sochta ki kuch toota hai.

   Reject karne par `active` false: reject ka matlab hi yahi hai.
═══════════════════════════════════════════════ */
router.patch("/:id/status", protect, async (req, res) => {
  try {
    const want = String(req.body.status || "").trim();
    if (!["pending", "approved", "rejected"].includes(want)) {
      return res.status(400).json({ success: false, message: "Unknown status." });
    }

    const r = await Review.findById(req.params.id);
    if (!r) return res.status(404).json({ success: false, message: "Not found" });

    /* ⚠️ Bina ijazat wala review approve nahi hota.

       Participant ne "display my review publicly" tick nahi kiya.
       Use website par lagana uske bharose ko todna hai — chahe
       admin galti se approve kar de. */
    if (want === "approved" && r.consent === false) {
      return res.status(400).json({
        success: false,
        message: "This participant did not give permission to publish their review.",
      });
    }

    r.status = want;
    if (want === "approved") r.active = true;
    if (want === "rejected") r.active = false;
    if (req.body.note !== undefined) r.moderationNote = String(req.body.note).slice(0, 300);

    await r.save();
    res.json({ success: true, review: r });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* Edit — admin naam, text ya rating theek kar sakta hai.
   Sirf ye teen: status apne route se badalta hai, aur
   source/submitIp kabhi nahi. */
router.patch("/:id", protect, async (req, res) => {
  try {
    const r = await Review.findById(req.params.id);
    if (!r) return res.status(404).json({ success: false, message: "Not found" });

    if (req.body.name   !== undefined) r.name   = String(req.body.name).trim().slice(0, 60);
    if (req.body.review !== undefined) r.review = String(req.body.review).trim().slice(0, 1200);
    if (req.body.rating !== undefined) r.rating = Math.min(5, Math.max(1, Number(req.body.rating) || 5));
    if (req.body.eventTitle !== undefined) r.eventTitle = String(req.body.eventTitle).trim().slice(0, 120);

    if (!r.name || !r.review) {
      return res.status(400).json({ success: false, message: "Name and review cannot be empty." });
    }

    await r.save();
    res.json({ success: true, review: r });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST add review with image upload
router.post("/", protect, upload.single("image"), async (req, res) => {
  const cleanup = () => {
    if (req.file && fs.existsSync(req.file.path)) {
      try { fs.unlinkSync(req.file.path); } catch {}
    }
  };

  try {
    const { name, review, rating } = req.body;

    if (!name || !review) {
      cleanup();
      return res.status(400).json({ success: false, message: "Name and review required" });
    }

    let imageUrl = req.body.imageUrl || "";

    // Upload image if file provided
    if (req.file) {
      const fileBuffer = fs.readFileSync(req.file.path);
      const result = await imagekit.upload({
        file:     fileBuffer,
        fileName: `review_${Date.now()}.jpg`,
        folder:   "/valleyrun/reviews",
      });
      imageUrl = result.url;
      cleanup();
    }

    if (!imageUrl) {
      return res.status(400).json({ success: false, message: "Image required" });
    }

    const r = await Review.create({ name, review, imageUrl, rating: Number(rating) || 5 });
    res.status(201).json({ success: true, review: r });
  } catch (err) {
    cleanup();
    res.status(500).json({ success: false, message: err.message });
  }
});

// PATCH toggle active
router.patch("/:id/toggle", protect, async (req, res) => {
  try {
    const r = await Review.findById(req.params.id);
    if (!r) return res.status(404).json({ success: false, message: "Not found" });
    r.active = !r.active;
    await r.save();
    res.json({ success: true, review: r });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// DELETE review
router.delete("/:id", protect, async (req, res) => {
  try {
    await Review.findByIdAndDelete(req.params.id);
    res.json({ success: true, message: "Deleted" });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;