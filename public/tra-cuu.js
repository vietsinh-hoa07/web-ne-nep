'use strict';
/* Trang tra cứu công khai cho GVCN: chọn tuần + lớp -> chỉ xem lớp đó. */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let weeksData = [];

async function loadWeeks() {
  const res = await fetch('/api/public/weeks');
  const data = await res.json();
  weeksData = data.weeks || [];
  $('weekSelect').innerHTML = weeksData.map((w, i) => `<option value="${w.week}">Tuần ${w.week}${w.locked ? ' (đã khoá)' : ''}${i === weeksData.length - 1 ? ' — tuần mới nhất' : ''}</option>`).join('');
  if (weeksData.length) {
    $('weekSelect').value = weeksData[weeksData.length - 1].week;
    fillClasses();
  } else {
    $('lookupErr').textContent = 'Chưa có tuần nào đã khoá để xem.';
  }
}
function fillClasses() {
  const w = weeksData.find((x) => x.week === Number($('weekSelect').value));
  $('classSelect').innerHTML = (w ? w.classes : []).map((lop) => `<option value="${esc(lop)}">${esc(lop)}</option>`).join('');
}
async function lookup() {
  $('lookupErr').textContent = '';
  const week = $('weekSelect').value;
  const lop = $('classSelect').value;
  const res = await fetch(`/api/public/class-detail?week=${encodeURIComponent(week)}&lop=${encodeURIComponent(lop)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { $('lookupErr').textContent = data.error || 'Không tra cứu được'; return; }
  const r = data.row;
  const sdbTotal = r.sdbPoints + (r.hasMuc8 ? (r.muc8Points ?? 0) : 0);
  $('resultCard').hidden = false;
  const isNewest = weeksData.length && Number(data.week) === weeksData[weeksData.length - 1].week;
  $('resultTitle').innerHTML = `Lớp ${esc(r.lop)} — <strong>Tuần ${data.week}</strong>${isNewest ? ' (tuần mới nhất)' : ''}`;
  $('resultSummary').innerHTML =
    `GVCN: <strong>${esc(data.gvcn || '')}</strong><br>` +
    `Điểm TNXK: <strong>${r.tnxkPoints}</strong> · Điểm SĐB: <strong>${sdbTotal}</strong>${r.bonusPoints ? ` · Điểm cộng: <strong>+${r.bonusPoints}</strong>` : ''} · ` +
    `Tổng điểm: <strong>${r.total}</strong> · Vị thứ toàn trường tuần hiện tại: <strong>${r.rank}</strong>${r.danhGia ? ` · <strong>${esc(r.danhGia)}</strong>` : ''}` +
    (data.cumulative ? `<br><span style="color:#dc2626">Tổng điểm đến hết tuần ${data.cumulative.upto}: <strong>${data.cumulative.total}</strong> · Vị thứ toàn trường: <strong>${data.cumulative.rank}</strong></span>` : '') +
    (r.warnings && r.warnings.length ? r.warnings.map((w) => `<div class="warn">⚠ ${esc(w)}</div>`).join('') : '');
  // Chỉ hiện 2 cụm: TNXK và Sổ đầu bài — mỗi cụm ghi rõ số lỗi, tổng điểm
  // trừ và học sinh vi phạm; KHÔNG hiện người nhập (anh Sinh chốt).
  const entryRow = (e) => {
    const names = (e.students || []).length ? ` — Học sinh: <strong>${esc(e.students.join(', '))}</strong>` : '';
    return `<div class="entry-row">
      <div>${esc(e.violationName)}${names} <span class="badge">${e.points == null ? 'chờ chốt' : e.points + ' điểm'}</span></div>
      <div class="meta">Số lượng ${e.qty}${e.note ? ` · ${esc(e.note)}` : ''}</div>
    </div>`;
  };
  const cluster = (title, list, extraRow, extraPoints) => {
    const subtotal = list.reduce((s, e) => s + (e.points || 0), 0) + (extraPoints || 0);
    const count = list.length + (extraRow ? 1 : 0);
    if (!count) return `<div class="cluster"><div class="cluster-title">${title} — chưa có lỗi nào</div></div>`;
    return `<div class="cluster"><div class="cluster-title">${title} — ${count} lỗi · trừ ${Math.abs(subtotal)} điểm</div>`
      + list.map(entryRow).join('') + (extraRow || '') + '</div>';
  };
  const muc8Row = r.hasMuc8 ? `<div class="entry-row">
      <div>Không nộp sổ đầu bài (Mục 8) <span class="badge">${r.muc8Points == null ? 'chờ chốt' : r.muc8Points + ' điểm'}</span></div>
      <div class="meta">Trừ bằng tổng điểm trừ cao nhất của tuần</div>
    </div>` : '';
  const bonusHtml = (data.bonus && data.bonus.length)
    ? `<div class="cluster"><div class="cluster-title">Điểm cộng — +${data.bonus.reduce((s, b) => s + b.points, 0)} điểm</div>`
      + data.bonus.map((b) => `<div class="entry-row"><div>${esc(b.reason)} <span class="badge">+${b.points} điểm</span></div></div>`).join('') + '</div>'
    : '';
  $('resultEntries').innerHTML = (data.entries.length || r.hasMuc8
    ? cluster('TNXK', data.entries.filter((e) => e.source === 'TNXK'), '', 0)
      + cluster('Sổ đầu bài', data.entries.filter((e) => e.source === 'SDB'), muc8Row, r.hasMuc8 ? (r.muc8Points || 0) : 0)
    : '<p class="muted">Tuần này lớp chưa có vi phạm nào được ghi nhận.</p>') + bonusHtml;
  loadOnthi(lop, week);
}
// ----- Vắng ôn thi TN của lớp THEO TUẦN đang xem (bạn chốt 10/12/2026 —
// không phải 30 ngày). GV dạy điểm danh ở /on-thi, hiện về đây cho GVCN.
async function loadOnthi(lop, week) {
  const card = $('onthiCard');
  // Chỉ lớp 12 ôn thi TN — khối 10/11 không hiện thẻ này (bạn chốt 11/12/2026).
  if (!String(lop).startsWith('12')) { card.hidden = true; return; }
  try {
    const res = await fetch(`/api/public/onthi/class-absences?lop=${encodeURIComponent(lop)}&week=${encodeURIComponent(week)}`);
    const data = await res.json();
    const list = data.absences || [];
    card.hidden = false;
    $('onthiTitle').textContent = `Vắng ôn thi TN — Lớp ${lop} (tuần ${data.week})`;
    $('onthiBody').innerHTML = list.length
      ? list.map((a) => `<div class="entry-row"><div><strong>${esc(a.group || a.subject)}</strong> — buổi ${esc(a.buoi)}, ngày ${esc(a.date.split('-').reverse().join('/'))}</div><div class="meta">Vắng: <strong>${(a.items || []).map((x) => `${esc(x.name)} (${esc(x.loai)}${x.lyDo ? ': ' + esc(x.lyDo) : ''})`).join(', ')}</strong></div></div>`).join('')
      : `<p class="muted">Tuần ${data.week} không có học sinh nào của lớp vắng buổi ôn thi.</p>`;
  } catch { card.hidden = true; }
}
// ----- Tab Kết quả toàn trường: bảng điểm trừ + vị thứ của tuần mới nhất -----
async function loadSchool() {
  $('schoolErr').textContent = '';
  try {
    const res = await fetch('/api/public/school-week');
    const data = await res.json();
    if (!data.week || !data.rows.length) {
      $('schoolTitle').textContent = 'Kết quả toàn trường';
      $('schoolTable').innerHTML = '';
      $('schoolErr').textContent = 'Chưa có tuần nào đã khoá.';
      return;
    }
    $('schoolTitle').textContent = `Kết quả toàn trường — Tuần ${data.week}${data.locked ? ' (đã khoá)' : ''} — tuần mới nhất`;
    $('schoolTable').innerHTML = '<tr><th>Lớp</th><th>Điểm trừ</th><th>Vị thứ</th></tr>' +
      data.rows.map((r) => `<tr class="${r.rank <= 3 ? 'top3' : ''}"><td><strong>${esc(r.lop)}</strong></td><td>${r.total}</td><td>${r.rank}</td></tr>`).join('');
  } catch { $('schoolErr').textContent = 'Không tải được kết quả toàn trường.'; }
}
function showTcTab(id) {
  document.querySelectorAll('[data-tctab]').forEach((b) => b.classList.toggle('active', b.dataset.tctab === id));
  $('tabLookup').hidden = id !== 'lookup';
  $('tabSchool').hidden = id !== 'school';
  if (id === 'school') loadSchool();
}
document.addEventListener('DOMContentLoaded', () => {
  $('weekSelect').addEventListener('change', fillClasses);
  $('btnLookup').addEventListener('click', lookup);
  document.querySelectorAll('[data-tctab]').forEach((b) => b.addEventListener('click', () => showTcTab(b.dataset.tctab)));
  loadWeeks().catch(() => { $('lookupErr').textContent = 'Không tải được danh sách tuần.'; });
});
