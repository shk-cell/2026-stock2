import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {
  getFirestore, doc, collection,
  getDocs, deleteDoc, query, where, orderBy, limit, startAfter
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
import {
  getAuth, signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import { firebaseConfig, CF_BASE } from "./config.js";
import { watchSiteAccess } from "./site-access.js";

const app  = initializeApp(firebaseConfig);
const db   = getFirestore(app);
const auth = getAuth(app);

const CREATE_USER_URL   = `${CF_BASE}/createUser`;
const QUOTE_URL = `${CF_BASE}/quote`;

const $ = (id) => document.getElementById(id);
const money   = (v) => `$${Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const escHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// onclick 속성 내 JS 문자열 인자로 안전하게 전달 (JSON.stringify → HTML 이스케이프)
const escAttr = (s) => escHtml(JSON.stringify(String(s)));

let siteEnabled = null, siteSaving = false, stopSiteAccess = null;
function renderSiteAccess() {
  const button = $("siteAccessToggle");
  button.disabled = siteSaving || siteEnabled === null;
  button.setAttribute("aria-checked", String(siteEnabled === true));
  button.textContent = siteSaving ? "저장 중..." : siteEnabled === null
    ? "운영 상태 확인 중" : siteEnabled ? "학생 접속 OFF로 전환" : "학생 접속 ON으로 전환";
  $("siteAccessStatus").textContent = siteEnabled === null ? "운영 상태를 확인하는 중입니다."
    : siteEnabled ? "ON · 학생 로그인이 가능합니다." : "OFF · 학생 로그인이 중지되었습니다.";
}

$("siteAccessToggle").onclick = async () => {
  if (siteSaving || siteEnabled === null) return;
  siteSaving = true;
  $("siteAccessError").textContent = "";
  const enabled = !siteEnabled;
  renderSiteAccess();
  try {
    const token = await auth.currentUser.getIdToken();
    const response = await fetch(CREATE_USER_URL, { method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` },
      body: JSON.stringify({ data: { action: "SET_SITE_ACCESS", enabled } }) });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || "운영 상태 변경 실패");
  } catch (error) {
    console.error("운영 상태 변경 실패:", error);
    $("siteAccessError").textContent = error.message || "저장하지 못했습니다. 잠시 후 다시 시도해 주세요.";
  } finally {
    siteSaving = false;
    renderSiteAccess();
  }
};

function showAlert(id, msg, type = "info") {
  const el = $(id);
  if (!el) return;
  el.className = `alert alert-${type} show`;
  el.textContent = msg;
  setTimeout(() => { el.className = `alert alert-${type}`; }, 4000);
}

// ── 탭 전환 ──────────────────────────────────────────────────
window.switchTab = function(tabName) {
  document.querySelectorAll(".tab-content").forEach(el => el.classList.remove("active"));
  document.querySelectorAll(".tab-btn").forEach(el => el.classList.remove("active"));
  const content = $(`tab-${tabName}`);
  if (content) content.classList.add("active");
  const btn = document.querySelector(`.tab-btn[data-tab="${tabName}"]`);
  if (btn) btn.classList.add("active");

  if (tabName === "students") loadStudents();
  if (tabName === "ranking")  loadAllRanking();
};

// ── 로그아웃 ──────────────────────────────────────────────────
$("logoutBtn").onclick = () => signOut(auth).then(() => { window.location.href = "login.html"; });

// ── 인증 상태 감지 ────────────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
  if (stopSiteAccess) { stopSiteAccess(); stopSiteAccess = null; }
  if (!user) {
    window.location.href = "login.html";
    return;
  }

  // admin 커스텀 클레임으로 관리자 판별
  const tokenResult = await user.getIdTokenResult();
  if (tokenResult.claims.admin !== true) {
    alert("관리자 권한이 없습니다.");
    await signOut(auth);
    window.location.href = "login.html";
    return;
  }

  $("topbarUser").textContent = user.email;
  $("roleBadge").textContent = "ADMIN";
  $("roleBadge").className = "role-badge badge-head";
  $("siteControl").hidden = false;
  stopSiteAccess = watchSiteAccess(db, state => {
    siteEnabled = state.confirmed ? state.enabled : null;
    renderSiteAccess();
  }, error => {
    siteEnabled = null;
    renderSiteAccess();
    $("siteAccessError").textContent = "운영 상태를 불러오지 못했습니다. 새로고침해 주세요.";
    console.error("운영 상태 조회 실패:", error);
  });
  switchTab("students");
});

// ══════════════════════════════════════════════════════════════
//  학생 관리
// ══════════════════════════════════════════════════════════════

window.loadStudents = async function () {
  try {
    const snap = await getDocs(collection(db, "users"));
    const listEl = $("studentList");
    if (snap.empty) { listEl.innerHTML = `<div class="empty-state">등록된 학생이 없습니다.</div>`; return; }
    listEl.innerHTML = snap.docs.map(d => {
      const data = d.data();
      return `
        <div class="data-item">
          <div class="data-item-left">
            <div class="data-item-name">${escHtml(data.nickname || d.id)}</div>
            <div class="data-item-sub">${escHtml(d.id)}</div>
          </div>
          <div class="data-item-right">
            <span style="font-size:13px; font-weight:700; color:var(--accent);">${money(data.totalAsset)}</span>
            <button class="btn btn-danger btn-sm" onclick="deleteStudent(${escAttr(d.id)}, ${escAttr(data.nickname || d.id)})">삭제</button>
          </div>
        </div>`;
    }).join("");
  } catch (e) { console.error("학생 로드 실패:", e); }
};

window.createStudent = async function () {
  // Firebase Auth는 이메일을 소문자로 저장 → users 문서 ID도 맞춰야 isOwner 규칙 통과
  const email = $("newStudentEmail").value.trim().toLowerCase();
  const pw    = $("newStudentPw").value.trim();
  const nick  = $("newStudentNick").value.trim();
  if (!email || !pw || !nick) return showAlert("studentAddAlert", "모든 항목을 입력하세요.", "error");
  if (pw.length < 6) return showAlert("studentAddAlert", "비밀번호는 6자 이상이어야 합니다.", "error");

  const btn = $("createStudentBtn");
  if (btn) btn.disabled = true;
  try {
    const idToken = await auth.currentUser.getIdToken();
    const res = await fetch(CREATE_USER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${idToken}` },
      body: JSON.stringify({ data: { email, password: pw, role: "student", nickname: nick } })
    });
    const result = await res.json();
    if (!result.data?.success) throw new Error(result.data?.error || "생성 실패");
    $("newStudentEmail").value = $("newStudentPw").value = $("newStudentNick").value = "";
    showAlert("studentAddAlert", `학생 "${nick}" (${email}) 계정 생성 완료`, "success");
    loadStudents();
  } catch (e) { showAlert("studentAddAlert", "생성 실패: " + e.message, "error"); }
  finally { if (btn) btn.disabled = false; }
};

// 유저 문서 삭제 전, portfolio/history 서브컬렉션을 먼저 비움
// (부모 문서만 지우면 서브컬렉션이 남아, 같은 이메일로 재가입 시 이전 데이터가 그대로 노출됨)
async function deleteUserSubcollections(email) {
  for (const sub of ["portfolio", "history"]) {
    const snap = await getDocs(collection(db, "users", email, sub));
    await Promise.all(snap.docs.map(d => deleteDoc(d.ref)));
  }
}

window.deleteStudent = async function (email, name) {
  if (!confirm(`"${name}" 학생 계정을 삭제할까요?`)) return;
  try {
    const idToken = await auth.currentUser.getIdToken();
    const res = await fetch(CREATE_USER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${idToken}` },
      body: JSON.stringify({ data: { action: "DELETE_BY_EMAIL", email } })
    });
    const result = await res.json();
    if (!result.data?.success) throw new Error(result.data?.error || "계정 삭제 실패");
    await deleteUserSubcollections(email);
    await deleteDoc(doc(db, "users", email));
    showAlert("studentAddAlert", `"${name}" 삭제 완료`, "info");
    loadStudents();
  } catch (e) { showAlert("studentAddAlert", "삭제 실패: " + e.message, "error"); }
};

// ══════════════════════════════════════════════════════════════
//  전체 랭킹
// ══════════════════════════════════════════════════════════════

const historyPages = new Map();
let rankingRequest = 0;
const HISTORY_PAGE_SIZE = 20;

// 사용자별 조회와 시세 요청이 한꺼번에 몰리지 않도록 동시 요청 수를 제한한다.
async function mapLimited(items, action) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await action(items[i], i);
    }
  }));
  return results;
}

function historyDate(timestamp) {
  const date = timestamp?.toDate?.();
  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false })
    : "일시 미기록";
}

function historyRow(record) {
  const buy = record.type === "BUY";
  const sell = record.type === "SELL";
  const label = buy ? "매수" : sell ? "매도" : record.type === "ADJUSTMENT" ? "정산 조정" : "기타 기록";
  const quantity = Number(record.qty);
  const price = Number(record.price);
  const total = record.total != null ? Number(record.total) : quantity * price;
  return `<tr>
    <td>${escHtml(historyDate(record.timestamp))}</td>
    <td class="${buy ? "trade-buy" : sell ? "trade-sell" : ""}">${label}</td>
    <td>${escHtml(record.symbol || "—")}</td>
    <td>${(buy || sell) && Number.isFinite(quantity) ? quantity.toLocaleString("ko-KR") : "—"}</td>
    <td>${(buy || sell) && record.price != null && Number.isFinite(price) ? money(price) : "—"}</td>
    <td>${Number.isFinite(total) ? money(total) : "—"}</td>
  </tr>`;
}

async function loadRankHistory(details, state) {
  if (state.loading || state.done || state.request !== rankingRequest) return;
  state.loading = true;
  const button = details.querySelector("button");
  const status = details.querySelector(".history-status");
  button.disabled = true;
  status.textContent = "거래 기록을 불러오는 중...";
  try {
    const constraints = [orderBy("timestamp", "desc")];
    if (state.cursor) constraints.push(startAfter(state.cursor));
    const snap = await getDocs(query(
      collection(db, "users", state.email, "history"),
      ...constraints, limit(HISTORY_PAGE_SIZE)
    ));
    if (state.request !== rankingRequest) return;
    details.querySelector("tbody").insertAdjacentHTML("beforeend", snap.docs.map(d => historyRow(d.data())).join(""));
    state.cursor = snap.docs.at(-1) || state.cursor;
    state.count += snap.size;
    state.done = snap.size < HISTORY_PAGE_SIZE;
    status.textContent = state.count ? `${state.count}건 표시 · 최신순 · 한국시간` : "표시할 거래 기록이 없습니다.";
    button.hidden = state.done;
    button.textContent = "이전 기록 더 보기";
  } catch (e) {
    console.error("거래 기록 조회 실패:", e);
    status.textContent = "거래 기록을 불러오지 못했습니다. 다시 시도해 주세요.";
    button.textContent = "다시 시도";
  } finally {
    state.loading = false;
    button.disabled = false;
  }
}

window.loadAllRanking = async function () {
  const request = ++rankingRequest;
  const listEl = $("allRankList");
  const summaryEl = $("rankingSummary");
  const inactiveEl = $("inactiveStudentList");
  historyPages.clear();
  listEl.innerHTML = `<div class="empty-state">투자 이력과 현재 자산을 확인하는 중...</div>`;
  inactiveEl.innerHTML = `<div class="empty-state">투자 이력을 확인하는 중...</div>`;
  summaryEl.textContent = "매수·매도 이력이 있는 학생만 집계합니다.";
  try {
    const idToken = await auth.currentUser.getIdToken();
    const users = await getDocs(collection(db, "users"));
    const checked = await mapLimited(users.docs, async (student) => {
      const trades = await getDocs(query(collection(db, "users", student.id, "history"),
        where("type", "in", ["BUY", "SELL"]), limit(1)));
      return { ...student.data(), email: student.id, hasTrades: !trades.empty };
    });
    const participants = checked.filter(student => student.hasTrades);
    if (request !== rankingRequest) return;
    const inactive = checked.filter(student => !student.hasTrades);
    inactiveEl.innerHTML = inactive.length ? inactive.map(student => `
      <div class="data-item">
        <div class="data-item-name">${escHtml(student.nickname || student.email)}</div>
        <div class="data-item-sub">투자 이력 없음</div>
      </div>`).join("") : `<div class="empty-state">투자 이력이 없는 학생은 없습니다.</div>`;
    if (!participants.length) {
      summaryEl.textContent = `투자 참여 0명 · 투자 이력 없는 계정 ${users.size}명 제외`;
      listEl.innerHTML = `<div class="empty-state">매수·매도 이력이 있는 학생이 없습니다.</div>`;
      return;
    }

    const portfolios = await mapLimited(participants, student =>
      getDocs(collection(db, "users", student.email, "portfolio")));
    const symbols = [...new Set(portfolios.flatMap(snap => snap.docs
      .filter(d => Number(d.data().qty) > 0).map(d => d.id)))];
    const quotes = new Map();
    async function quote(symbol) {
      const res = await fetch(`${QUOTE_URL}?symbol=${encodeURIComponent(symbol)}`, {
        headers: { "Authorization": `Bearer ${idToken}` }
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !(Number(data.price) > 0)) throw new Error(`${symbol} 시세 조회 실패`);
      return data;
    }
    await mapLimited(symbols, async symbol => quotes.set(symbol, await quote(symbol)));
    const isKRW = symbol => symbol.endsWith(".KS") || symbol.endsWith(".KQ") || quotes.get(symbol).currency === "KRW";
    const rate = symbols.some(isKRW) ? Number((await quote("USDKRW=X")).price) : 1;
    const ranking = participants.map((student, i) => {
      const cash = Number(student.cash);
      if (!Number.isFinite(cash)) throw new Error("현금 잔고 확인 실패");
      const stockValue = portfolios[i].docs.reduce((sum, holding) => {
        const qty = Number(holding.data().qty);
        if (!Number.isFinite(qty)) throw new Error("보유 수량 확인 실패");
        if (qty <= 0) return sum;
        const price = Number(quotes.get(holding.id).price) / (isKRW(holding.id) ? rate : 1);
        return sum + qty * price;
      }, 0);
      return { ...student, totalAsset: cash + stockValue };
    }).sort((a, b) => b.totalAsset - a.totalAsset || a.email.localeCompare(b.email));
    if (request !== rankingRequest) return;
    summaryEl.textContent = `투자 참여 ${ranking.length}명 · 투자 이력 없는 계정 ${users.size - ranking.length}명 제외 · 현금 + 조회 시세의 주식 평가액(USD) · ${new Date().toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false })} 기준`;
    listEl.innerHTML = ranking.map((rd, i) => {
      const rankClass = i === 0 ? "r1" : i === 1 ? "r2" : i === 2 ? "r3" : "";
      const medal = i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `${i + 1}`;
      historyPages.set(String(i), { email: rd.email, request, count: 0, cursor: null, loading: false, done: false });
      return `
        <div class="rank-student">
        <div class="rank-item">
          <div class="rank-num ${rankClass}">${medal}</div>
          <div class="rank-info"><div class="rank-name">${escHtml(rd.nickname || rd.email)}</div></div>
          <div class="rank-asset" style="font-family: 'Noto Sans KR', sans-serif;">${money(rd.totalAsset)}</div>
        </div>
        <details class="rank-history" data-history="${i}">
          <summary>${escHtml(rd.nickname || rd.email)} 투자 기록 보기</summary>
          <p class="history-status" role="status">최신 거래부터 표시합니다. 금액은 USD 기준입니다.</p>
          <div class="history-scroll" tabindex="0" role="region" aria-label="${escHtml(rd.nickname || rd.email)} 투자 기록">
            <table class="history-table"><thead><tr><th scope="col">거래 일시 (한국시간)</th><th scope="col">구분</th><th scope="col">종목</th><th scope="col">수량</th><th scope="col">단가 ($)</th><th scope="col">금액 ($)</th></tr></thead><tbody></tbody></table>
          </div>
          <button class="btn btn-outline btn-sm" type="button">기록 불러오기</button>
        </details>
        </div>`;
    }).join("");
    listEl.querySelectorAll("details[data-history]").forEach(details => {
      const state = historyPages.get(details.dataset.history);
      details.addEventListener("toggle", () => {
        if (details.open && !state.count) loadRankHistory(details, state);
      });
      details.querySelector("button").addEventListener("click", () => loadRankHistory(details, state));
    });
  } catch (e) {
    if (request !== rankingRequest) return;
    console.error("전체 순위 조회 실패:", e);
    if (inactiveEl.textContent.includes("확인하는 중")) {
      inactiveEl.innerHTML = `<div class="empty-state">투자 이력을 확인하지 못했습니다. 새로고침으로 다시 시도해 주세요.</div>`;
    }
    summaryEl.textContent = "순위를 갱신하지 못했습니다.";
    listEl.innerHTML = `<div class="empty-state">투자 이력 또는 현재 시세를 불러오지 못했습니다. 새로고침으로 다시 시도해 주세요.</div>`;
  }
};
