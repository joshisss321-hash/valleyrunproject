const mongoose = require("mongoose");

const eventSchema = new mongoose.Schema(
  {
    title:       { type: String },
    slug:        { type: String, unique: true },
    description: { type: String, default: "" },
    dates:       { type: String, default: "" },
    price:       { type: Number, default: 349 },

    /* Purana/original daam. Sirf tab dikhta hai jab price se zyada ho —
       warna koi kata hua daam nahi dikhega (jhoothi chhoot nahi). */
    mrp:         { type: Number, default: null },

    /* ── ⏫ EARLY BIRD — daam apne aap badhega ──────────────
       priceIncreaseAt: early bird kab tak (us waqt ke baad daam badhta hai)
       priceAfter:      uske baad ka daam (price se zyada hona chahiye)
       Dono khaali chhod dijiye to daam kabhi nahi badlega. */
    priceIncreaseAt: { type: Date,   default: null },
    priceAfter:      { type: Number, default: null },

    // ── Dates ───────────────────────────────────────────────
    registrationDeadline: { type: Date, default: null }, // registration band hone ki date
    submissionDeadline:   { type: Date, default: null }, // activity submit karne ki last date (event end)

    // ── Images ──────────────────────────────────────────────
    heroImage:      { type: String, default: "" },
    coverImage:     { type: String, default: "" },
    medalImage:     { type: String, default: "" },
    medalImageBack: { type: String, default: "" },
    image:          { type: String, default: "" },

    gallery: { type: [String], default: [] },

    // ── Categories ──────────────────────────────────────────
    categories: { type: [String], default: ["5km", "10km", "21km"] },

    /* ══ Registration packages ══════════════════════════════
       Medal Only is NOT in this array. It is always there, built
       from the event's own price — exactly as registration has
       always worked. Isliye kisi purane event ko chhedna nahi
       padta aur na koi migration chahiye: khali array = aaj jaisa.

       Yahan sirf EXTRA packages aate hain (abhi T-shirt; aage
       trophy, ya kuch aur). Array isliye, boolean nahi — warna
       agli baar poora code dobara likhna padta.

       Daam poora bundle ka hai, medal ke upar "+itna" nahi. Admin
       jo likhta hai wahi charge hota hai; early-bird badalne par
       kit ka daam apne aap nahi hilta.                            */
    packages: {
      type: [{
        _id: false,
        id:   { type: String, required: true },   // "medal-tshirt"
        kind: { type: String, default: "medal_tshirt" },

        label:       { type: String, default: "" },
        badge:       { type: String, default: "" },   // "PREMIUM RACE KIT"
        description: { type: String, default: "" },

        /* Poora bundle daam. 0 ya khali = kabhi nahi bikega */
        price: { type: Number, default: 0, min: 0 },

        /* Kaat kar dikhane wala reference daam (MRP).
         *
         * Khali = kuch nahi dikhega, aur yahi default hai. Ye
         * jaan-boojh kar khali rakha gaya hai: kaata hua daam
         * tabhi dikhna chahiye jab wo SACH MEIN kabhi liya gaya ho
         * ya supplier ka asli MRP ho. Mann se number daal kar
         * "SAVE ₹300" likhna India mein misleading pricing hai, aur
         * bharosa ek baar tootta hai to wapas nahi aata.
         *
         * Bachat yahan likhi nahi jaati — wo price se khud gini
         * jaati hai, taaki do number kabhi aapas mein na ladein. */
        compareAtPrice: { type: Number, default: 0, min: 0 },

        isActive:  { type: Boolean, default: false },
        sortOrder: { type: Number,  default: 0 },

        /* Size chunna zaroori hai? T-shirt ke liye haan. */
        requiresSize: { type: Boolean, default: false },

        /* Saaman ki jaankari — sab admin bharta hai. Jo nahi bhara,
           wo page par dikhta hi nahi. Hum fabric/GSM apne mann se
           nahi likhte: wo jhooth hoga aur wapsi ka jhagda banega. */
        product: {
          title:          { type: String, default: "" },
          description:    { type: String, default: "" },
          fabric:         { type: String, default: "" },
          care:           { type: String, default: "" },
          colours:        { type: [String], default: [] },
          sizeChartImage: { type: String, default: "" },

          images: {
            type: [{
              _id:  false,
              url:  { type: String, default: "" },
              alt:  { type: String, default: "" },
              view: { type: String, default: "gallery" },   // front | back | gallery
            }],
            default: [],
          },
        },

        /* ── Aur designs ──
           Upar wala `product` PEHLA design hai — wahi jo pehle se
           bhara hua hai. Ye array usse AAGE ke designs rakhta hai.

           Pehle design ko is array mein na daalne ki wajah: uske
           stock rows (KitSize) mein `designId` khali hai. Agar use
           yahan shift karte to har row ki designId badalni padti —
           yaani live stock par migration. Khali designId ko hi
           "design 1" maan lena usse kahin surakshit hai.

           Har design ka apna stock hai: 20 black M aur 15 gold M
           alag kapde hain, ek ginti mein nahi aa sakte. */
        designs: {
          type: [{
            _id: false,
            id:   { type: String, required: true },   // slug, package ke andar unique
            name: { type: String, default: "" },
            description: { type: String, default: "" },

            images: {
              type: [{
                _id:  false,
                url:  { type: String, default: "" },
                alt:  { type: String, default: "" },
                view: { type: String, default: "gallery" },
              }],
              default: [],
            },

            isActive:  { type: Boolean, default: false },
            sortOrder: { type: Number,  default: 0 },
          }],
          default: [],
        },
      }],
      default: [],
    },

    /* Medal Only band bhi ki ja sakti hai (jaise kisi event mein sirf
       kit bechni ho). Default true — yaani aaj jaisa. Dono band nahi
       ho sakte; wo jaanch utils/eventPackages.js mein hai. */
    medalOnlyEnabled: { type: Boolean, default: true },

    /* ── Challenge kis tarah ka hai ──
       "distance" = purana wala: ek baar doori poori karo, proof bhejo.
       "streak"   = roz ki aadat: window mein itne din activity karo.

       Default "distance" hai, isliye saare purane events jaise the waise
       hi rehte hain — na koi migration, na koi behaviour badla. */
    challengeType: { type: String, enum: ["distance", "streak"], default: "distance" },

    /* Streak ke options — user inme se ek chunta hai.
       Ye seedha `categories` ki jagah lete hain, isliye registration,
       payment aur coupon ka raasta bilkul wahi rehta hai. */
    streakOptions: {
      type: [{
        _id:        false,
        label:      { type: String, required: true },  // "21 of 24"
        goalDays:   { type: Number, required: true },  // 21
        windowDays: { type: Number, required: true },  // 24
      }],
      default: [],
    },

    streakMinMinutes:  { type: Number,  default: 30 },
    streakSports:      { type: [String], default: ["Run", "Walk", "Ride", "Hike"] },
    streakOutdoorOnly: { type: Boolean, default: true },
    streakSource:      { type: String, enum: ["strava", "manual", "both"], default: "both" },

    // ── Status flags ────────────────────────────────────────
    active:             { type: Boolean, default: true },
    isPrevious:         { type: Boolean, default: false },
    isRegistrationOpen: { type: Boolean, default: true },
    isFeatured:         { type: Boolean, default: false },

    /* ── Site par kaunsa event upar ──
       Chhota number pehle. Khali/0 wale sab barabar hain, aur unke
       beech purana tareeka hi chalta hai (jo baad mein bana wo upar).

       Default 0 jaan-boojh kar: isse aaj ke saare events ka kram
       bilkul waisa ka waisa rehta hai. Admin sirf un events par
       number daale jinhe wo khaaskar upar ya neeche chahta hai. */
    displayOrder:       { type: Number,  default: 0 },

    // ── Extra ────────────────────────────────────────────────
    /* Is event ka apna WhatsApp GROUP link (site-wide channel se alag).
       Bhara ho to registration email aur success page dono par button
       dikhta hai; khaali chhod dijiye to kahin kuch nahi dikhta. */
    whatsappLink:    { type: String, default: "" },
    offerBadge:      { type: String, default: "" },
    socialProofText: { type: String, default: "" },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Event", eventSchema);
