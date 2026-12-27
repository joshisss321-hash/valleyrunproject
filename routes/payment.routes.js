const express = require("express");
const router = express.Router();

const {
  createOrder,
  verifyPayment,
} = require("../controllers/payment.controller");

const { optionalUser } = require("../middleware/userAuth");

/* 🔹 Create Razorpay order

   `optionalUser` — login ZAROORI nahi hai. Guest registration
   bilkul pehle jaise chalti hai: token na ho to `req.user` khali
   rehta hai aur aage sab waise ka waisa.

   Token hone par hi `req.user` bharta hai, aur SIRF loyalty coupon
   ke liye use hota hai. Wo coupon kisi ek khaate ka hota hai, aur
   bina login ke koi bhi doosre ki email daal kar use kar leta —
   email badalna aasan hai, login nahi. */
router.post("/create-order", optionalUser, createOrder);

// 🔹 Verify payment (THIS WAS MISSING / WRONG)
router.post("/verify-payment", verifyPayment);

module.exports = router;
