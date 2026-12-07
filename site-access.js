import { doc, getDocFromServer, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";

export const CLOSED_MESSAGE = "모의투자가 잠시 닫혀 있습니다. 선생님의 안내를 기다려 주세요.";

export async function getSiteAccess(db) {
  const snapshot = await getDocFromServer(doc(db, "siteSettings", "access"));
  return snapshot.exists() && snapshot.data().enabled === true;
}

export function watchSiteAccess(db, next, error) {
  return onSnapshot(doc(db, "siteSettings", "access"), { includeMetadataChanges: true }, snapshot => {
    // 캐시의 과거 ON 상태만으로 학생 화면을 열지 않는다.
    next({ enabled: !snapshot.metadata.fromCache && snapshot.exists() && snapshot.data().enabled === true,
      confirmed: !snapshot.metadata.fromCache });
  }, error);
}
