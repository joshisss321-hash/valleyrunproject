/* ═══════════════════════════════════════════════════════════════
   TEST DB GUARD — test kabhi production ko chhoo na sake

   ⚠️ Ye file isliye hai ki ek chup-chaap raasta mil gaya tha:

   `config/db.js` `MONGO_URI` ko `MONGODB_URI` se UPAR rakhta hai,
   par test server sirf `MONGODB_URI` set karta hai. Aaj `.env`
   mein `MONGO_URI` hai hi nahi, isliye koi khatra nahi — par jis
   din wo add hua, test server chup-chaap live Atlas par chala
   jaata. Koi error nahi, koi chetavni nahi.

   Isliye guard khud raasta band karta hai, bharose par nahi
   chhodta: `MONGO_URI` ko process se mita deta hai, aur jo URI
   bacha hai use jaanchta hai. Thoda sa bhi shak ho to connect
   karne se PEHLE process khatam.
   ═══════════════════════════════════════════════════════════════ */

/* Sirf ye hosts test ke hain. Baaki sab shak ke daayre mein. */
const LOCAL_HOSTS = ["127.0.0.1", "localhost", "[::1]", "0.0.0.0"];

const die = (lines) => {
  console.error("\n╔═══════════════════════════════════════════════════╗");
  console.error("║  TEST ROKA GAYA — production DB ka khatra        ║");
  console.error("╚═══════════════════════════════════════════════════╝");
  lines.forEach((l) => console.error("  " + l));
  console.error("\n  Connect kiya hi nahi gaya. Kuch nahi badla.\n");
  process.exit(1);
};

/* URI se host nikalo — credentials ko haath lagaye bina.
   `mongodb://user:pass@host:port/db` mein `@` ke baad wala hissa. */
const hostOf = (uri) => {
  const m = String(uri).match(/^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)/);
  if (!m) return null;
  return m[1].split(",")[0].replace(/:\d+$/, "").toLowerCase();
};

/**
 * Test process ko surakshit banao.
 *
 * @param {string} uri      in-memory mongod ka URI
 * @param {string} dbName   wahi db jo test ko chahiye, jaise "vr_loyalty_test"
 * @returns {{uri: string, dbName: string}} mongoose.connect ke liye
 */
const guardTestDb = (uri, dbName) => {
  if (process.env.NODE_ENV !== "test") {
    die([
      "NODE_ENV 'test' nahi hai: " + (process.env.NODE_ENV || "(khali)"),
      "Guard sirf test ke liye hai.",
    ]);
  }

  if (!dbName || !/_test$/.test(dbName)) {
    die([
      "dbName test ka nahi lagta: " + (dbName || "(khali)"),
      "Test db ka naam '_test' par khatam hona chahiye.",
    ]);
  }

  /* ⚠️ Yahi asli pech hai.

     `config/db.js` MONGO_URI ko tarjeeh deta hai. Agar wo .env se
     aa gaya, to humara MONGODB_URI bekaar ho jaata. Isliye use
     process se nikal hi dete hain — bhoolne ki gunjaish nahi. */
  if (process.env.MONGO_URI) {
    console.log("  ↩️  MONGO_URI test process se hataya gaya (production ka raasta band)");
    delete process.env.MONGO_URI;
  }

  if (!uri) die(["Memory server ka URI mila hi nahi."]);

  /* mongodb+srv hamesha remote hota hai — memory server kabhi nahi */
  if (/^mongodb\+srv:/i.test(uri)) {
    die([
      "URI 'mongodb+srv://' hai — ye remote cluster hai, memory server nahi.",
      "Test sirf local in-memory mongod par chalta hai.",
    ]);
  }

  const host = hostOf(uri);
  if (!host || !LOCAL_HOSTS.includes(host)) {
    die([
      "Host local nahi hai: " + (host || "(pehchana nahi gaya)"),
      "Test sirf 127.0.0.1 / localhost par chalta hai.",
    ]);
  }

  /* URI ke andar bhi koi db name chipka ho to wo bhi test ka ho.
     `mongodb://127.0.0.1:1234/valleyrun` jaisi cheez yahin ruke. */
  const inUri = String(uri).match(/^mongodb:\/\/[^/]+\/([^?]+)/);
  if (inUri && inUri[1] && inUri[1] !== dbName) {
    die([
      "URI ke andar doosra db name hai: " + inUri[1],
      "Test ko chahiye: " + dbName,
    ]);
  }

  process.env.MONGODB_URI = uri;
  console.log(`  ✓ Test DB surakshit: ${host} / ${dbName}`);

  /* dbName hamesha saath bhejna hai — URI par bharosa nahi */
  return { uri, dbName };
};

module.exports = { guardTestDb, hostOf, LOCAL_HOSTS };
