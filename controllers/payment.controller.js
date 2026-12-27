const Razorpay = require("razorpay");
const crypto = require("crypto");
const Registration = require("../models/Registration");
const Event = require("../models/Event");
const User = require("../models/User");
const sendEmail = require("../utils/sendEmail");
const loyalty = require("../utils/loyalty");
const { resolveDiscount, encodePromo, decodePromo } = require("../utils/referral");
const { completeRegistration } = require("../utils/completeRegistration");
const { safeUrl } = require("../utils/safeUrl");
const OrderKit = require("../models/OrderKit");
const {
  findDuplicateRegistration,
  duplicateMessage,
} = require("../utils/duplicateRegistration");

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

/* ── Marketing attribution ko order ke saath baandhna ───────────
   Razorpay ke notes mein kyun nahi? Wahan sirf 15 key allowed hain
   aur hum pehle se 13 use kar rahe hain — isi wajah se coupon ki
   teen cheezein `promo` mein pack ki hui hain. Ek aur cheez
   thoosna us nazuk hisaab ko tod sakta tha. Isliye apni collection,
   order id se judi.

   ⚠️ Ye function kabhi throw nahi karta aur iska intezaar bhi nahi
   kiya jaata. Order ban chuka hota hai jab ye chalta hai.          */
const saveOrderAttribution = async ({ orderId, token, event, payable }) => {
  try {
    const A = require("../utils/attribution");
    if (!A.isEnabled()) return;

    const data = A.verifyToken(token);
    if (!data || !data.firstTouchSource) return;

    const OrderAttribution = require("../models/OrderAttribution");

    /* ── Influencer ko YAHAN dobara jaanchte hain, ABHI ke record se ──

       Token mein jo likha tha wo CLICK ke waqt ka sach hai, aur
       click aur payment ke beech 30 din tak ka faasla ho sakta hai.
       Us beech mein:
         • influencer band kiya ja sakta hai — to use naya credit
           nahi milna chahiye (uska purana hisaab waise ka waisa
           rehta hai),
         • uske events badle ja sakte hain — nikala gaya event
           credit na de, aur naya joda gaya event de.

       Pehle yahan token ka purana snapshot use hota tha, jisse
       dono galtiyan ho sakti thi. Ab database se abhi ka sach. */
    let eventOk = false;

    if (data.influencerId) {
      const Influencer = require("../models/Influencer");
      const live = await Influencer.findById(data.influencerId)
        .select("isActive eventIds")
        .lean();

      eventOk = Boolean(
        live &&
        live.isActive &&
        (live.eventIds || []).some((id) => String(id) === String(event._id))
      );
    }

    /* ⚠️ Iska intezaar karna ZAROORI hai.
       Pehle ye fire-and-forget tha aur test mein pakda gaya: UPI se
       turant payment karne par verify-payment is write se pehle
       pahunch jaata tha, aur registration bina attribution ke ban
       jaati thi. Order to ban hi chuka hai; ek chhote upsert ka
       intezaar karne mein kuch nahi jaata. */
    await OrderAttribution.updateOne(
      { orderId },
      {
        $set: {
          orderId,
          influencer: eventOk ? data.influencerId : null,
          code:       eventOk ? (data.code || "") : "",
          event:      event._id,
          eventSlug:  event.slug || "",
          source:     data.source   || "",
          medium:     data.medium   || "",
          campaign:   data.campaign || "",
          content:    data.content  || "",
          term:       data.term     || "",
          firstTouchSource:   data.firstTouchSource   || "",
          firstTouchMedium:   data.firstTouchMedium   || "",
          firstTouchCampaign: data.firstTouchCampaign || "",
          lastTouchSource:    data.lastTouchSource    || "",
          lastTouchMedium:    data.lastTouchMedium    || "",
          lastTouchCampaign:  data.lastTouchCampaign  || "",
          payable:    Number(payable) || 0,
        },
      },
      { upsert: true }
    );
  } catch (err) {
    /* Attribution ki koi bhi gadbad order ko nahi rok sakti —
       isiliye yahan sirf log, aur caller aage badh jaata hai. */
    console.error("attribution save:", err.message);
  }
};

/* ===============================
   CREATE ORDER
   ✅ FIX: notes mein poora form data
   Webhook yahan se data uthayega
================================ */
const createOrder = async (req, res) => {
  try {
    const {
      amount, eventSlug,
      name, email, phone,
      address1, address2, landmark,
      city, state, pincode,
      category, source,
      couponCode,
    } = req.body;

    /* 🔒 Price SERVER se aati hai.
       Pehle client ka bheja hua `amount` seedha Razorpay ko jaata tha —
       yaani koi bhi ₹1 ka order bana sakta tha. Ab Event.price hi
       authority hai; client amount sirf tab use hota hai jab event
       na mile (aur us case mein registration waise bhi nahi banti). */
    const event = eventSlug ? await Event.findOne({ slug: eventSlug }) : null;

    /* Deadline ke baad naya order nahi banega.
       Pehle sirf cards "band" dikhte the — jiska register page pehle se
       khula tha, wo deadline ke baad bhi pay kar sakta tha.
       Sirf NAYA order roka jaata hai: jisne deadline se pehle order bana
       liya aur thodi der baad pay kiya, uska verify waise hi chalega
       (paisa kat chuka hai, use rokna galat hoga). */
    if (event) {
      const deadline = event.registrationDeadline ? new Date(event.registrationDeadline) : null;
      const closed =
        event.isRegistrationOpen === false ||
        event.isPrevious === true ||
        (deadline && !isNaN(deadline.getTime()) && Date.now() > deadline.getTime());

      if (closed) {
        return res.status(400).json({
          success: false,
          code:    "REGISTRATION_CLOSED",
          message: "Registration for this event has closed.",
        });
      }

      /* Ek email / ek number se is event ki registration pehle se hai?
         To order banao hi mat. Warna paisa kat jaata tha aur entry
         {user, event} ke unique index par ruk jaati thi — yaani runner
         ka paisa gaya aur registration bani bhi nahi. */
      const duplicate = await findDuplicateRegistration({
        email,
        phone,
        eventId: event._id,
      });

      if (duplicate) {
        console.log(`⛔ Duplicate roki gayi (${duplicate.field}): ${email} | ${event.slug}`);
        return res.status(409).json({
          success: false,
          code:    "ALREADY_REGISTERED",
          field:   duplicate.field,
          message: duplicateMessage(duplicate.field, event.title),
        });
      }
    }

    /* ── Package chuna gaya hai? ──────────────────────────────
       Kuch na bheja ho to ye poora block chhoot jaata hai aur neeche
       wala hisaab bilkul waise chalta hai jaise aaj tak chal raha
       hai. Medal Only ka raasta isse bilkul nahi badla.

       Flag band ho to resolveSelection khud mana kar deta hai. */
    const pkgs = require("../utils/eventPackages");
    const wantsPackage =
      event && req.body.packageId && req.body.packageId !== pkgs.MEDAL_ONLY;

    let selection = null;

    if (wantsPackage) {
      /* Bhooli hui rok pehle saaf — cron nahi hai, safai yahin hoti
         hai jahan kaam ho raha hai */
      await pkgs.sweepHolds().catch(() => {});

      selection = await pkgs.resolveSelection({
        event,
        packageId:  req.body.packageId,
        tshirtSize: req.body.tshirtSize,
        /* Na bheja gaya ho to undefined hi jaane do — resolveSelection
           tab pehla design chun leta hai. Khali string "" ek ASLI
           design ki id hai (pehla wala), isliye dono alag hain. */
        designId:   req.body.designId,
      });

      if (!selection.ok) {
        return res.status(400).json({
          success: false,
          code:    selection.code,
          message: selection.message,
        });
      }
    }

    /* Early bird khatam ho chuka ho to nayi keemat hi lagegi.
       Ye hisaab server par hota hai — page par purana daam khula pada ho
       to bhi charge wahi hoga jo abhi sach mein hai. */
    const { effectivePrice } = require("../utils/pricing");
    const serverPrice = event ? effectivePrice(event) : 0;
    const clientPrice = Number(amount) || 0;

    // Event ki price set ho to wahi chalti hai. Agar kisi purane event ka
    // price 0/missing ho to purane behaviour par gir jaate hain (client amount)
    // — warna us event ki registration hi band ho jaati.
    let originalAmount = serverPrice > 0 ? serverPrice : clientPrice;

    /* Package chuna hai to uska bundle daam hi chalega. Client ne jo
       bheja wo yahan bhi dekha tak nahi jaata. */
    if (selection && !selection.isMedalOnly) originalAmount = selection.price;

    if (!selection && serverPrice > 0 && clientPrice > 0 && serverPrice !== clientPrice) {
      console.warn(
        `⚠️ Price mismatch for ${eventSlug}: client bheja ₹${clientPrice}, server ₹${serverPrice}. Server wali li gayi.`
      );
    }

    if (!originalAmount || originalAmount < 1) {
      return res.status(400).json({
        success: false,
        message: "Amount missing",
      });
    }

    /* ── Coupon / referral ── */
    let payable       = originalAmount;
    let appliedCoupon = "";
    let discount      = 0;
    let referrerId    = "";

    let loyaltyPercent = 0;   // 0 = loyalty coupon nahi tha

    if (couponCode && String(couponCode).trim()) {
      /* Bina paise ke padi purani rok pehle chhod do — warna user
         ka apna coupon uske hi adhoore checkout ki wajah se atka
         dikhta hai. */
      await loyalty.sweepReservations().catch(() => {});

      /* ── 1. Pehle dekho: loyalty coupon hai kya? ──

         ⚠️ Loyalty coupon POORE package par lagta hai, sirf medal
         ke hisse par nahi — baaki coupons ke ulta.

         Wajah: ye lautne wale runner ka inaam hai, aur uska
         pura matlab hi T-shirt package par zyada chhoot (16%)
         dena hai. Medal-part wala niyam referral/manual coupons
         par jyon ka tyon hai; unka behaviour ek ratti nahi badla. */
      /* ⚠️ Maalik ki pehchaan SIRF login se.

         Email se milate to koi bhi doosre ki email type karke
         uska coupon kha jaata. `req.user` tabhi bharta hai jab
         asli token aaya ho. */
      const lq = await loyalty.quote({
        code:      couponCode,
        userId:    req.user?._id,
        email,
        eventSlug,
        amount:    originalAmount,                 // poora package
        hasTshirt: !!(selection && !selection.isMedalOnly),
      });

      if (lq.ok) {
        discount       = lq.discount;
        appliedCoupon  = lq.code;
        loyaltyPercent = lq.percent;
        payable        = originalAmount - discount;
      } else if (!lq.notLoyalty) {
        /* Loyalty coupon tha par chal nahi saka — saaf wajah bhejo.
           Login hi nahi hai to alag code, taaki frontend "sign in"
           ka raasta dikha sake, sirf "invalid" na likhe. */
        if (!req.user) {
          return res.status(401).json({
            success: false,
            code: "LOGIN_REQUIRED",
            message: "Please sign in with the account that received this coupon.",
          });
        }
        return res.status(400).json({ success: false, message: lq.message });
      } else {
        /* ── 2. Purana raasta — referral / manual coupon ──
           Ek line bhi nahi badli. */
        const couponBase = selection && !selection.isMedalOnly
          ? selection.medalPart
          : originalAmount;

        const result = await resolveDiscount({
          code:   couponCode,
          email,
          amount: couponBase,
          eventSlug,
        });

        if (!result.ok) {
          return res.status(400).json({ success: false, message: result.message });
        }

        discount      = Math.min(result.discount, Math.max(0, originalAmount - 1));
        appliedCoupon = result.couponCode;
        referrerId    = result.referrerId ? String(result.referrerId) : "";
        payable       = originalAmount - discount;
      }
    }

    /* ── Size rok lo, order banane se PEHLE ──────────────────
       Pehle rok, phir order. Ulta karte to do log aakhri size par
       dono ka Razorpay order ban jaata aur dono paise de dete —
       phir ek ko wapas karna padta. */
    let heldSize = null;

    if (selection && !selection.isMedalOnly && selection.tshirtSize) {
      const h = await pkgs.holdSize({
        eventId:   event._id,
        packageId: selection.packageId,
        designId:  selection.designId,
        label:     selection.tshirtSize,
      });
      if (!h.ok) {
        return res.status(409).json({
          success: false,
          code:    "SIZE_OUT_OF_STOCK",
          message: h.reason,
        });
      }
      heldSize = selection.tshirtSize;
    }

    /* Yahan se aage kuch bhi toote to rok chhodni hai, warna wo size
       20 minute tak bekaar block padi rahegi */
    /* Loyalty coupon ki rok bhi chhodni hai — warna user ka apna
       coupon uske hi adhoore checkout mein 20 minute atka rehta
       hai aur wo dobara koshish nahi kar paata. */
    const unholdCoupon = async (orderId) => {
      if (!loyaltyPercent || !appliedCoupon) return;
      await loyalty.release({ code: appliedCoupon, orderId }).catch(() => {});
    };

    const unhold = async () => {
      if (!heldSize) return;
      await pkgs.releaseSize({
        eventId:   event._id,
        packageId: selection.packageId,
        designId:  selection.designId,
        label:     heldSize,
      }).catch(() => {});
    };

    let order;
    try {
    order = await razorpay.orders.create({
      // Razorpay poore paise (integer) maangta hai
      amount:   Math.round(payable * 100),
      currency: "INR",
      receipt:  `receipt_${Date.now()}`,
      // ✅ NOTES — webhook yahan se data uthayega agar user back press kare.
      //    Razorpay max 15 notes deta hai, isliye coupon ki teeno cheezein
      //    `promo` mein pack ki hui hain.
      notes: {
        eventSlug: eventSlug || "",
        name:      name      || "",
        email:     email     || "",
        phone:     phone     || "",
        address1:  address1  || "",
        address2:  address2  || "",
        landmark:  landmark  || "",
        city:      city      || "",
        state:     state     || "",
        pincode:   pincode   || "",
        category:  category  || "General",
        source:    source    || "",
        promo:     encodePromo({ couponCode: appliedCoupon, discount, referrerId, loyaltyPercent }),

        /* Sirf Razorpay ke dashboard mein aankh se dekhne ke liye.
           Code ise KABHI nahi padhta — package aur size ka sach
           OrderKit hai. Do jagah se sach uthana hi wo tareeka hai
           jisse dono alag ho jaate hain.
           (Notes ki hadd 15 hai; ye 14waan.) */
        ...(selection && !selection.isMedalOnly
          ? { kit: [selection.packageId, selection.designId || "-", selection.tshirtSize || "-"].join("|") }
          : {}),
      },
    });
    } catch (err) {
      await unhold();
      throw err;
    }

    /* ── Loyalty coupon par ROK ──────────────────────────────
       Razorpay order ban chuka hai, ab coupon rok lo.

       ⚠️ Rok ek atomic update hai: do checkout ek saath shuru hon
       to ek hi jeetega. Jo haara, uska Razorpay order bana to hai
       par use saaf mana kar dete hain — paisa katne se pehle.

       Coupon "use hua" abhi bhi nahi ginta. Wo tabhi hota hai jab
       payment verify ho jaye (completeRegistration → markCouponUsed). */
    if (loyaltyPercent && appliedCoupon) {
      const held = await loyalty.reserve({
        code:    appliedCoupon,
        userId:  req.user._id,
        orderId: order.id,
      });

      if (!held.ok) {
        await unhold();
        return res.status(409).json({
          success: false,
          code: "COUPON_IN_USE",
          message: held.message,
        });
      }
    }

    /* ── Package ka parcha ──────────────────────────────────
       Yahi wo file hai jise verify aur webhook DONO padhenge.
       Isiliye webhook ki file chhune ki zaroorat nahi padti.

       Ye na bane to banda kit ka paisa de dega aur size kahin darj
       nahi hoga — isliye yahan fail hone par saaf mana karte hain.
       Client success ke bina Razorpay ka modal kholta hi nahi, to
       uska paisa nahi katega. */
    if (selection && !selection.isMedalOnly) {
      try {
        await OrderKit.create({
          orderId:      order.id,
          event:        event._id,
          eventSlug:    event.slug,
          email:        String(email || "").toLowerCase().trim(),
          packageId:    selection.packageId,
          packageLabel: selection.label,
          packageKind:  selection.kind,
          designId:     selection.designId   || "",
          designName:   selection.designName || "",
          tshirtSize:   selection.tshirtSize || "",   
          packagePrice: selection.price,
          medalPart:    selection.medalPart,
          discount,
          payable,
          couponCode:   appliedCoupon,
          status:       heldSize ? "held" : "none",
          heldAt:       heldSize ? new Date() : null,
        });
      } catch (err) {
        console.error("❌ OrderKit save fail:", err.message);
        await unhold();
        await unholdCoupon(order.id);
        return res.status(500).json({
          success: false,
          message: "Could not start the payment. Please try again.",
        });
      }
    }

    /* ── Marketing attribution ──────────────────────────────────
       Client ne ek signed token bheja hai jo humne hi banaya tha.
       Usme influencer ki id hai — par client ne wo id nahi bheji,
       aur token ka ek akshar badla to signature fail ho jaata hai.
       Isiliye koi apne aap ko kisi influencer ka laaya hua nahi
       bata sakta.

       ⚠️ Poora block try/catch mein hai aur order ke BAAD chalta
       hai. Order ban chuka hai; ginti ki koi gadbad use nahi rok
       sakti.                                                       */
    await saveOrderAttribution({
      orderId: order.id,
      token:   req.body.attributionToken,
      event,
      payable,
    });

    return res.json({
      success: true,
      order,
      originalAmount,
      discount,
      payable,
      couponApplied: appliedCoupon,
    });

  } catch (err) {
    console.error("Create Order Error:", err);
    return res.status(500).json({
      success: false,
      message: "Order creation failed",
    });
  }
};

/* ===============================
   VERIFY PAYMENT
================================ */
const verifyPayment = async (req, res) => {
  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      eventSlug,
      name,
      email,
      phone,
      address1,
      address2,
      landmark,
      city,
      state,
      pincode,
      category,
      source,
    } = req.body;

    // 🔐 Signature verify
    const body = razorpay_order_id + "|" + razorpay_payment_id;

    const expectedSignature = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(body)
      .digest("hex");

    if (expectedSignature !== razorpay_signature) {
      return res.status(400).json({
        success: false,
        message: "Signature mismatch",
      });
    }

    const safeCategory = category || "General";

    // Find event
    const event = await Event.findOne({ slug: eventSlug });
    if (!event) {
      return res.status(404).json({
        success: false,
        message: "Event not found",
      });
    }

    // Create or update user
    let user = await User.findOne({ email });

    if (!user) {
      user = await User.create({
        name, email, phone,
        address1, address2, landmark,
        city, state, pincode, source,
        joinedEvents: [{ eventId: event._id, eventSlug }],
      });
    } else {
      user.name     = name;
      user.phone    = phone;
      user.address1 = address1;
      user.address2 = address2;
      user.landmark = landmark;
      user.city     = city;
      user.state    = state;
      user.pincode  = pincode;
      user.source   = source;

      if (!user.joinedEvents.some((e) => e.eventSlug === eventSlug)) {
        user.joinedEvents.push({ eventId: event._id, eventSlug });
      }
      await user.save();
    }

    /* ── Coupon / referral info Razorpay order ke notes se ──
       Client par bharosa nahi — jo order banate waqt tay hua tha
       wahi authority hai (webhook bhi yahi padhta hai). */
    let promo = { couponCode: "", discountAmount: 0, referrerId: null };

    // ⚡ Coupon lagaya hi nahi to Razorpay ko call karne ki zaroorat nahi —
    //    zyadatar payments bina extra network hop ke nikal jaate hain.
    if (req.body.couponCode && String(req.body.couponCode).trim()) {
      try {
        const rzpOrder = await razorpay.orders.fetch(razorpay_order_id);
        promo = decodePromo(rzpOrder?.notes?.promo);
      } catch (err) {
        console.error("⚠️ Order notes fetch fail:", err.message);

        // Fallback: client ka bheja code server-side dobara resolve karo
        const result = await resolveDiscount({
          code:   req.body.couponCode,
          email,
          amount: Number(event.price) || 0,
          eventSlug,
        });
        if (result.ok) {
          promo = {
            couponCode:     result.couponCode,
            discountAmount: result.discount,
            referrerId:     result.referrerId || null,
          };
        }
      }
    }

    const amountPaid = Math.max(0, (Number(event.price) || 0) - promo.discountAmount);

    const { registration } = await completeRegistration({
      user,
      event,
      paymentId:      razorpay_payment_id,
      orderId:        razorpay_order_id,
      category:       safeCategory,
      amountPaid,
      couponCode:     promo.couponCode,
      discountAmount: promo.discountAmount,
      loyaltyPercent: promo.loyaltyPercent,
      referrerId:     promo.referrerId,
    });

    // ✅ Response turant bhejo
    res.json({
      success:   true,
      message:   "Payment verified successfully",
      bibNumber: registration?.bibNumber || "",
    });

    /* ── Confirmation email ─────────────────────────────────
       Yahan se hatayi gayi hai. Pehle poora HTML yahan likha tha
       aur uski ek doosri copy routes/webhook.js mein thi — do
       jagah ek hi email, jo hamesha alag ho jaati thi. T-shirt
       ki line ek mein judi aur doosri mein reh gayi, yahi uska
       sabse taaza saboot hai.

       Ab `completeRegistration` bhejta hai (utils/emailTemplates/
       registrationConfirmed.js se), jise verify-payment aur
       webhook DONO call karte hain. Isliye package aur size ki
       jaankari dono raaston par ek jaisi jaati hai, aur webhook
       ki file chhuni nahi padti.                                */

  } catch (err) {
    console.error("Verify Payment Error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};

module.exports = { createOrder, verifyPayment };