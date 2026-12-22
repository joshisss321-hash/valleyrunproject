// const express = require("express");
// const Event = require("../models/Event");

// const router = express.Router();

// /* ===============================
//    GET ALL EVENTS (PUBLIC)
// ================================ */
// router.get("/", async (req, res) => {
//   try {
//     const events = await Event.find().sort({ createdAt: -1 });
//     res.json({ success: true, events });
//   } catch (err) {
//     res.status(500).json({ success: false, message: "Failed to load events" });
//   }
// });

// /* ===============================
//    GET SINGLE EVENT BY SLUG
// ================================ */
// router.get("/:slug", async (req, res) => {
//   try {
//     const event = await Event.findOne({ slug: req.params.slug });
//     if (!event) {
//       return res.status(404).json({ success: false, message: "Event not found" });
//     }
//     res.json({ success: true, event });
//   } catch (err) {
//     res.status(500).json({ success: false, message: "Server error" });
//   }
// });

// module.exports = router;
const express = require("express");
const Event = require("../models/Event");
const { withPricing } = require("../utils/pricing");
const { publicPackages } = require("../utils/eventPackages");

const router = express.Router();

/* ===============================
   GET ALL EVENTS (PUBLIC)
================================ */
router.get("/", async (req, res) => {
  try {

    // 🔥 Only active events
    const events = await Event.find({ active: true }).lean();

    /* ── Kram ──
       Jin par number daala gaya hai wo pehle, chhote se bade.
       Jin par nahi daala (0) wo uske baad, purane tareeke se —
       jo baad mein bana wo upar.

       Mongo ke sort se ye nahi hota: wahan 0 sabse pehle aata,
       yaani number daalte hi wo event sabse NEECHE chala jaata —
       bilkul ulta. Isliye yahan JS mein. List chhoti hai (16
       events), to ismein kuch kharcha bhi nahi. */
    events.sort((a, b) => {
      const ao = a.displayOrder > 0 ? a.displayOrder : Infinity;
      const bo = b.displayOrder > 0 ? b.displayOrder : Infinity;
      if (ao !== bo) return ao - bo;
      return new Date(b.createdAt) - new Date(a.createdAt);
    });

    /* `price` par abhi wala daam — early bird khatam ho gaya to nayi keemat.
       Isse har page apne aap sahi daam dikhata hai, alag se hisaab nahi. */
    const rows = events.map(withPricing);

    /* Homepage ke card par dono package dikhane hote hain, isliye
       packages yahan bhi. Har event ke liye ek alag call karna padta
       to homepage par 6-8 extra request chali jaatin.

       Flag band ho ya event par kit na ho to ye khali array hai aur
       card bilkul aaj jaisa dikhta hai. Kisi ek event par dikkat aaye
       to sirf uske packages khali jaate hain — poori list nahi
       girti, kyunki homepage sabse zyada khulne wala page hai. */
    for (const ev of rows) {
      try {
        ev.packages = await publicPackages(ev);
      } catch (err) {
        console.error(`⚠️ publicPackages fail (${ev.slug}):`, err.message);
        ev.packages = [];
      }
    }

    res.json({ success: true, events: rows });

  } catch (err) {
    res.status(500).json({ success: false, message: "Failed to load events" });
  }
});

/* ===============================
   GET SINGLE EVENT BY SLUG
================================ */
router.get("/:slug", async (req, res) => {
  try {
    const event = await Event.findOne({ slug: req.params.slug }).lean();

    if (!event) {
      return res.status(404).json({ success: false, message: "Event not found" });
    }

    /* Packages alag se — `event.packages` mein andar ki ginti aur
       band ki hui sizes bhi padi hain, wo bahar nahi jaani chahiye.
       `publicPackages` sirf wahi bhejta hai jo dikhane layak hai.

       Flag band ho ya event par kuch set na ho to ye khali list
       hoti hai, aur frontend package wala hissa dikhata hi nahi —
       yaani page aaj jaisa. */
    let packages = [];
    try {
      packages = await publicPackages(event);
    } catch (err) {
      /* Packages na mile to event page phir bhi khulna chahiye.
         Registration Medal Only par chalti rahegi — jo aaj ka
         behaviour hai. */
      console.error("⚠️ publicPackages fail:", err.message);
    }

    res.json({ success: true, event: withPricing(event), packages });

  } catch (err) {
    res.status(500).json({ success: false, message: "Server error" });
  }
});

module.exports = router;