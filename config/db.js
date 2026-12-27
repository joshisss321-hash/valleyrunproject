const mongoose = require("mongoose");

module.exports = async () => {
  try {
    // Support both spellings — production uses MONGO_URI, local .env has MONGODB_URI
    const uri = process.env.MONGO_URI || process.env.MONGODB_URI;

    if (!uri) {
      console.error("❌ MONGO_URI (or MONGODB_URI) missing in environment");
      process.exit(1);
    }

    /* ⚠️ Doosri taraf se rok.

       Production ka connection yahan waisa hi rehta hai jaisa tha.
       Badla sirf itna: agar NODE_ENV 'test' hai aur URI remote
       nikla, to connect karne se PEHLE ruk jao.

       Wajah: upar wali line MONGO_URI ko tarjeeh deti hai. Test
       server sirf MONGODB_URI set karta hai, isliye .env mein
       MONGO_URI aate hi test chup-chaap live Atlas par chala
       jaata — bina kisi chetavni ke. utils/testDbGuard.js usko
       process se hata deta hai; ye uski doosri parat hai, us
       soorat ke liye jab koi guard lagana bhool jaye. */
    if (process.env.NODE_ENV === "test") {
      const remote = /^mongodb\+srv:/i.test(uri)
        || !/^mongodb:\/\/(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)[:/]/i.test(uri);

      if (remote) {
        console.error("❌ NODE_ENV=test par URI remote hai — connect nahi kiya.");
        console.error("   Test sirf local in-memory mongod par chalta hai.");
        process.exit(1);
      }
    }

    await mongoose.connect(uri);
    console.log("✅ MongoDB connected");
  } catch (err) {
    console.error("❌ MongoDB error", err);
    process.exit(1);
  }
};
