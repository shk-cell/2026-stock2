// 기존 관리자 계정 관리 API에 학생 로그인 ON/OFF만 추가한다.
const { onRequest } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");
const { closeStudentAccounts, prepareReopen, rollbackReopen } = require("./account-access.cjs");
const { randomUUID } = require("node:crypto");
if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();
const authAdmin = admin.auth();
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS, GET",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Cache-Control": "no-store",
};

async function handleSiteAccess(req, res) {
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

exports.createUser = onRequest(
  { region: "asia-northeast3", cors: false },
  async (req, res) => {
    if (req.method === "OPTIONS") { res.set(CORS_HEADERS).status(204).send(""); return; }
    res.set(CORS_HEADERS);
    if (req.method !== "POST") {
      return res.status(405).json({ data: { success: false, error: "Method not allowed" } });
    }

    try {
      const authHeader = req.headers.authorization || "";
      if (!authHeader.startsWith("Bearer ")) {
        return res.status(401).json({ data: { success: false, error: "인증 토큰이 필요합니다." } });
      }
      const idToken = authHeader.split("Bearer ")[1];
      const decodedToken = await authAdmin.verifyIdToken(idToken, true);
      // admin 커스텀 클레임으로 관리자 판별
      if (decodedToken.admin !== true) {
        return res.status(403).json({ data: { success: false, error: "권한이 없습니다." } });
      }

      const payload = req.body.data || {};
      if (payload.action === "SET_SITE_ACCESS") return await handleSiteAccess(req, res);

      if (payload.action === "DELETE" || payload.action === "DELETE_BY_EMAIL") {
        return await handleDelete(payload, res);
      }
      return await handleCreateWithAccess(payload, res);

    } catch (e) {
      console.error("createUser 오류:", e);
      return res.status(500).json({ data: { success: false, error: e.message } });
    }
  }
);

async function handleCreate(payload, res, disabled) {
  const { email, password, nickname } = payload;

  if (!email || !password) {
    return res.status(400).json({ data: { success: false, error: "email, password는 필수입니다." } });
  }
  if (password.length < 6) {
    return res.status(400).json({ data: { success: false, error: "비밀번호는 6자 이상이어야 합니다." } });
  }

  let newUser;
  try {
    newUser = await authAdmin.createUser({ email, password, disabled });
  } catch (e) {
    if (e.code === "auth/email-already-exists") {
      return res.status(400).json({ data: { success: false, error: "이미 사용 중인 이메일입니다." } });
    }
    throw e;
  }

  const uid = newUser.uid;
  if (disabled) await db.collection("siteAccessDisabledUsers").doc(uid).set({ disabledAt: new Date() });

  await db.collection("users").doc(email).set({
    cash: 70000,
    totalAsset: 70000,
    nickname: nickname || email.split("@")[0],
    role: "student",
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  return res.status(200).json({ data: { success: true, uid } });
}

async function handleDelete(payload, res) {
  let targetUid = payload.uid;
  let targetEmail = payload.email;

  if (payload.action === "DELETE_BY_EMAIL" && targetEmail) {
    try {
      const userRecord = await authAdmin.getUserByEmail(targetEmail);
      targetUid = userRecord.uid;
    } catch (e) {
      console.warn(`Auth에서 ${targetEmail} 조회 실패:`, e.message);
    }
  }

  if (targetUid) {
    try { await authAdmin.deleteUser(targetUid); } catch (e) { console.warn("Auth 삭제 실패:", e.message); }
  }
  if (targetEmail) {
    try { await db.collection("users").doc(targetEmail).delete(); } catch (e) {}
  }

  return res.status(200).json({ data: { success: true } });
}

// 운영 ON/OFF와 계정 생성이 엇갈리지 않도록 같은 잠금을 사용한다.
async function handleCreateWithAccess(payload, res) {
  const lockRef = db.collection("siteAccessInternal").doc("operation");
  const operation = randomUUID();
  let locked = false;
  try {
    await db.runTransaction(async transaction => {
      const lock = await transaction.get(lockRef);
      if (lock.exists && lock.data().expiresAt > Date.now()) throw new Error("운영 상태를 변경 중입니다. 잠시 후 다시 생성해 주세요.");
      transaction.set(lockRef, { operation, expiresAt: Date.now() + 240000 });
    });
    locked = true;
    const settings = await db.collection("siteSettings").doc("access").get();
    return await handleCreate(payload, res, !settings.exists || settings.data().enabled !== true);
  } finally {
    if (locked) await db.runTransaction(async transaction => {
      const lock = await transaction.get(lockRef);
      if (lock.exists && lock.data().operation === operation) transaction.delete(lockRef);
    });
  }
}
