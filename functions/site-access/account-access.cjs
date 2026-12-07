async function mapAccounts(items, action) {
  const failures = [];
  for (let i = 0; i < items.length; i += 5) {
    const results = await Promise.allSettled(items.slice(i, i + 5).map(action));
    failures.push(...results.filter(result => result.status === "rejected"));
  }
  if (failures.length) throw new Error("일부 계정을 처리하지 못했습니다. 다시 시도해 주세요.");
}

async function closeStudentAccounts(auth, db) {
  const students = await db.collection("users").get();
  const emails = new Set(students.docs.filter(doc => doc.data().role === "student")
    .map(doc => doc.id.toLowerCase()));
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    const users = page.users.filter(user => emails.has(user.email?.toLowerCase()) && user.customClaims?.admin !== true);
    await mapAccounts(users, async user => {
      const marker = db.collection("siteAccessDisabledUsers").doc(user.uid);
      // 원래부터 비활성화되어 있던 계정에는 복구 표식을 만들지 않는다.
      if (!user.disabled) {
        await marker.set({ disabledAt: new Date() });
        await auth.updateUser(user.uid, { disabled: true });
      }
      await auth.revokeRefreshTokens(user.uid);
    });
    pageToken = page.pageToken;
  } while (pageToken);
}

async function rollbackReopen(auth, activated) {
  await mapAccounts(activated, async uid => {
    await auth.updateUser(uid, { disabled: true });
    await auth.revokeRefreshTokens(uid);
  });
}

async function prepareReopen(auth, db, activated) {
  const markers = await db.collection("siteAccessDisabledUsers").get();
  await mapAccounts(markers.docs, async marker => {
    try {
      const user = await auth.getUser(marker.id);
      if (user.customClaims?.admin === true) return;
      if (user.disabled) {
        await auth.updateUser(user.uid, { disabled: false });
        activated.push(user.uid);
      }
    } catch (error) {
      if (error.code !== "auth/user-not-found") throw error;
    }
  });
  return markers.docs.map(doc => doc.ref);
}

module.exports = { closeStudentAccounts, prepareReopen, rollbackReopen };
