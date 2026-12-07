const fs = require('node:fs');
const path = require('node:path');

function koreanDate(value) {
  const date = new Date(value);
  if (value == null || Number.isNaN(date.getTime())) return { day: '', time: '일시 미기록' };
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(date).map(p => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}` };
}

function viewer(data) {
  const $ = id => document.getElementById(id);
  const number = value => value == null ? '—' : Number(value).toLocaleString('ko-KR', { maximumFractionDigits: 6 });
  const money = value => value == null ? '—' : Number(value).toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const label = type => ({ BUY: '매수', SELL: '매도', ADJUSTMENT: '정산 조정' })[type] || type;
  const option = (select, value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; select.append(o); };
  data.students.forEach(s => option($('student'), s.key, s.name));
  [...new Set(data.records.map(r => r.symbol))].sort().forEach(s => option($('symbol'), s, s));
  $('fetched').textContent = `조회 ${data.fetchedAt} (한국시간) · 투자 참여 ${data.students.length}명 · 매수·매도 ${data.records.filter(r => r.type !== 'ADJUSTMENT').length}건 · 정산 조정 ${data.records.filter(r => r.type === 'ADJUSTMENT').length}건`;
  function render() {
    const rows = data.records.filter(r =>
      (!$('student').value || r.studentKey === $('student').value) &&
      (!$('symbol').value || r.symbol === $('symbol').value) &&
      (!$('type').value || r.type === $('type').value) &&
      (!$('from').value || (r.day && r.day >= $('from').value)) &&
      (!$('to').value || (r.day && r.day <= $('to').value)));
    const buys = rows.filter(r => r.type === 'BUY');
    const sells = rows.filter(r => r.type === 'SELL');
    $('count').textContent = `${rows.length}건 · 매수 ${buys.length}건 / $${money(buys.reduce((s,r) => s + (r.total || 0), 0))} · 매도 ${sells.length}건 / $${money(sells.reduce((s,r) => s + (r.total || 0), 0))}`;
    let displayed = rows;
    if ($('group').value === 'daily') {
      const groups = new Map();
      rows.forEach(r => {
        const key = JSON.stringify([r.day, r.studentKey, r.symbol, r.type]);
        if (!groups.has(key)) groups.set(key, { ...r, qty: 0, total: 0, missingQty: false, missingTotal: false, count: 0 });
        const g = groups.get(key);
        g.qty += r.qty || 0; g.total += r.total || 0; g.count++;
        g.missingQty ||= r.qty == null; g.missingTotal ||= r.total == null;
      });
      displayed = [...groups.values()].map(g => ({ ...g, time: `${g.count}건 합계`,
        qty: g.type === 'ADJUSTMENT' || g.missingQty ? null : g.qty,
        total: g.missingTotal ? null : g.total,
        price: g.type === 'ADJUSTMENT' || g.missingQty || g.missingTotal || !g.qty ? null : g.total / g.qty }));
    }
    $('priceHeading').textContent = $('group').value === 'daily' ? '가중평균 단가 ($)' : '단가 ($)';
    const fragment = document.createDocumentFragment();
    displayed.forEach(r => {
      const tr = document.createElement('tr');
      [r.day || '일시 미기록', r.time, r.name, r.symbol || '—', label(r.type), number(r.qty), money(r.price), money(r.total)].forEach((value, i) => {
        const td = document.createElement('td'); td.textContent = value;
        if (i === 4) td.className = r.type.toLowerCase();
        tr.append(td);
      }); fragment.append(tr);
    });
    $('rows').replaceChildren(fragment);
    $('empty').hidden = displayed.length > 0;
  }
  ['student', 'symbol', 'type', 'from', 'to', 'group'].forEach(id => $(id).addEventListener('change', render));
  $('reset').addEventListener('click', () => { ['student', 'symbol', 'type', 'from', 'to', 'group'].forEach(id => $(id).value = ''); render(); });
  render();
}

function exportHistory(snapshot, outputDir) {
  const active = snapshot.users.filter(u => u.history.some(h => h.type === 'BUY' || h.type === 'SELL'))
    .sort((a, b) => (a.nickname || '').localeCompare(b.nickname || '', 'ko') || a.id.localeCompare(b.id));
  const students = active.map((u, i) => ({ key: `student${i + 1}`, name: u.nickname || `학생 ${i + 1}` }));
  const numeric = v => v == null || !Number.isFinite(Number(v)) ? null : Number(v);
  const records = active.flatMap((u, i) => u.history.filter(h => ['BUY', 'SELL', 'ADJUSTMENT'].includes(h.type)).map(h => {
    const qty = numeric(h.qty), price = numeric(h.price);
    return { studentKey: students[i].key, name: students[i].name, type: h.type, symbol: h.symbol || '',
      ...koreanDate(h.timestamp), timestamp: h.timestamp || '', qty: h.type === 'ADJUSTMENT' ? null : qty,
      price: h.type === 'ADJUSTMENT' ? null : price,
      total: numeric(h.total) ?? (qty != null && price != null ? qty * price : null) };
  })).sort((a, b) => b.timestamp.localeCompare(a.timestamp) || a.studentKey.localeCompare(b.studentKey));
  const fetched = koreanDate(snapshot.fetchedAt);
  const data = { fetchedAt: `${fetched.day} ${fetched.time}`, students, records };
  const base = `investment-history-${fetched.day}`;
  const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const md = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\|/g, '&#124;').replace(/[\r\n]/g, ' ');
  const num = v => v == null ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: 6 });
  const money = v => v == null ? '—' : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const typeLabel = type => ({ BUY: '매수', SELL: '매도', ADJUSTMENT: '정산 조정' })[type];
  const trades = records.filter(r => r.type !== 'ADJUSTMENT');
  const lines = [`# ${fetched.day.replace(/-/g, ' ')} 학생별 투자 거래 기록`, '',
    `조회 시각은 ${data.fetchedAt}(한국시간)이다. 투자 참여 학생 ${students.length}명의 매수·매도 ${trades.length}건과 정산 조정 ${records.length - trades.length}건을 수록했다.`, '',
    `학생·날짜·종목·매수/매도 필터와 날짜별 합산은 [거래 기록 조회 화면](${base}.html)에서 확인할 수 있다.`, '',
    '모든 날짜와 시간은 한국시간이며, 단가와 금액은 거래 당시 기록된 USD 값이다. 금액은 소수점 둘째 자리까지 표시하며 최신 시세로 재평가하지 않았다. 매수·매도 대금 합계는 투자 손익이 아니다. 정산 조정은 매수·매도 횟수와 수량 합산에서 제외한다.', '',
    '## 학생별 거래 요약', '', '| 학생 | 매수 | 매도 | 정산 조정 | 최초 거래일 | 최근 거래일 |', '| --- | ---: | ---: | ---: | --- | --- |'];
  students.forEach(s => {
    const rs = records.filter(r => r.studentKey === s.key), ts = rs.filter(r => r.type !== 'ADJUSTMENT');
    const days = ts.map(r => r.day).filter(Boolean).sort();
    lines.push(`| ${md(s.name)} | ${ts.filter(r => r.type === 'BUY').length} | ${ts.filter(r => r.type === 'SELL').length} | ${rs.length - ts.length} | ${days[0] || '미기록'} | ${days.at(-1) || '미기록'} |`);
  });
  students.forEach(s => {
    lines.push('', `## ${md(s.name)} 거래 기록`, '');
    const rs = records.filter(r => r.studentKey === s.key);
    const days = [...new Set(rs.map(r => r.day))];
    days.forEach(day => {
      lines.push(`### ${day ? day.replace(/-/g, ' ') : '일시 미기록'}`, '', '| 시각 | 종목 | 구분 | 수량 | 단가 USD | 금액 USD |', '| --- | --- | --- | ---: | ---: | ---: |');
      rs.filter(r => r.day === day).forEach(r => lines.push(`| ${r.time} | ${md(r.symbol)} | ${typeLabel(r.type)} | ${num(r.qty)} | ${money(r.price)} | ${money(r.total)} |`));
      lines.push('');
    });
  });
  const serialized = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>학생별 투자 거래 기록 ${fetched.day}</title>
<style>*{box-sizing:border-box}body{margin:0;background:#f4f7fb;color:#17283d;font:15px/1.6 system-ui,sans-serif}main{max-width:1300px;margin:auto;padding:32px 20px}h1{font-size:27px;margin:0 0 8px}p{color:#52647a}.filters{display:flex;flex-wrap:wrap;gap:12px;background:white;padding:20px;border:1px solid #dce4ef;border-radius:12px}label{display:flex;flex-direction:column;gap:4px;font-size:13px}select,input,button{font:inherit;padding:9px;border:1px solid #bdcbdc;border-radius:6px;background:white;color:#17283d}button{align-self:end;cursor:pointer}button:hover{background:#edf4ff}#count{font-weight:600;color:#17283d}.table-wrap{overflow:auto;max-height:70vh;border:1px solid #dce4ef;background:white;border-radius:12px}table{width:100%;border-collapse:collapse;white-space:nowrap;font-size:13px}th,td{padding:11px 13px;border-bottom:1px solid #e7ecf3;text-align:left}th{position:sticky;top:0;background:#eaf0f8}td:nth-child(n+6),th:nth-child(n+6){text-align:right}.buy{color:#c82840;font-weight:700}.sell{color:#1463b9;font-weight:700}.adjustment{color:#75520c;font-weight:700}#empty{padding:20px;text-align:center}a{color:#1267ac}@media(max-width:600px){main{padding:20px 12px}label{flex:1 1 140px}h1{font-size:22px}}</style></head><body><main>
<h1>학생별 투자 거래 기록</h1><p id="fetched"></p><p>날짜·시간은 한국시간, 단가·금액은 거래 당시 USD 기준입니다. 매수·매도 금액 합계는 투자 손익이 아닙니다. 정산 조정은 별도 구분합니다.</p>
<div class="filters"><label>학생<select id="student"><option value="">전체 학생</option></select></label><label>종목<select id="symbol"><option value="">전체 종목</option></select></label><label>매수·매도<select id="type"><option value="">전체 기록</option><option value="BUY">매수</option><option value="SELL">매도</option><option value="ADJUSTMENT">정산 조정</option></select></label><label>시작일<input id="from" type="date"></label><label>종료일<input id="to" type="date"></label><label>표시 방식<select id="group"><option value="">개별 거래</option><option value="daily">날짜·학생·종목·매수매도별 합산</option></select></label><button id="reset" type="button">필터 초기화</button></div>
<p id="count" role="status"></p><div class="table-wrap" tabindex="0" role="region" aria-label="거래 기록"><table><thead><tr><th scope="col">날짜</th><th scope="col">시각 / 건수</th><th scope="col">학생</th><th scope="col">종목</th><th scope="col">구분</th><th scope="col">수량</th><th id="priceHeading" scope="col">단가 ($)</th><th scope="col">금액 ($)</th></tr></thead><tbody id="rows"></tbody></table><p id="empty" hidden>조건에 맞는 거래 기록이 없습니다.</p></div>
<p>거래 데이터가 포함된 오프라인 조회 파일입니다. 조회 시각 이후의 거래는 자동으로 갱신되지 않습니다. <a href="${escape(base)}.md">학생별 기록 문서</a></p>
</main><script id="history-data" type="application/json">${serialized}</script><script>(${viewer.toString()})(JSON.parse(document.getElementById('history-data').textContent));</script></body></html>`;
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, `${base}.md`), lines.join('\n') + '\n');
  fs.writeFileSync(path.join(outputDir, `${base}.html`), html);
  return { students: students.length, trades: trades.length, adjustments: records.length - trades.length, base };
}

module.exports = { exportHistory, koreanDate };
if (require.main === module) {
  const [, , input, output = '2026/투자기록'] = process.argv;
  if (!input) throw new Error('사용법: node scripts/export-investment-history.cjs <스냅샷 JSON 경로> [출력 폴더]');
  console.log(JSON.stringify(exportHistory(JSON.parse(fs.readFileSync(input, 'utf8')), output)));
}
