import { doc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";

export function watchSiteAccess(db, next, error) {
  return onSnapshot(doc(db, "siteSettings", "access"), { includeMetadataChanges: true }, snapshot => {
    next({ enabled: snapshot.exists() && snapshot.data().enabled === true,
      confirmed: !snapshot.metadata.fromCache });
  }, error);
}
