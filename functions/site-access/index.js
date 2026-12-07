// 기존에 배포된 각 함수의 거래·시세·순위 동작을 유지하고 운영 제어를 추가한다.
const { onRequest } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");
const { createAccessGuard, CLOSED_MESSAGE } = require("./access-guard.cjs");
const { closeStudentAccounts, prepareReopen, rollbackReopen } = require("./account-access.cjs");
const { randomUUID } = require("node:crypto");
if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();
const authAdmin = admin.auth();
const assertStudentAccess = createAccessGuard(db);
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS, GET",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Cache-Control": "no-store",
};

exports.setSiteAccess = onRequest(
  { region: "asia-northeast3", cors: false, timeoutSeconds: 180, maxInstances: 1, concurrency: 1 },
  async (req, res) => {
    res.set(CORS_HEADERS);
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "POST 요청만 허용합니다." });
    let decoded;
    try {
      const header = req.headers.authorization || "";
      if (!header.startsWith("Bearer ")) throw new Error("인증 필요");
      decoded = await authAdmin.verifyIdToken(header.slice(7), true);
    } catch {
      return res.status(401).json({ ok: false, error: "관리자 로그인이 필요합니다." });
    }
    if (decoded.admin !== true) return res.status(403).json({ ok: false, error: "관리자만 변경할 수 있습니다." });
    const enabled = req.body?.data?.enabled;
    if (typeof enabled !== "boolean") return res.status(400).json({ ok: false, error: "운영 상태가 올바르지 않습니다." });
    const settingsRef = db.collection("siteSettings").doc("access");
    const lockRef = db.collection("siteAccessInternal").doc("operation");
    const operation = randomUUID();
    const activated = [];
    let locked = false;
    try {
      await db.runTransaction(async transaction => {
        const lock = await transaction.get(lockRef);
        if (lock.exists && lock.data().expiresAt > Date.now()) {
          const error = new Error("다른 운영 변경을 처리하고 있습니다. 잠시 후 다시 시도해 주세요.");
          error.code = "BUSY";
          throw error;
        }
        transaction.set(lockRef, { operation, expiresAt: Date.now() + 240000 });
        transaction.set(settingsRef, { enabled: false, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      });
      locked = true;
      const cleanup = enabled ? await prepareReopen(authAdmin, db, activated) : [];
      if (!enabled) await closeStudentAccounts(authAdmin, db);
      await db.runTransaction(async transaction => {
        const lock = await transaction.get(lockRef);
        if (!lock.exists || lock.data().operation !== operation) throw new Error("운영 변경 잠금이 만료되었습니다.");
        transaction.set(settingsRef, { enabled, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        for (const ref of cleanup) transaction.delete(ref);
        transaction.delete(lockRef);
      });
      locked = false;
      return res.status(200).json({ ok: true, enabled });
    } catch (error) {
      if (activated.length) {
        try { await rollbackReopen(authAdmin, activated); }
        catch (rollbackError) { console.error("계정 재잠금 실패:", rollbackError.message); }
      }
      console.error("운영 상태 변경 실패:", error.message);
      return res.status(error.code === "BUSY" ? 409 : 503).json({ ok: false,
        error: error.code === "BUSY" ? error.message : "운영 변경을 완료하지 못했습니다. OFF 상태에서 다시 시도해 주세요." });
    } finally {
      if (locked) {
        await db.runTransaction(async transaction => {
          const lock = await transaction.get(lockRef);
          if (lock.exists && lock.data().operation === operation) transaction.delete(lockRef);
        }).catch(error => console.error("운영 변경 잠금 해제 실패:", error.message));
      }
    }
  }
);

exports.quote = onRequest(
  { region: "asia-northeast3", cors: false },
  async (req, res) => {
    res.set(CORS_HEADERS);
    if (req.method === "OPTIONS") return res.status(204).send("");

    // 로그인한 사용자만 호출 가능 (공개 프록시로 악용 방지)
    const authHeader = req.headers.authorization || "";
    if (!authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ ok: false, error: "인증이 필요합니다." });
    }
    let decoded;
    try {
      decoded = await authAdmin.verifyIdToken(authHeader.split("Bearer ")[1], true);
    } catch (e) {
      return res.status(401).json({ ok: false, error: "인증에 실패했습니다." });
    }

    try {
      await assertStudentAccess(decoded);
    } catch (error) {
      return res.status(error.code === "SITE_CLOSED" ? 403 : 503).json({
        ok: false, code: error.code === "SITE_CLOSED" ? "SITE_CLOSED" : "ACCESS_UNAVAILABLE",
        error: error.code === "SITE_CLOSED" ? CLOSED_MESSAGE : "운영 상태를 확인할 수 없습니다."
      });
    }

    const symbol = (req.query.symbol || "").trim().toUpperCase();
    if (!symbol) {
      return res.status(400).json({ ok: false, error: "symbol 파라미터가 필요합니다." });
    }

    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`;
      const fetch = (await import("node-fetch")).default;
      const response = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0" }
      });
      const data = await response.json();

      const result = data?.chart?.result?.[0];
      if (!result) {
        return res.status(200).json({ ok: false, error: "종목을 찾을 수 없습니다." });
      }

      const meta = result.meta;
      const price = meta.regularMarketPrice || meta.previousClose;
      const currency = meta.currency || "USD";
      const symbolOut = meta.symbol || symbol;

      return res.status(200).json({ ok: true, symbol: symbolOut, price, currency });
    } catch (e) {
      console.error("quote 오류:", e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

exports.tradeStock = onRequest(
  { region: "asia-northeast3", cors: false },
  async (req, res) => {
    res.set(CORS_HEADERS);
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") {
      return res.status(405).json({ data: { success: false, error: "Method not allowed" } });
    }

    try {
      // 1. 토큰 검증
      const authHeader = req.headers.authorization || "";
      if (!authHeader.startsWith("Bearer ")) {
        return res.status(401).json({ data: { success: false, error: "인증이 필요합니다." } });
      }
      const idToken = authHeader.split("Bearer ")[1];
      const decoded = await authAdmin.verifyIdToken(idToken, true);
      const email = decoded.email;
      await assertStudentAccess(decoded);

      // 2. 요청 파라미터 검증
      const { type, symbol, qty } = req.body.data || {};
      if (!type || !symbol || !qty) {
        return res.status(400).json({ data: { success: false, error: "type, symbol, qty는 필수입니다." } });
      }
      const qtyNum = parseInt(qty);
      if (isNaN(qtyNum) || qtyNum <= 0 || qtyNum > 10000) {
        return res.status(400).json({ data: { success: false, error: "수량은 1~10,000 사이여야 합니다." } });
      }
      if (!["BUY", "SELL"].includes(type)) {
        return res.status(400).json({ data: { success: false, error: "type은 BUY 또는 SELL이어야 합니다." } });
      }
      // 종목코드 형식 검증 (영문/숫자/점만 허용)
      if (!/^[A-Z0-9.=^-]{1,20}$/.test(symbol.toUpperCase())) {
        return res.status(400).json({ data: { success: false, error: "종목코드 형식이 올바르지 않습니다." } });
      }

      // 3. ★ 서버에서 직접 시세 조회 (클라이언트 가격 무시)
      const fetch = (await import("node-fetch")).default;
      let serverPrice = 0;
      let exchangeRate = 1465;

      // 환율 조회
      try {
        const rateRes = await fetch(
          "https://query1.finance.yahoo.com/v8/finance/chart/USDKRW=X?interval=1d&range=1d",
          { headers: { "User-Agent": "Mozilla/5.0" } }
        );
        const rateData = await rateRes.json();
        const rateMeta = rateData?.chart?.result?.[0]?.meta;
        if (rateMeta?.regularMarketPrice) exchangeRate = rateMeta.regularMarketPrice;
      } catch (e) { console.warn("환율 조회 실패, 기본값 사용"); }

      // 종목 시세 조회
      try {
        const quoteRes = await fetch(
          `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`,
          { headers: { "User-Agent": "Mozilla/5.0" } }
        );
        const quoteData = await quoteRes.json();
        const meta = quoteData?.chart?.result?.[0]?.meta;
        if (!meta) throw new Error("시세 조회 실패");
        serverPrice = meta.regularMarketPrice || meta.previousClose || 0;
        if (symbol.includes(".KS") || symbol.includes(".KQ") || meta.currency === "KRW") {
          serverPrice = serverPrice / exchangeRate;
        }
      } catch (e) {
        return res.status(400).json({ data: { success: false, error: "시세를 조회할 수 없습니다. 잠시 후 다시 시도하세요." } });
      }

      if (serverPrice <= 0) {
        return res.status(400).json({ data: { success: false, error: "유효하지 않은 시세입니다." } });
      }

      // 4. 거래 처리 (서버 시세 기준)
      const userRef = db.collection("users").doc(email);
      const portfolioRef = db.collection("users").doc(email).collection("portfolio").doc(symbol);
      const historyRef = db.collection("users").doc(email).collection("history").doc();

      await db.runTransaction(async (t) => {
        // 운영 OFF와 동시에 진행 중이던 거래도 커밋 전에 다시 검사한다.
        await assertStudentAccess(decoded, t);
        const userSnap = await t.get(userRef);
        const portSnap = await t.get(portfolioRef);

        if (!userSnap.exists) throw new Error("유저 데이터가 없습니다.");

        const userData = userSnap.data();
        if (userData.role === "head" || userData.role === "middle") {
          throw new Error("관리자 계정은 거래할 수 없습니다.");
        }

        const cash = userData.cash || 0;
        const portData = portSnap.exists ? portSnap.data() : { qty: 0, price: 0 };
        const totalCost = serverPrice * qtyNum;

        if (type === "BUY") {
          if (cash < totalCost) {
            throw new Error(`잔액 부족 (필요: $${totalCost.toFixed(2)}, 보유: $${cash.toFixed(2)})`);
          }
          const newQty = (portData.qty || 0) + qtyNum;
          const oldTotal = (portData.qty || 0) * (portData.price || 0);
          const newAvgPrice = (oldTotal + totalCost) / newQty;

          t.set(userRef, { cash: cash - totalCost }, { merge: true });
          t.set(portfolioRef, { qty: newQty, price: newAvgPrice }, { merge: true });
          t.set(historyRef, {
            type: "BUY", symbol, qty: qtyNum, price: serverPrice, total: totalCost,
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
          });

        } else if (type === "SELL") {
          const holdQty = portData.qty || 0;
          if (holdQty < qtyNum) {
            throw new Error(`보유 수량 부족 (보유: ${holdQty}주, 요청: ${qtyNum}주)`);
          }
          const newQty = holdQty - qtyNum;
          t.set(userRef, { cash: cash + totalCost }, { merge: true });
          if (newQty === 0) {
            t.delete(portfolioRef);
          } else {
            t.set(portfolioRef, { qty: newQty }, { merge: true });
          }
          t.set(historyRef, {
            type: "SELL", symbol, qty: qtyNum, price: serverPrice, total: totalCost,
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
      });

      return res.status(200).json({ data: { success: true, price: serverPrice } });

    } catch (e) {
      if (e.code === "SITE_CLOSED") {
        return res.status(403).json({ data: { success: false, code: "SITE_CLOSED", error: CLOSED_MESSAGE } });
      }
      console.error("tradeStock 오류:", e);
      return res.status(200).json({ data: { success: false, error: e.message } });
    }
  }
);

exports.getRanking = onRequest(
  { region: "asia-northeast3", cors: false },
  async (req, res) => {
    res.set(CORS_HEADERS);
    if (req.method === "OPTIONS") return res.status(204).send("");

    try {
      const authHeader = req.headers.authorization || "";
      if (!authHeader.startsWith("Bearer ")) {
        return res.status(401).json({ ok: false, error: "인증이 필요합니다." });
      }
      const idToken = authHeader.split("Bearer ")[1];
      const decoded = await authAdmin.verifyIdToken(idToken, true);
      const email = decoded.email;
      await assertStudentAccess(decoded);

      const snap = await db.collection("users").orderBy("totalAsset", "desc").limit(10).get();
      const ranking = [];
      snap.forEach(d => {
        const data = d.data();
        ranking.push({
          nickname: data.nickname || d.id.split("@")[0],
          totalAsset: data.totalAsset || 0,
          isMe: d.id === email
        });
      });

      return res.status(200).json({ ok: true, ranking });
    } catch (e) {
      if (e.code === "SITE_CLOSED") {
        return res.status(403).json({ ok: false, code: "SITE_CLOSED", error: CLOSED_MESSAGE });
      }
      console.error("getRanking 오류:", e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);
