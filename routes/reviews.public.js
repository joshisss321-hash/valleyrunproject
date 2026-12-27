const express = require("express");
const router  = express.Router();
const Review  = require("../models/Review");

// GET /api/reviews — public
router.get("/reviews", async (req, res) => {
  try {
    /* ⚠️ `Review.publicFilter()` — shart model mein ek hi jagah
       likhi hai, taaki homepage aur koi bhi aage banne wala
       consumer alag-alag hisaab na lagaye.

       Wo pending/rejected chhodti hai aur bina ijazat wale public
       reviews bhi. Purane reviews (jinme ye field hai hi nahi)
       waise ke waise dikhte rehte hain — detail model mein. */
    const reviews = await Review.find(Review.publicFilter())
      .select("-submitIp -moderationNote")
      .sort({ createdAt: -1 });

    res.json({ success: true, reviews });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;