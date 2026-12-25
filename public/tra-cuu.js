'use strict';
/* Trang tra cứu công khai cho GVCN: chọn tuần + lớp -> chỉ xem lớp đó. */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let weeksData = [];
let me = null;
let sessionTimer = null;

// ----- Đăng nhập / đăng kí GVCN (bạn chốt 13/12/2026) -----
async function checkMe() {
  try {
    const res = await fetch('/api/me');
    if (!res.ok) return setLoggedOut();
    const data = await res.json();
    if (data.user.role !== 'gvcn') return setLoggedOut(); // quản trị xem như khách, muốn xem lũy kế phải đăng nhập TK GVCN
    me = data.user;
    $('loginForm').hidden = true;
    $('securityNote').hidden = true;
    $('loggedInfo').hidden = false;
    $('authTitle').textContent = me.role === 'gvcn' ? `Lỗi lũy kế của học sinh — Lớp ${me.lop}` : 'Lỗi lũy kế của học sinh';
    $('lookupCard').hidden = false;
    $('meName').textContent = me.displayName;
    $('meClass').textContent = me.role === 'admin' ? '(quản trị — mọi lớp)' : me.lop;
    // Ô chọn lớp ở ngoài vẫn chọn lớp khác xem điểm trừ như khách;
    // chỉ lỗi lũy kế trong ô GVCN mới khóa lớp mình.
  } catch { setLoggedOut(); }
}
function setLoggedOut() {
  me = null;
  clearInterval(sessionTimer);
  $('loginForm').hidden = false;
  $('securityNote').hidden = false;
  $('loggedInfo').hidden = true;
  $('authTitle').textContent = 'Đăng nhập GVCN';
  $('overlayResult').innerHTML = '';
  $('classSelect').disabled = false;
  if (typeof fillClasses === 'function' && weeksData.length) fillClasses();
  $('resultCard').hidden = true;
  $('studentsCard').hidden = true;
  $('onthiCard').hidden = true;
}
let loginBusy = false;
async function doLogin() {
  if (loginBusy) return;
  loginBusy = true;
  const btn = $('btnLogin');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Đang đăng nhập…';
  $('loginErr').textContent = '';
  try {
    const res = await fetch('/api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: $('loginUser').value.trim(), password: $('loginPass').value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { $('loginErr').textContent = data.error || 'Đăng nhập không được'; return; }
    $('loginPass').value = '';
    await loadWeeks().catch(() => {});
    await checkMe();
    if (me) { showResultInOverlay(); }
  } catch { $('loginErr').textContent = 'Không kết nối được máy chủ, thầy/cô thử lại giúp em.'; }
  finally {
    loginBusy = false;
    btn.disabled = false;
    btn.textContent = 'Đăng nhập';
  }
}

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
  const cur = $('classSelect').value;
  $('classSelect').innerHTML = '<option value="">Chọn lớp</option>' + (w ? w.classes : []).map((lop) => `<option value="${esc(lop)}">${esc(lop)}</option>`).join('');
  if (cur) $('classSelect').value = cur;
}
async function showResultInOverlay() {
  $('overlayResult').innerHTML = '<p class="muted" style="margin-top:12px"><span class="spinner" style="border-color:rgba(3,105,161,.3);border-top-color:#0369a1"></span>Đang tải, thầy/cô chờ một chút…</p>';
  const keep = $('classSelect').value;
  if (me && me.lop) $('classSelect').value = me.lop;
  await lookup();
  if (keep) $('classSelect').value = keep;
  const parts = ['studentsCard']
    .filter((id) => !$(id).hidden)
    .map((id) => `<div class="card" style="margin-top:12px">${$(id).innerHTML}</div>`);
  $('overlayResult').innerHTML = parts.join('') || '<p class="muted">Thầy/cô chọn lớp ở ngoài trước rồi ấn Bỏ qua để xem lỗi lũy kế.</p>';
  $('overlayResult').scrollIntoView({ behavior: 'smooth' });
}
async function lookup() {
  $('lookupErr').textContent = '';
  $('lookupLoading').hidden = false;
  const week = $('weekSelect').value;
  const lop = $('classSelect').value;
  if (!lop) { $('lookupLoading').hidden = true; $('resultCard').hidden = true; $('studentsCard').hidden = true; $('onthiCard').hidden = true; return; }
  const res = await fetch(`/api/public/class-detail?week=${encodeURIComponent(week)}&lop=${encodeURIComponent(lop)}`);
  const data = await res.json().catch(() => ({}));
  $('lookupLoading').hidden = true;
  if (res.status === 401) { setLoggedOut(); $('gvcnOverlay').style.display = 'flex'; $('loginErr').textContent = 'Chi tiết vi phạm chỉ GVCN của lớp xem được — thầy/cô đăng nhập giúp em.'; return; }
  if (!res.ok) { $('lookupErr').textContent = data.error || 'Không tra cứu được'; return; }
  const r = data.row;
  const sdbTotal = r.sdbPoints + (r.hasMuc8 ? (r.muc8Points ?? 0) : 0);
  $('resultCard').hidden = false;
  const isNewest = weeksData.length && Number(data.week) === weeksData[weeksData.length - 1].week;
  $('resultTitle').innerHTML = `Lớp ${esc(r.lop)} — <strong>Tuần ${data.week}</strong>${isNewest ? ' (tuần mới nhất)' : ''}`;
  $('resultSummary').innerHTML =
    `GVCN: <strong>${esc(data.gvcn || '')}</strong><br>` +
    `Tổng điểm trừ: <strong>${r.total}</strong> · Vị thứ toàn trường tuần hiện tại: <strong>${r.rank}</strong>${r.danhGia ? ` · <strong>${esc(r.danhGia)}</strong>` : ''}` +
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
    return `<div class="cluster"><div class="cluster-title">${title}</div>`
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
    : '<p class="muted">Tuần này lớp chưa có vi phạm nào được ghi nhận.</p>') + bonusHtml
    + (data.cumulative ? `<p style="color:#0369A1;font-weight:700;text-transform:uppercase;margin-top:14px;background:#dcfce7;padding:10px 12px;border-radius:10px">Tổng điểm đến hết tuần ${data.cumulative.upto}: <strong style="color:#dc2626">${data.cumulative.total}</strong> · Vị thứ toàn trường: <strong style="color:#dc2626">${data.cumulative.rank}</strong></p>` : '');
  // Vi phạm theo từng học sinh để xếp hạnh kiểm.
  const studs = (data.students || []).filter((s) => s.count > 0);
  $('studentsCard').hidden = !(data.students || []).length;
  $('studentsBody').innerHTML = studs.length
    ? studs.map((s) => `<div class="entry-row"><div><strong>${esc(s.name)}</strong> <span class="badge">${s.count} lần · ${s.points} điểm</span></div><div class="meta">${s.items.map((i) => `Tuần ${i.week}: ${esc(i.violation)}${i.points == null ? '' : ` (${i.points})`}`).join(' · ')}</div></div>`).join('')
    : '<p class="muted">Chưa học sinh nào của lớp có vi phạm trong các tuần đã khoá.</p>';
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
  $('schoolLoading').hidden = false;
  try {
    const res = await fetch('/api/public/school-week');
    const data = await res.json();
    if (!data.week || !data.rows.length) {
      $('schoolTitle').textContent = 'Kết quả toàn trường';
      $('schoolTable').innerHTML = '';
      $('schoolErr').textContent = 'Chưa có tuần nào đã khoá.';
      $('schoolLoading').hidden = true;
      return;
    }
    $('schoolTitle').textContent = `Kết quả toàn trường — Tuần ${data.week}${data.locked ? ' (đã khoá)' : ''} — tuần mới nhất`;
    $('schoolTable').innerHTML = '<tr><th>Lớp</th><th>Điểm trừ</th><th>Vị thứ</th></tr>' +
      data.rows.map((r) => `<tr class="${r.rank <= 3 ? 'top3' : ''}"><td><strong>${esc(r.lop)}</strong></td><td>${r.total}</td><td>${r.rank}</td></tr>`).join('');
  } catch { $('schoolErr').textContent = 'Không tải được kết quả toàn trường.'; }
  $('schoolLoading').hidden = true;
}
function showTcTab(id) {
  // Tab GVCN ở cuối: ấn vào mở CỬA SỔ riêng đăng nhập/đăng kí, giao diện
  // còn lại giữ nguyên như mọi khi (bạn chốt 13/12/2026).
  if (id === 'gvcn') { $('gvcnOverlay').style.display = 'flex'; if (me) showResultInOverlay(); return; }
  document.querySelectorAll('[data-tctab]').forEach((b) => b.classList.toggle('active', b.dataset.tctab === id));
  $('tabLookup').hidden = id !== 'lookup';
  $('tabSchool').hidden = id !== 'school';
  if (id === 'school') loadSchool();
}
document.addEventListener('DOMContentLoaded', async () => {
  $('weekSelect').addEventListener('change', () => { if (!me || me.role === 'admin') fillClasses(); lookup(); });
  $('classSelect').addEventListener('change', lookup);
  $('btnLogin').addEventListener('click', doLogin);
  document.querySelectorAll('[data-eye]').forEach((b) => b.addEventListener('click', () => {
    const inp = $(b.dataset.eye);
    inp.type = inp.type === 'password' ? 'text' : 'password';
    b.textContent = inp.type === 'password' ? '👁' : '🙈';
  }));
  $('btnToggleChange').addEventListener('click', () => { $('changePassBox').hidden = !$('changePassBox').hidden; });
  $('btnChangePass').addEventListener('click', async () => {
    $('changePassErr').textContent = ''; $('changePassOk').textContent = '';
    const res = await fetch('/api/change-password', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPassword: $('oldPass').value, newPassword: $('newPass').value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { $('changePassErr').textContent = data.error || 'Đổi mật khẩu không được'; return; }
    $('oldPass').value = ''; $('newPass').value = '';
    $('changePassOk').textContent = 'Đã đổi mật khẩu.';
    $('changePassBox').hidden = true;
    showResultInOverlay();
  });
  $('btnLogout').addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' }).catch(() => {});
    setLoggedOut();
  });
  document.querySelectorAll('[data-tctab]').forEach((b) => b.addEventListener('click', () => showTcTab(b.dataset.tctab)));
  $('btnCloseGvcn').addEventListener('click', () => { $('gvcnOverlay').style.display = 'none'; });
  $('gvcnOverlay').addEventListener('click', (e) => { if (e.target === $('gvcnOverlay')) $('gvcnOverlay').style.display = 'none'; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('gvcnOverlay').style.display = 'none'; });
  await loadWeeks().catch(() => { $('lookupErr').textContent = 'Không tải được danh sách tuần.'; });
  await checkMe();
  if (weeksData.length) lookup();
});

// Điểm danh ngoại khóa (18/12/2026): ai vào cũng điểm danh được.
(function () {
  const $id = (id) => document.getElementById(id);
  if (!$id('btnActOpen')) return;
  const currentAct = () => (window._acts || []).find((x) => x.id === $id('actSelect').value);
  // Hoạt động đã khoá: hiện rõ trạng thái, khóa ô số/tên và nút lưu;
  // chọn hoạt động khác chưa khoá thì mở lại (25/12/2026).
  const syncActClosed = () => {
    const a = currentAct();
    const closed = !!(a && a.closed);
    if ($id('actClosed')) $id('actClosed').hidden = !closed;
    ['actP', 'actKp', 'actNamesP', 'actNamesKp'].forEach((id) => { $id(id).disabled = closed; });
    $id('btnActSave').disabled = closed;
    $id('btnActSave').textContent = closed ? 'Đã khoá' : 'Lưu điểm danh';
    return closed;
  };
  $id('btnActOpen').addEventListener('click', async () => {
    $id('actOverlay').style.display = 'flex';
    $id('actErr2').textContent = ''; $id('actOk').textContent = '';
    try {
      const r = await fetch('/api/public/activities').then((x) => x.json());
      $id('actSelect').innerHTML = (r.activities || []).length
        ? r.activities.map((a) => `<option value="${a.id}">${a.name} (lưu lỗi tuần ${a.week})${a.closed ? ' — đã khoá' : ''}</option>`).join('')
        : '<option value="">Chưa có hoạt động nào</option>';
      $id('actClass').innerHTML = '<option value="">Chọn lớp</option>' + (r.classes || []).map((c) => `<option>${c}</option>`).join('');
      window._acts = r.activities || [];
      const fill = () => {
        const a = currentAct();
        const rec = a && a.records && a.records[$id('actClass').value];
        $id('actP').value = rec ? rec.p : ''; $id('actKp').value = rec ? rec.kp : '';
        $id('actNamesP').value = rec ? (rec.namesP || '') : ''; $id('actNamesKp').value = rec ? (rec.namesKp || '') : '';
        $id('actErr2').textContent = '';
        const closed = syncActClosed();
        $id('actOk').textContent = rec
          ? (closed ? 'Lớp này đã điểm danh.' : 'Lớp này đã điểm danh, sửa rồi lưu lại sẽ cập nhật.')
          : '';
      };
      $id('actSelect').onchange = fill; $id('actClass').onchange = fill;
      fill();
    } catch { $id('actErr2').textContent = 'Không tải được danh sách hoạt động'; }
  });
  const countNames = (t) => t.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean).length;
  $id('actNamesP').addEventListener('input', () => { const n = countNames($id('actNamesP').value); if (n) $id('actP').value = n; });
  $id('actNamesKp').addEventListener('input', () => { const n = countNames($id('actNamesKp').value); if (n) $id('actKp').value = n; });
  $id('btnCloseAct').addEventListener('click', () => { $id('actOverlay').style.display = 'none'; });
  $id('btnActSave').addEventListener('click', async () => {
    if (syncActClosed()) { $id('actErr2').textContent = 'Hoạt động này đã khoá điểm danh'; return; }
    const btn = $id('btnActSave');
    // Chỉ cần đánh số vào ô vắng có phép (hoặc không phép) là lưu được:
    // ô còn lại để trống coi như 0, tên học sinh không bắt buộc (20/12/2026).
    btn.disabled = true; btn.textContent = 'Đang lưu...';
    $id('actErr2').textContent = ''; $id('actOk').textContent = '';
    try {
      const r = await fetch('/api/public/activities/attendance', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activityId: $id('actSelect').value, lop: $id('actClass').value, p: $id('actP').value, kp: $id('actKp').value, namesP: $id('actNamesP').value, namesKp: $id('actNamesKp').value }) }).then((x) => x.json());
      if (r.error) throw new Error(r.error);
      $id('actOk').textContent = `Đã lưu vắng lớp ${r.lop}, lỗi trừ vào tuần ${r.week}.`;
      $id('actP').value = ''; $id('actKp').value = ''; $id('actNamesP').value = ''; $id('actNamesKp').value = '';
    } catch (e) { $id('actErr2').textContent = e.message; }
    syncActClosed();
  });
})();
