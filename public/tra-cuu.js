'use strict';
/* Trang tra cứu công khai cho GVCN: chọn tuần + lớp -> chỉ xem lớp đó. */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let weeksData = [];

async function loadWeeks() {
  const res = await fetch('/api/public/weeks');
  const data = await res.json();
  weeksData = data.weeks || [];
  $('weekSelect').innerHTML = weeksData.map((w) => `<option value="${w.week}">Tuần ${w.week}${w.locked ? ' (đã chốt)' : ''}</option>`).join('');
  if (weeksData.length) {
    $('weekSelect').value = weeksData[weeksData.length - 1].week;
    fillClasses();
  } else {
    $('lookupErr').textContent = 'Chưa có tuần nào có dữ liệu.';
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
  $('resultTitle').textContent = `Lớp ${r.lop} — Tuần ${data.week}`;
  $('resultSummary').innerHTML =
    `GVCN: <strong>${esc(data.gvcn || '')}</strong><br>` +
    `Điểm TNXK: <strong>${r.tnxkPoints}</strong> · Điểm SĐB: <strong>${sdbTotal}</strong> · ` +
    `Tổng điểm: <strong>${r.total}</strong> · Vị thứ toàn trường: <strong>${r.rank}</strong>${r.danhGia ? ` · <strong>${esc(r.danhGia)}</strong>` : ''}` +
    (r.warnings && r.warnings.length ? r.warnings.map((w) => `<div class="warn">⚠ ${esc(w)}</div>`).join('') : '');
  $('resultEntries').innerHTML = data.entries.length ? data.entries.map((e) => {
    const names = (e.students || []).length ? ` — Học sinh: <strong>${esc(e.students.join(', '))}</strong>` : '';
    const when = e.createdAt ? new Date(e.createdAt).toLocaleDateString('vi-VN') : '';
    return `<div class="entry-row">
      <div>[${e.source}] ${esc(e.violationName)}${names} <span class="badge">${e.points == null ? 'chờ chốt' : e.points + ' điểm'}</span></div>
      <div class="meta">Số lượng ${e.qty}${e.note ? ` · ${esc(e.note)}` : ''} · Người nhập: ${esc(e.createdByName || '')} · ${when}</div>
    </div>`;
  }).join('') : '<p class="muted">Tuần này lớp chưa có vi phạm nào được ghi nhận.</p>';
}
document.addEventListener('DOMContentLoaded', () => {
  $('weekSelect').addEventListener('change', fillClasses);
  $('btnLookup').addEventListener('click', lookup);
  loadWeeks().catch(() => { $('lookupErr').textContent = 'Không tải được danh sách tuần.'; });
});
