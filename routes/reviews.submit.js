const express  = require("express");
const router   = express.Router();
const multer   = require("multer");
const fs       = require("fs");
const path     = require("path");
const ImageKit = require("imagekit");

const Review = require("../models/Review");
const Event  = require("../models/Event");
const A      = require("../utils/attribution");   // rateLimited, clientIp, clip

/* ═══════════════════════════════════════════════════════════════
   PUBLIC REVIEW SUBMISSION — /api/reviews/submit

   WhatsApp group mein share karne layak link. Login nahi chahiye.

   ⚠️ Ye endpoint bina kisi pehchaan ke khula hai, isliye har
   cheez par shak kiya jaata hai:
     - rate limit (IP par)
     - har field ki apni hadd, server par kaati jaati hai
     - duplicate rok (wahi naam + wahi event, thodi der mein)
     - image ka type aur size dono jaanche jaate hain
     - status HAMESHA "pending", chahe body mein kuch bhi aaye

   Admin ka apna route (`/api/admin/reviews`) bilkul waisa hai
   jaisa tha — ek line nahi badli.
   ═══════════════════════════════════════════════════════════════ */

const imagekit = new ImageKit({
  publicKey:   process.env.IMAGEKIT_PUBLIC_KEY,
  privateKey:  process.env.IMAGEKIT_PRIVATE_KEY,
  urlEndpoint: process.env.IMAGEKIT_URL_ENDPOINT,
});

/* ── Image ki jaanch ──

   multer ki `limits` request ko hi kaat deti hai, isliye 5MB se
   badi file server par aati hi nahi. `fileFilter` sirf tasveerein
   leta hai — extension par bharosa nahi, mimetype par. */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/* Ek IP se ek ghante mein kitne review. Env set na ho to 5. */
const REVIEW_LIMIT_PER_HOUR = Math.max(1, Number(process.env.REVIEW_RATE_LIMIT) || 5);
const OK_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);

const upload = multer({
  dest: "uploads/",
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 20 },
  fileFilter: (_req, file, cb) => {
    if (!OK_MIME.has(String(file.mimetype).toLowerCase())) {
      return cb(new Error("Please upload a JPG, PNG or WEBP photo."));
    }
    cb(null, true);
  },
});

/* Tasveer sach mein tasveer hai? mimetype client bhejta hai, use
   badla ja sakta hai. File ke pehle kuch bytes (magic number)
   jhooth nahi bolte. */
const looksLikeImage = (buf) => {
  if (!buf || buf.length < 12) return false;
  const b = buf;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true;                 // JPEG
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true; // PNG
  if (b.slice(0, 4).toString("ascii") === "RIFF"
      && b.slice(8, 12).toString("ascii") === "WEBP") return true;                   // WEBP
  if (b.slice(4, 8).toString("ascii") === "ftyp") return true;                       // HEIC/HEIF
  return false;
};

/* Text saaf karo — HTML tags nikal do aur hadd mein kaato.
   React waise bhi escape karta hai, par admin panel, email aur
   CSV export sab isi data ko chhoote hain. Ek hi jagah saaf
   karna behtar hai. */
const clean = (v, max) =>
  String(v || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const rm = (f) => {
  if (f && f.path && fs.existsSync(f.path)) {
    try { fs.unlinkSync(f.path); } catch {}
  }
};

/* ── Form ke liye event ki list ── */
router.get("/reviews/events", async (_req, res) => {
  try {
    const events = await Event.find({})
      .select("title slug isPrevious isRegistrationOpen createdAt")
      .sort({ createdAt: -1 })
      .limit(60)
      .lean();

    res.json({
      success: true,
      events: events.map((e) => ({ title: e.title, slug: e.slug })),
    });
  } catch {
    /* List na mile to bhi form chalna chahiye — event optional hai */
    res.json({ success: true, events: [] });
  }
});

/* ── Review bhejo ── */
router.post("/reviews/submit", (req, res) => {
  upload.single("photo")(req, res, async (uploadErr) => {
    if (uploadErr) {
      /* multer ki apni galtiyan — bada file, galat type */
      const tooBig = uploadErr.code === "LIMIT_FILE_SIZE";
      return res.status(400).json({
        success: false,
        message: tooBig
          ? "That photo is larger than 5 MB. Please pick a smaller one."
          : (uploadErr.message || "We could not read that photo."),
      });
    }

    const ip = A.clientIp(req);

    try {
      /* ── Rate limit ──
         Ek IP se 5 review per ghanta. WhatsApp group se ek hi
         wifi par kai log bhej sakte hain, isliye itna tang nahi.

         Env se badla ja sakta hai — default wahi 5 rehta hai, to
         production par kuch set na karne par bhi rok lagi rehti
         hai. (Test suite ise upar karti hai, warna wo apne hi
         limiter mein phans jaati hai.) */
      if (A.rateLimited("rev:" + ip, REVIEW_LIMIT_PER_HOUR, 60 * 60 * 1000)) {
        rm(req.file);
        return res.status(429).json({
          success: false,
          message: "You have sent a few reviews already. Please try again later.",
        });
      }

      const name   = clean(req.body.name, 60);
      const review = clean(req.body.review, 1200);
      /* ⚠️ Pehle yahan seedha clamp tha:
             Math.min(5, Math.max(1, Number(rating) || 0))
         Us se `0` chup-chaap `1` ban jaata tha — yaani jisne
         star chuna hi nahi, uska review 1-star ka ban jaata.
         Isliye pehle JAANCHO, phir maano. */
      const ratingRaw = Number(req.body.rating);
      const rating = Number.isInteger(ratingRaw) && ratingRaw >= 1 && ratingRaw <= 5
        ? ratingRaw
        : 0;

      if (name.length < 2) {
        rm(req.file);
        return res.status(400).json({ success: false, message: "Please tell us your name." });
      }
      if (review.length < 10) {
        rm(req.file);
        return res.status(400).json({ success: false, message: "Please write a little more about your experience." });
      }
      if (!rating) {
        rm(req.file);
        return res.status(400).json({
          success: false,
          message: "Please pick a star rating between 1 and 5.",
        });
      }

      /* Event — bheja gaya slug SACH MEIN maujood hai? Body par
         bharosa nahi: koi bhi kuch bhi bhej sakta hai. */
      let eventSlug = "", eventTitle = "";
      const wanted = clean(req.body.eventSlug, 120);
      if (wanted) {
        const ev = await Event.findOne({ slug: wanted }).select("title slug").lean();
        if (ev) { eventSlug = ev.slug; eventTitle = ev.title; }
      }

      /* ── Duplicate rok ──
         Wahi naam + wahi event, pichhle 24 ghante mein. Do baar
         submit dabane par ya form dobara bharne par do entry na
         bane — admin ko wahi cheez do baar dekhni padti. */
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const already = await Review.findOne({
        source: "public",
        name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"),
        eventSlug,
        createdAt: { $gte: since },
      }).select("_id").lean();

      if (already) {
        rm(req.file);
        /* 200 isliye ki banda ko "galti" na lage — uska review
           hamare paas pehle se hai, bas dobara nahi lena. */
        return res.json({
          success: true,
          duplicate: true,
          message: "We already have your review — thank you! It is waiting to be approved.",
        });
      }

      /* ── Photo (optional) ── */
      let imageUrl = "";
      if (req.file) {
        const buf = fs.readFileSync(req.file.path);

        if (!looksLikeImage(buf)) {
          rm(req.file);
          return res.status(400).json({
            success: false,
            message: "That file does not look like a photo. Please upload a JPG, PNG or WEBP.",
          });
        }

        try {
          const up = await imagekit.upload({
            file: buf,
            fileName: `review_public_${Date.now()}${path.extname(req.file.originalname || ".jpg").slice(0, 6)}`,
            folder: "/valleyrun/reviews",
          });
          imageUrl = up.url || "";
        } catch (e) {
          /* ⚠️ Photo na chadh paane se review nahi rukna chahiye.
             Banda likh chuka hai; uska likha phenk dena sabse
             bura hoga. Review bina photo ke chala jaata hai. */
          console.error("review photo upload fail:", e.message);
        }
        rm(req.file);
      }

      /* ⚠️ status, active, source — teenon YAHAN set hote hain,
         body se kabhi nahi. Warna koi bhi `status: "approved"`
         bhej kar seedha website par aa jaata. */
      const doc = await Review.create({
        name,
        review,
        rating,
        imageUrl,
        eventSlug,
        eventTitle,
        consent: req.body.consent === "true" || req.body.consent === true,
        status: "pending",
        active: false,
        source: "public",
        submitIp: A.clip(ip, 60),
      });

      res.status(201).json({
        success: true,
        message: "Thank you! Your review has been sent for approval.",
        id: String(doc._id),
      });
    } catch (err) {
      rm(req.file);
      console.error("review submit error:", err);
      res.status(500).json({ success: false, message: "We could not save your review. Please try again." });
    }
  });
});

module.exports = router;
