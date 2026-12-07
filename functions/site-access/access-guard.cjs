const CLOSED_MESSAGE = "모의투자가 잠시 닫혀 있습니다. 선생님의 안내를 기다려 주세요.";

function createAccessGuard(db) {
  const settingsRef = db.collection("siteSettings").doc("access");
  return async function assertStudentAccess(decoded, transaction) {
    if (decoded.admin === true) return;
    const snapshot = transaction ? await transaction.get(settingsRef) : await settingsRef.get();
    if (!snapshot.exists || snapshot.data().enabled !== true) {
      const error = new Error(CLOSED_MESSAGE);
      error.code = "SITE_CLOSED";
      throw error;
    }
  };
}

module.exports = { createAccessGuard, CLOSED_MESSAGE };
