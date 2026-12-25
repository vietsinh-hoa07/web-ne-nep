'use strict';
/* Giao diện web nề nếp: đăng nhập, nhập phiếu (ô tên HS tự sinh theo số
 * lượng với lỗi theo học sinh), tổng hợp, tài khoản, lớp, bảng điểm trừ. */
const $ = (id) => document.getElementById(id);
const state = {
  me: null, classes: [], allClasses: [], violations: [], weeks: {},
  currentNamHoc: '', week: Number(localStorage.getItem('neNepWeek')) || 12,
  source: 'TNXK', lop: null, violationId: null, editingId: null, reviewMode: false, reviewLop: null, violListOpen: false,
  classYearFilter: '',
  drafts: [], zaloImages: [], zaloSnapshot: null,
  reports: [], reportNew: 0,
  onthiStudents: [], onthiSubjects: [], onthiFlags: 0,
};

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Mục "Điểm cộng phong trào" nằm cuối form Nhập lỗi (sau Lỗi khác), không
// phải lỗi trong bảng điểm trừ — dùng id giả '__bonus__' để chạy chung luồng form.
const viol = () => state.violationId === '__bonus__'
  ? { id: '__bonus__', name: 'Điểm cộng phong trào', bonus: true, per: 'lan', points: 0 }
  : state.violations.find((v) => v.id === state.violationId);
const week = () => state.week;

// ---------- Đăng nhập ----------
let loginBusy = false;
async function doLogin() {
  if (loginBusy) return;
  loginBusy = true;
  const btn = $('btnLogin');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Đang đăng nhập…';
  $('loginErr').textContent = '';
  try {
    const data = await api('/api/login', { method: 'POST', body: { username: $('loginUser').value, password: $('loginPass').value } });
    state.me = data.user;
    await boot();
  } catch (e) { $('loginErr').textContent = e.message; }
  finally {
    loginBusy = false;
    btn.disabled = false;
    btn.textContent = 'Đăng nhập';
  }
}
// Tài khoản quản lý riêng từng tab (hiệu phó/bí thư): perms gồm 'onthi'
// (tab Ôn thi TN) và/hoặc 'reports' (tab Phản ánh HS).
function myPerms() { return (state.me && state.me.perms) || []; }
function isManager() { return state.me && (state.me.role === 'manager' || state.me.role === 'onthi'); }
function permLabel(perms) {
  const parts = [];
  if ((perms || []).includes('onthi')) parts.push('Ôn thi TN');
  if ((perms || []).includes('reports')) parts.push('Phản ánh HS');
  return parts.length ? `Chỉ quản lý ${parts.join(' + ')}` : '';
}
async function boot() {
  const b = await api('/api/bootstrap');
  state.me = b.user; state.classes = b.classes; state.allClasses = b.allClasses || [];
  state.violations = b.violations; state.weeks = b.weeks || {};
  state.currentNamHoc = b.currentNamHoc || '';
  state.reportNew = b.reportNew || 0;
  state.onthiFlags = b.onthiFlags || 0;
  state.gvcnPending = b.gvcnPending || 0;
  state.students = b.students || [];
  if (state.me.role === 'gvcn') {
    // Đang giữ phiên GVCN: hiện ô đăng nhập quản trị/TNXK, không đá sang tra cứu.
    $('loginView').hidden = false; $('appView').hidden = true;
    $('loginErr').textContent = `Đang đăng nhập GVCN (${state.me.username}). Đăng nhập quản trị/TNXK ở đây sẽ thay phiên GVCN. Xem lỗi lũy kế thì vào trang tra cứu.`;
    return;
  }
  $('loginView').hidden = true;
  $('appView').hidden = false;
  $('meName').textContent = state.me.displayName || state.me.username;
  $('meRole').textContent = isManager() ? permLabel(myPerms()) : ({ admin: 'Quản trị', tnxk: 'TNXK' }[state.me.role] || state.me.role);
  $('meLop').textContent = state.me.role === 'tnxk' ? `· phụ trách khối: ${(state.me.khoi || []).join(', ') || 'chưa được gán'}` : '';
  $('weekInput').value = state.week;
  buildTabs();
  if (!isManager()) {
    buildClassGrid(); buildViolations(); buildDetailClassSelect();
    loadMyEntries(); updateAttPreview(); loadDrafts(); refreshReviewOverlay();
  }
  if (state.me.role === 'admin') { buildUsersTab(); buildClassesTab(); buildViolationsTab(); }
  showTab(state.me.role === 'admin' ? 'summary'
    : isManager() ? (myPerms().includes('onthi') ? 'onthi' : 'reports') : 'entry');
  if (state.me.role === 'admin') loadSummary();
}
// Icon nhiều màu cho 6 tab chính (bạn chốt 04/12/2026 — ô icon, icon ở
// trên, chữ ở dưới, 3 ô/hàng như web thi).
const TAB_ICONS = {
  entry: '<svg viewBox="0 0 24 24"><path d="M14.5 4.6l4.9 4.9L8.6 20.3H3.7v-4.9L14.5 4.6z" fill="#F59E0B"/><path d="M13.4 3.5a1.6 1.6 0 0 1 2.3 0l4.8 4.8a1.6 1.6 0 0 1-2.3 2.3l-4.8-4.8a1.6 1.6 0 0 1 0-2.3z" fill="#EC4899"/><path d="M3.7 20.3l1-3.7 2.9 2.9-3.9.8z" fill="#0369A1"/></svg>',
  summary: '<svg viewBox="0 0 24 24"><rect x="4" y="12" width="4.4" height="7.5" rx="1" fill="#22C55E"/><rect x="9.8" y="5" width="4.4" height="14.5" rx="1" fill="#0EA5E9"/><rect x="15.6" y="9" width="4.4" height="10.5" rx="1" fill="#F59E0B"/></svg>',
  cumulative: '<svg viewBox="0 0 24 24"><path d="M6 3h12v2h3v3a5 5 0 0 1-5 5h-.4A6 6 0 0 1 13 15.9V18h3v3H8v-3h3v-2.1A6 6 0 0 1 8.4 13H8a5 5 0 0 1-5-5V5h3V3zm-1 4v1a3 3 0 0 0 3 3V7H5zm14 0h-3v4a3 3 0 0 0 3-3V7z" fill="#F59E0B"/><path d="M8 21h8v-1.6H8V21z" fill="#B45309"/></svg>',
  users: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4.2" fill="#F59E0B"/><path d="M3.5 21v-1.2c0-4.3 3.8-6.8 8.5-6.8s8.5 2.5 8.5 6.8V21h-17z" fill="#8B5CF6"/></svg>',
  classes: '<svg viewBox="0 0 24 24"><circle cx="4" cy="6.2" r="1.7" fill="#EF4444"/><circle cx="4" cy="12" r="1.7" fill="#F59E0B"/><circle cx="4" cy="17.8" r="1.7" fill="#22C55E"/><rect x="8" y="5" width="13" height="2.4" rx="1.2" fill="#64748B"/><rect x="8" y="10.8" width="13" height="2.4" rx="1.2" fill="#64748B"/><rect x="8" y="16.6" width="13" height="2.4" rx="1.2" fill="#64748B"/></svg>',
  violations: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" fill="#fff" stroke="#0EA5E9" stroke-width="1.8"/><path d="M3 9h18M9 9v11" stroke="#0EA5E9" stroke-width="1.8" fill="none"/><circle cx="15.5" cy="14.8" r="3.4" fill="#EF4444"/><path d="M13.9 14.8h3.2" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>',
  reports: '<svg viewBox="0 0 24 24"><rect x="2.5" y="5" width="19" height="14" rx="2.5" fill="#0EA5E9"/><path d="M4 7l8 6 8-6" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round"/><circle cx="19" cy="5" r="3.6" fill="#EF4444" stroke="#fff" stroke-width="1.4"/></svg>',
  evaluation: '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5" fill="#E0F2FE" stroke="#0EA5E9" stroke-width="2"/><path d="M15.5 15.5 21 21" stroke="#0369A1" stroke-width="2.6" stroke-linecap="round"/><path d="M7.5 12.5v-2M10.5 12.5V8M13.5 12.5v-3.5" stroke="#F59E0B" stroke-width="1.8" stroke-linecap="round"/></svg>',
  onthi: '<svg viewBox="0 0 24 24"><path d="M12 4 1.5 9.2 12 14.4l8-4v6.1h2V9.2L12 4z" fill="#0369A1"/><path d="M5.5 11.6v4.2c0 1.8 2.9 3.2 6.5 3.2s6.5-1.4 6.5-3.2v-4.2l-6.5 3.2-6.5-3.2z" fill="#0EA5E9"/><path d="M21 9.8v5.4" stroke="#F59E0B" stroke-width="1.8" stroke-linecap="round"/></svg>',
};
function buildTabs() {
  const tabs = [];
  if (['tnxk', 'admin'].includes(state.me.role)) tabs.push(['entry', 'Nhập lỗi']);
  if (isManager()) {
    if (myPerms().includes('reports')) tabs.push(['reports', 'Phản ánh HS']);
    if (myPerms().includes('onthi')) tabs.push(['onthi', 'Ôn thi TN']);
  }
  if (state.me.role === 'admin') {
    tabs.push(['summary', 'Tổng hợp tuần'], ['cumulative', 'Tổng điểm<small class="tabsub">HSTXVP</small>'], ['evaluation', 'Đánh giá và tổng hợp'], ['users', 'Tài khoản'], ['classes', 'Danh sách lớp'], ['violations', 'Bảng điểm trừ'], ['reports', 'Phản ánh HS'], ['onthi', 'Ôn thi TN']);
  }
  $('tabbar').innerHTML = tabs.map(([id, label]) => `<button class="tabbtn" data-tab="${id}">${TAB_ICONS[id] || ''}<span>${label}</span></button>`).join('');
  document.querySelectorAll('#tabbar .tabbtn').forEach((btn) => btn.addEventListener('click', () => showTab(btn.dataset.tab)));
  updateReportBadge();
  updateOnthiBadge();
  updateGvcnBadge();
  startReportPoll();
}
// Chấm đỏ + số phản ánh CHƯA xử lý trên ô tab Phản ánh HS (chỉ admin có tab này)
let reportPollStarted = false;
function startReportPoll() {
  if (reportPollStarted) return; reportPollStarted = true;
  setInterval(async () => {
    try {
      const b = await api('/api/bootstrap');
      const n = b.reportNew || 0;
      if (n > state.reportNew) {
        const el = document.createElement('div');
        el.textContent = `Có ${n - state.reportNew} phản ánh học sinh mới — ấn để xem`;
        el.style.cssText = 'position:fixed;left:12px;right:12px;bottom:16px;z-index:99;background:#dc2626;color:#fff;font-weight:700;text-align:center;padding:14px;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,.3);cursor:pointer';
        el.onclick = () => { el.remove(); showTab('reports'); window.scrollTo({ top: 0, behavior: 'smooth' }); };
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 30000);
      }
      state.reportNew = n; updateReportBadge();
      state.onthiFlags = b.onthiFlags || 0; updateOnthiBadge();
    } catch {}
  }, 43200000);
}
function updateReportBadge() {
  const btn = document.querySelector('#tabbar .tabbtn[data-tab="reports"]');
  if (!btn) return;
  const old = btn.querySelector('.tabbadge');
  if (old) old.remove();
  if (state.reportNew > 0) btn.insertAdjacentHTML('beforeend', `<span class="tabbadge">${state.reportNew}</span>`);
}
// Chấm đỏ + số HS bị báo nghỉ học chờ xử lý trên ô tab Ôn thi TN
function updateOnthiBadge() {
  const btn = document.querySelector('#tabbar .tabbtn[data-tab="onthi"]');
  if (!btn) return;
  const old = btn.querySelector('.tabbadge');
  if (old) old.remove();
  if (state.onthiFlags > 0) btn.insertAdjacentHTML('beforeend', `<span class="tabbadge">${state.onthiFlags}</span>`);
}
function showTab(id) {
  document.querySelectorAll('#tabbar .tabbtn').forEach((b) => b.classList.toggle('active', b.dataset.tab === id));
  document.querySelectorAll('.tabpage').forEach((pg) => { pg.hidden = pg.id !== `tab-${id}`; });
  setupTabSections();
  if (id === 'summary') { loadSummary(); loadActivities(); }
  if (id === 'cumulative') loadCumulative();
  if (id === 'evaluation') loadEvaluation();
  if (id === 'users') loadSnapshots();
  if (id === 'reports') loadReports();
  if (id === 'onthi') loadOnthiAdmin();
}

// ---------- Tab Phản ánh HS (chỉ quản trị) ----------
const REP_STATUS = { new: ['Chưa xử lý', '#EF4444'], processing: ['Đang xử lý', '#F59E0B'], done: ['Đã xử lý', '#22C55E'] };
const REP_TRUONG = { chinh: 'Trường chính', 'phan-hieu': 'Phân hiệu', '': 'Không ghi trường' };
async function loadReports() {
  if (!state.me || (state.me.role !== 'admin' && !myPerms().includes('reports'))) return;
  if (!state.repBound) {
    state.repBound = true;
    $('repFilterStatus').addEventListener('change', renderReports);
    $('repFilterTruong').addEventListener('change', renderReports);
    $('btnReloadReports').addEventListener('click', loadReports);
  }
  $('reportErr').textContent = '';
  try {
    const data = await api('/api/admin/reports');
    state.reports = data.reports || [];
    state.reportNew = state.reports.filter((r) => r.status === 'new').length;
    updateReportBadge();
    renderReports();
  } catch (e) { $('reportErr').textContent = e.message; }
}
function renderReports() {
  const fs = $('repFilterStatus').value;
  const ft = $('repFilterTruong').value;
  const list = (state.reports || []).filter((r) =>
    (!fs || r.status === fs) && (!ft || (ft === 'none' ? !r.truong : r.truong === ft)));
  $('reportList').innerHTML = list.length ? list.map((r) => {
    const [stText, stColor] = REP_STATUS[r.status] || REP_STATUS.new;
    const when = new Date(r.at).toLocaleString('vi-VN');
    const media = (r.media || []).map((m, i) => {
      if (m.link) return m.kind === 'image'
        ? `<a href="${esc(m.link)}" target="_blank"><img src="${esc(m.link)}" alt="Ảnh đính kèm" loading="lazy"></a>`
        : `<video controls preload="metadata" src="${esc(m.link)}"></video>`;
      return m.kind === 'image'
        ? `<a href="/api/admin/reports/${r.id}/media/${i}" target="_blank"><img src="/api/admin/reports/${r.id}/media/${i}" alt="Ảnh đính kèm" loading="lazy"></a>`
        : `<video controls preload="metadata" src="/api/admin/reports/${r.id}/media/${i}"></video>`;
    }).join('');
    return `<div class="repitem">
      <div class="flex rephead" data-rep-toggle="${r.id}" style="justify-content:space-between;cursor:pointer">
        <strong>${esc(r.code)} ${r.status !== 'new' ? '<span class="muted" style="font-weight:400">▸</span>' : ''}</strong>
        <span class="repstatus" style="background:${stColor}">${stText}</span>
      </div>
      <div class="repbody" ${r.status !== 'new' ? 'hidden' : ''}>
      <p class="muted" style="margin:4px 0">${when} · ${REP_TRUONG[r.truong] ?? ''}${r.category ? ' · ' + esc(r.category) : ''}</p>
      <p style="margin:4px 0">${(r.name || r.lop) ? `<strong>${esc(r.name || 'Không ghi tên')}</strong>${r.lop ? ' — lớp ' + esc(r.lop) : ''}` : '<span class="muted">Học sinh ẩn danh (không ghi tên, lớp)</span>'}</p>
      <p style="margin:6px 0; white-space:pre-wrap">${esc(r.content)}</p>
      ${media ? `<div class="repmedia">${media}</div>` : ''}
      ${r.videoLink ? `<p style="margin:4px 0">🎬 Video: <a href="${esc(r.videoLink)}" target="_blank" rel="noopener">${esc(r.videoLink)}</a></p>` : ''}
      <label>Trạng thái</label>
      <select data-rep-status="${r.id}">
        <option value="new" ${r.status === 'new' ? 'selected' : ''}>Chưa xử lý</option>
        <option value="processing" ${r.status === 'processing' ? 'selected' : ''}>Đang xử lý</option>
        <option value="done" ${r.status === 'done' ? 'selected' : ''}>Đã xử lý</option>
      </select>
      <label>Trả lời học sinh (em tra bằng mã tra cứu sẽ đọc được)</label>
      <textarea data-rep-reply="${r.id}" rows="2" placeholder="Ví dụ: Thầy đã tiếp nhận, đang xác minh...">${esc(r.reply || '')}</textarea>
      <div class="flex">
        <button class="btn primary" data-rep-save="${r.id}">Lưu</button>
        <button class="btn danger" data-rep-del="${r.id}">Xoá phản ánh</button>
      </div>
      </div>
    </div>`;
  }).join('') : '<p class="muted">Chưa có phản ánh nào khớp bộ lọc.</p>';
  document.querySelectorAll('[data-rep-toggle]').forEach((h) => h.addEventListener('click', () => {
    const body = h.closest('.repitem').querySelector('.repbody');
    body.hidden = !body.hidden;
  }));
  document.querySelectorAll('[data-rep-status]').forEach((sel) => sel.addEventListener('change', () => {
    const chip = sel.closest('.repitem').querySelector('.repstatus');
    const [stText, stColor] = REP_STATUS[sel.value] || REP_STATUS.new;
    chip.textContent = stText; chip.style.background = stColor;
  }));
  document.querySelectorAll('[data-rep-save]').forEach((b) => b.addEventListener('click', () => saveReport(b.dataset.repSave, b)));
  document.querySelectorAll('[data-rep-del]').forEach((b) => b.addEventListener('click', () => deleteReport(b.dataset.repDel)));
}
async function saveReport(id, btn) {
  const status = document.querySelector(`[data-rep-status="${id}"]`).value;
  const reply = document.querySelector(`[data-rep-reply="${id}"]`).value;
  // Phải có phản hồi rõ khi lưu: nút hiện "Đang lưu..." rồi "Đã lưu ✓"
  // (bạn báo qua video 07/12/2026: bấm Lưu mà không thấy gì, không biết
  // đã lưu hay chưa). Cập nhật tại chỗ, không tải lại cả danh sách để
  // khỏi mất vị trí đang xem.
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Đang lưu...';
  $('reportErr').textContent = '';
  try {
    await api(`/api/admin/reports/${id}`, { method: 'PATCH', body: { status, reply } });
    const r = (state.reports || []).find((x) => x.id === id);
    if (r) { r.status = status; r.reply = reply; }
    state.reportNew = (state.reports || []).filter((x) => x.status === 'new').length;
    updateReportBadge();
    const chip = btn.closest('.repitem')?.querySelector('.repstatus');
    if (chip) {
      const [stText, stColor] = REP_STATUS[status] || REP_STATUS.new;
      chip.textContent = stText;
      chip.style.background = stColor;
    }
    btn.textContent = 'Đã lưu ✓';
    if (status !== 'new') setTimeout(() => { const bd = btn.closest('.repitem')?.querySelector('.repbody'); if (bd) bd.hidden = true; }, 1200);
    setTimeout(() => { btn.disabled = false; btn.textContent = oldText; }, 1800);
  } catch (e) {
    btn.disabled = false;
    btn.textContent = oldText;
    $('reportErr').textContent = e.message;
  }
}
async function deleteReport(id) {
  if (!confirm('Xoá hẳn phản ánh này? Không khôi phục được.')) return;
  try {
    await api(`/api/admin/reports/${id}`, { method: 'DELETE' });
    await loadReports();
  } catch (e) { $('reportErr').textContent = e.message; }
}

// ---------- Tab Ôn thi TN (chỉ quản trị: thêm/bớt HS, xử lý báo nghỉ
// học, tổng hợp vắng theo ngày; GV điểm danh ở trang công khai /on-thi) --
// Các mục trong tab Ôn thi TN đánh số và ẩn/hiện khi cần, ấn vào tiêu đề
// để mở/thu như web thi thử (bạn yêu cầu 10/12/2026). Mặc định thu gọn.
function setupOnthiSections() {
  document.querySelectorAll('#tab-onthi > .card').forEach((card, i) => {
    const h = card.querySelector('h3');
    if (!h || h.dataset.otsec) return;
    h.dataset.otsec = String(i + 1);
    // Tiêu đề trong HTML đã có số sẵn (vd "1. 🎓 ...") — bỏ số cũ trước
    // khi gắn số theo thứ tự thẻ, tránh đánh số hai lần "1. 1. ...".
    h.dataset.baseTitle = `${i + 1}. ${h.textContent.replace(/^\s*\d+\.\s*/, '')}`;
    h.textContent = h.dataset.baseTitle;
    const body = document.createElement('div');
    body.hidden = true;
    while (h.nextSibling) body.appendChild(h.nextSibling);
    card.appendChild(body);
    const arrow = document.createElement('span');
    arrow.textContent = ' ▸';
    arrow.style.color = '#0369a1';
    h.appendChild(arrow);
    h.style.cursor = 'pointer';
    h.style.margin = '0';
    h.addEventListener('click', () => {
      body.hidden = !body.hidden;
      arrow.textContent = body.hidden ? ' ▸' : ' ▾';
    });
  });
}
async function loadOnthiAdmin() {
  if (!state.me || (state.me.role !== 'admin' && !myPerms().includes('onthi'))) return;
  setupOnthiSections();
  if (!state.onthiBound) {
    state.onthiBound = true;
    $('btnOtAdd').addEventListener('click', addOnthiStudent);
    $('btnOtBulk').addEventListener('click', bulkOnthiStudents);
    $('btnOtDedupe').addEventListener('click', dedupeOnthiStudents);
    $('otFilterSubject').addEventListener('change', renderOnthiRoster);
    $('btnOtDay').addEventListener('click', loadOnthiDay);
    $('otWeek').addEventListener('input', updateOtWeekRange);
    $('btnOtExportStudents').addEventListener('click', () => { window.location.href = '/api/admin/onthi/export-students'; });
    $('btnOtExportWeek').addEventListener('click', () => {
      const w = Number($('otWeek').value);
      if (w >= 1) window.location.href = `/api/admin/onthi/export-week?week=${w}`;
    });
    // Tuần hiện tại theo số tuần ban nề nếp (tuần 1 bắt đầu 07/09/2026,
    // hôm 10/12/2026 là tuần 14 — bạn chốt)
    const days = Math.floor((Date.now() - new Date('2026-09-07T00:00:00').getTime()) / 86400000);
    $('otWeek').value = Math.max(1, Math.floor(days / 7) + 1);
    updateOtWeekRange();
    const d = new Date(); const pad = (n) => String(n).padStart(2, '0');
    $('otDayDate').value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  try {
    const [subs, studs] = await Promise.all([api('/api/admin/onthi/subjects'), api('/api/admin/onthi/students')]);
    state.onthiSubjects = subs.subjects || [];
    state.onthiStudents = (studs.students || []).filter((s) => !s.deleted);
    state.onthiFlags = state.onthiStudents.filter((s) => s.flagQuit).length;
    updateOnthiBadge();
    // Ô chọn lớp + ô tích môn (kèm chọn nhóm ôn) cho form thêm HS.
    // Chỉ lớp 12 mới ôn thi tốt nghiệp; gồm cả lớp phân hiệu đang có
    // trong danh sách (bạn chốt nạp hết 10/12/2026).
    const lopSet = new Set((state.classes || []).filter((c) => String(c.lop).startsWith('12')).map((c) => c.lop));
    for (const s of state.onthiStudents) lopSet.add(s.lop);
    for (let i = 1; i <= 28; i++) lopSet.add('12A' + String(i).padStart(2, '0'));
    $('otLop').innerHTML = [...lopSet].sort().map((lop) => `<option value="${esc(lop)}">${esc(lop)}</option>`).join('');
    $('otSubjects').innerHTML = state.onthiSubjects.map((m) => {
      const groups = [...new Set(state.onthiStudents.flatMap((s) => (s.subjects || []).filter((x) => x.subject === m).map((x) => x.group)))].sort();
      const opts = (groups.length ? groups : [m]).map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('') + '<option value="__new__">＋ Nhóm mới…</option>';
      return `<span style="display:flex;align-items:center;gap:5px"><label style="display:flex;align-items:center;gap:5px;margin:0"><input type="checkbox" class="ot-subj" value="${esc(m)}" style="width:18px;height:18px"> ${esc(m)}</label><select class="ot-group" data-for="${esc(m)}" style="width:auto;padding:3px 6px">${opts}</select></span>`;
    }).join('');
    document.querySelectorAll('.ot-group').forEach((sel) => sel.addEventListener('change', () => {
      if (sel.value !== '__new__') return;
      const name = (prompt('Tên nhóm ôn mới (ví dụ: Toán 4):') || '').trim();
      if (!name) { sel.selectedIndex = 0; return; }
      const opt = document.createElement('option'); opt.value = name; opt.textContent = name;
      sel.insertBefore(opt, sel.lastElementChild); sel.value = name;
      const cb = document.querySelector(`.ot-subj[value="${sel.dataset.for}"]`); if (cb) cb.checked = true;
    }));
    $('otFilterSubject').innerHTML = '<option value="">Tất cả các môn</option>' + state.onthiSubjects.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
    renderOnthiFlags();
    renderOnthiRoster();
  } catch (e) { $('otErr').textContent = e.message; }
}
function otSubjectsText(s) {
  return (s.subjects || []).map((x) => (x.group && x.group !== x.subject ? `${x.subject} (${x.group})` : x.subject)).join(', ');
}
function renderOnthiFlags() {
  const flagged = state.onthiStudents.filter((s) => s.flagQuit);
  const h = document.querySelector('#tab-onthi h3[data-otsec="2"]');
  if (h) h.firstChild.textContent = h.dataset.baseTitle + (flagged.length ? ` (${flagged.length})` : '');
  $('onthiFlagList').innerHTML = flagged.length
    ? flagged.map((s) => `<div class="entry-row">
        <div><strong>${esc(s.name)}</strong> — ${esc(s.lop)} · Ôn: ${esc(otSubjectsText(s))}${s.flagQuit && s.flagQuit.subject ? ` · Báo nghỉ môn: <strong>${esc(s.flagQuit.subject)}</strong>` : ''}</div>
        <div class="flex" style="flex-wrap:wrap;margin-top:6px">
          ${((s.flagQuit && s.flagQuit.subject) ? (s.subjects || []).filter((x) => x.subject === s.flagQuit.subject) : (s.subjects || [])).map((x) => `<button class="btn danger" data-ot-del-subject="${s.id}|${esc(x.subject)}">Xoá môn ${esc(x.subject)}</button>`).join('')}
          <button class="btn" data-ot-unflag="${s.id}">Bỏ báo</button>
        </div>
      </div>`).join('')
    : '<p class="muted">Chưa có học sinh nào bị báo nghỉ học.</p>';
  bindOnthiRowButtons($('onthiFlagList'));
}
function renderOnthiRoster() {
  const f = $('otFilterSubject').value;
  const list = state.onthiStudents.filter((s) => !f || (s.subjects || []).some((x) => x.subject === f));
  $('otCount').textContent = `${list.length} học sinh`;
  // Bạn chốt 10/12/2026: chưa chọn môn thì ẨN danh sách; chọn môn mới hiện để xoá.
  if (!f) {
    $('otList').innerHTML = '<p class="muted">Chọn một môn ở ô trên để xem danh sách học sinh của môn đó (khi cần xoá).</p>';
    return;
  }
  $('otList').innerHTML = list.length
    ? list.map((s) => `<div class="entry-row" style="display:flex;align-items:center;gap:8px">
        <div style="flex:1"><strong>${esc(s.name)}</strong> — ${esc(s.lop)} · Ôn: ${esc(otSubjectsText(s))}${s.flagQuit ? ' · <span style="color:#b45309;font-weight:700">đã báo nghỉ học</span>' : ''}</div>
        <button class="btn danger" data-ot-del="${s.id}">Xoá</button>
      </div><div class="ot-del-panel" id="otDel-${s.id}" style="display:none;padding:8px 4px 12px;border-bottom:1px dashed #cbd5e1">
        <p class="muted" style="margin:0 0 6px">Tích môn cần xoá của <strong>${esc(s.name)}</strong>. Tích hết thì em này rời danh sách ôn thi.</p>
        <div class="flex" style="flex-wrap:wrap;gap:6px 14px">${(s.subjects || []).map((x) => `<label style="display:flex;align-items:center;gap:5px;margin:0"><input type="checkbox" class="ot-del-subj" data-id="${s.id}" value="${esc(x.subject)}" ${x.subject === f ? 'checked' : ''} style="width:18px;height:18px"> ${esc(x.subject)}${x.group && x.group !== x.subject ? ' (' + esc(x.group) + ')' : ''}</label>`).join('')}</div>
        <p style="margin:8px 0 0"><button class="btn danger" data-ot-del-confirm="${s.id}">Xoá môn đã chọn</button> <button class="btn" data-ot-del-cancel="${s.id}">Huỷ</button></p>
      </div>`).join('')
    : '<p class="muted">Chưa có học sinh nào trong danh sách.</p>';
  bindOnthiRowButtons($('otList'));
}
function bindOnthiRowButtons(root) {
  root.querySelectorAll('[data-ot-del]').forEach((b) => b.addEventListener('click', () => {
    const panel = document.getElementById('otDel-' + b.dataset.otDel);
    if (!panel) return;
    const open = panel.style.display !== 'none';
    root.querySelectorAll('.ot-del-panel').forEach((x) => { x.style.display = 'none'; });
    panel.style.display = open ? 'none' : 'block';
  }));
  root.querySelectorAll('[data-ot-del-cancel]').forEach((b) => b.addEventListener('click', () => {
    const panel = document.getElementById('otDel-' + b.dataset.otDelCancel);
    if (panel) panel.style.display = 'none';
  }));
  root.querySelectorAll('[data-ot-del-confirm]').forEach((b) => b.addEventListener('click', async () => {
    const stu = state.onthiStudents.find((x) => x.id === b.dataset.otDelConfirm);
    if (!stu) return;
    const chosen = [...root.querySelectorAll(`.ot-del-subj[data-id="${stu.id}"]:checked`)].map((c) => c.value);
    if (!chosen.length) { $('otErr').textContent = 'Tích ít nhất một môn cần xoá, hoặc bấm Huỷ.'; return; }
    if (b.dataset.armed !== '1') {
      b.dataset.armed = '1';
      b.textContent = chosen.length >= (stu.subjects || []).length ? 'Xoá hết, em rời danh sách?' : 'Xoá thật?';
      setTimeout(() => { b.dataset.armed = ''; b.textContent = 'Xoá môn đã chọn'; }, 4000);
      return;
    }
    b.disabled = true;
    try {
      const subjects = (stu.subjects || []).filter((x) => !chosen.includes(x.subject));
      if (!subjects.length) await api(`/api/admin/onthi/students/${stu.id}`, { method: 'PATCH', body: { subjects: [], deleted: true } });
      else await api(`/api/admin/onthi/students/${stu.id}`, { method: 'PATCH', body: { subjects } });
      await loadOnthiAdmin();
    } catch (e) { $('otErr').textContent = e.message; b.disabled = false; }
  }));
  root.querySelectorAll('[data-ot-del-subject]').forEach((b) => b.addEventListener('click', async () => {
    const [id, subject] = b.dataset.otDelSubject.split('|');
    const stu = state.onthiStudents.find((x) => x.id === id);
    if (!stu || !confirm(`Xoá môn ${subject} của ${stu.name}? Các môn còn lại vẫn giữ.`)) return;
    try {
      const subjects = (stu.subjects || []).filter((x) => x.subject !== subject);
      if (!subjects.length) await api(`/api/admin/onthi/students/${id}`, { method: 'PATCH', body: { subjects: [], deleted: true } });
      else await api(`/api/admin/onthi/students/${id}`, { method: 'PATCH', body: { subjects, clearFlag: true } });
      await loadOnthiAdmin();
    } catch (e) { $('otErr').textContent = e.message; }
  }));
  root.querySelectorAll('[data-ot-unflag]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await api(`/api/admin/onthi/students/${b.dataset.otUnflag}`, { method: 'PATCH', body: { clearFlag: true } });
      await loadOnthiAdmin();
    } catch (e) { $('otErr').textContent = e.message; }
  }));
}
async function addOnthiStudent() {
  $('otErr').textContent = '';
  const subjects = [...document.querySelectorAll('.ot-subj:checked')].map((c) => ({
    subject: c.value,
    group: (document.querySelector(`.ot-group[data-for="${CSS.escape(c.value)}"]`) || {}).value || c.value,
  }));
  try {
    await api('/api/admin/onthi/students', { method: 'POST', body: { name: $('otName').value, lop: $('otLop').value, subjects } });
    $('otName').value = '';
    document.querySelectorAll('.ot-subj:checked').forEach((c) => { c.checked = false; });
    await loadOnthiAdmin();
  } catch (e) { $('otErr').textContent = e.message; }
}
async function bulkOnthiStudents() {
  const lines = $('otBulk').value.split('\n').map((x) => x.trim()).filter(Boolean);
  const students = lines.map((line) => {
    const parts = line.split(';').map((x) => x.trim());
    // Mỗi môn ghi "Môn" hoặc "Môn (Nhóm ôn)", ví dụ: Toán (Toán 1)
    const subjects = (parts[2] || '').split(',').map((x) => x.trim()).filter(Boolean).map((tok) => {
      const m = tok.match(/^(.+?)\s*\((.+)\)$/);
      return m ? { subject: m[1].trim(), group: m[2].trim() } : { subject: tok, group: tok };
    });
    return { name: parts[0] || '', lop: parts[1] || '', subjects };
  });
  if (!students.length) { $('otBulkNote').textContent = 'Chưa có dòng nào để nạp.'; return; }
  const btn = $('btnOtBulk');
  btn.disabled = true;
  btn.textContent = 'Đang nạp…';
  $('otBulkNote').textContent = `Đang nạp ${students.length} dòng, chờ một chút…`;
  try {
    const r = await api('/api/admin/onthi/students/bulk', { method: 'POST', body: { students } });
    $('otBulkNote').textContent = `Đã thêm ${r.added} học sinh · bỏ qua ${r.skipped} dòng trùng · ${r.errors} dòng lỗi (sai lớp/môn hoặc thiếu môn).`;
    if (r.added) $('otBulk').value = '';
    await loadOnthiAdmin();
  } catch (e) { $('otBulkNote').textContent = e.message; }
  btn.disabled = false;
  btn.textContent = '⬇ Nạp danh sách';
}
async function dedupeOnthiStudents() {
  const btn = $('btnOtDedupe');
  btn.disabled = true;
  btn.textContent = 'Đang khử trùng…';
  try {
    const r = await api('/api/admin/onthi/dedupe', { method: 'POST', body: {} });
    $('otBulkNote').textContent = r.removed
      ? `Đã khử trùng: xoá ${r.removed} bản ghi trùng, danh sách còn ${r.after} học sinh.`
      : `Danh sách không có bản ghi trùng (${r.after} học sinh).`;
    await loadOnthiAdmin();
  } catch (e) { $('otBulkNote').textContent = e.message; }
  btn.disabled = false;
  btn.textContent = '🧹 Khử trùng danh sách';
}
function updateOtWeekRange() {
  const w = Number($('otWeek').value);
  if (!(w >= 1)) { $('otWeekRange').textContent = ''; return; }
  const from = new Date(new Date('2026-09-07T00:00:00').getTime() + (w - 1) * 7 * 86400000);
  const to = new Date(from.getTime() + 6 * 86400000);
  const dmy = (d) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
  $('otWeekRange').textContent = `(${dmy(from)} – ${dmy(to)})`;
}
async function loadOnthiDay() {
  const date = $('otDayDate').value;
  if (!date) return;
  try {
    const r = await api(`/api/admin/onthi/day?date=${encodeURIComponent(date)}`);
    $('otDayBody').innerHTML = r.sessions.length
      ? r.sessions.map((s) => `<div class="entry-row"><div><strong>${esc(s.group || s.subject)}</strong> — buổi ${esc(s.buoi)} · vắng ${s.absent.length} HS (P: ${s.absent.filter((a) => a.loai === 'P').length} · KP: ${s.absent.filter((a) => a.loai !== 'P').length})</div><div class="meta">${s.absent.length ? s.absent.map((a) => `${esc(a.name)} (${esc(a.lop)}, ${esc(a.loai)}${a.lyDo ? ': ' + esc(a.lyDo) : ''})`).join(', ') : 'Không có học sinh vắng'}</div></div>`).join('')
      : '<p class="muted">Ngày này chưa có buổi ôn nào được điểm danh.</p>';
  } catch (e) { $('otDayBody').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

// ---------- Form nhập phiếu ----------
function buildClassGrid() {
  $('classGrid').innerHTML = state.classes.map((c) =>
    `<button class="classchip k${esc(String(c.lop).slice(0, 2))} ${state.lop === c.lop ? 'sel' : ''}" data-lop="${esc(c.lop)}">${esc(c.lop)}</button>`).join('');
  document.querySelectorAll('.classchip').forEach((chip) => chip.addEventListener('click', () => {
    // Đang bật chế độ xem lại (nút ✓ xanh): ấn lớp là mở khung xem lại
    // đè lên lưới lớp — KHÔNG chọn lớp nhập, KHÔNG cuộn xuống chỗ nhập.
    if (state.reviewMode) { openReview(chip.dataset.lop); return; }
    // Ấn lại đúng lớp đang chọn = bỏ chọn (ấn nhầm thì ấn lại để huỷ,
    // khỏi phải chọn sang lớp khác — anh Sinh, 01/12/2026)
    const deselect = state.lop === chip.dataset.lop;
    state.lop = deselect ? null : chip.dataset.lop;
    document.querySelectorAll('.classchip').forEach((x) => x.classList.toggle('sel', x.dataset.lop === state.lop));
    $('lopChosen').textContent = state.lop ? `— đang chọn: ${state.lop}` : '';
    loadAttendanceForClass(); refreshReviewOverlay();
    // Chọn lớp xong tự cuộn tới phần chọn lỗi, khỏi tua tay (bỏ chọn thì đứng yên)
    if (!deselect) $('violSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
}
function applicableViolations() {
  return state.violations.filter((v) => v.source === 'BOTH' || v.source === state.source);
}
// Trong từng Mục, lỗi xếp theo thứ tự bảng chữ cái tiếng Việt theo tên lỗi;
// riêng "Lỗi khác" (tự nhập) luôn ở cuối Mục đó (bạn dặn 13/12/2026).
// Chỉ nhận diện lỗi khác qua cờ manual / tên "Lỗi (phát sinh) khác" — không
// bắt các lỗi có chữ "khác" trong tên như "Ngồi sang hàng lớp khác".
const isOtherViol = (v) => !!v.manual || /lỗi\s+(phát\s+sinh\s+)?khác/i.test(v.name || '');
const cmpViolName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'vi');
const sortViolAlpha = (list) => [...list].sort((a, b) =>
  (isOtherViol(a) - isOtherViol(b)) || cmpViolName(a, b));
// Danh sách phẳng: Mục tăng dần, trong Mục theo bảng chữ cái, lỗi khác cuối Mục.
const sortViolByMuc = (list) => [...list].sort((a, b) =>
  ((a.muc ?? 99) - (b.muc ?? 99)) || (isOtherViol(a) - isOtherViol(b)) || cmpViolName(a, b));
// Nguồn tài khoản hiện tại được phép nhập (admin: cả hai). Bạn nào chỉ được
// giao một nguồn thì form chỉ hiện đúng nguồn đó, không thấy nhóm lỗi còn lại.
function allowedSources() {
  if (!state.me || state.me.role === 'admin') return ['TNXK', 'SDB'];
  return Array.isArray(state.me.nguon) && state.me.nguon.length ? state.me.nguon : ['TNXK', 'SDB'];
}
function buildViolations() {
  const allowed = allowedSources();
  if (!allowed.includes(state.source)) { state.source = allowed[0]; state.violationId = null; }
  $('sourceLabel').textContent = `(đang nhập nguồn ${state.source === 'SDB' ? 'SĐB' : 'TNXK'})`;
  $('adminSourceRow').hidden = allowed.length < 2;
  document.querySelectorAll('.chip-src').forEach((b) => {
    b.hidden = !allowed.includes(b.dataset.src);
    b.classList.toggle('primary', b.dataset.src === state.source);
    b.onclick = () => { state.source = b.dataset.src; state.violationId = null; state.violListOpen = true; buildViolations(); refreshDetailForm(); };
  });
  const groups = new Map();
  const others = []; // Lỗi khác (tự nhập) luôn nằm CUỐI CÙNG (anh Sinh chốt)
  for (const v of applicableViolations()) {
    if (v.manual) { others.push(v); continue; }
    if (!groups.has(v.muc)) groups.set(v.muc, []);
    groups.get(v.muc).push(v);
  }
  const chipHtml = (v) => `
      <button class="violchip ${state.violationId === v.id ? 'sel' : ''}" data-vid="${v.id}">${esc(v.name)} <span class="pts">${v.points == null ? 'đặc biệt' : (v.manual ? 'tự nhập' : v.points)}</span></button>`;
  const groupsHtml = [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([muc, list]) => `
    <div class="muc-title">Mục ${muc}</div>
    <div class="violchips">${sortViolAlpha(list).map(chipHtml).join('')}
    </div>`).join('') + (others.length ? `
    <div class="muc-title">Lỗi khác</div>
    <div class="violchips">${sortViolAlpha(others).map(chipHtml).join('')}
    </div>` : '') + `
    <div class="muc-title">Điểm cộng</div>
    <div class="violchips"><button class="violchip ${state.violationId === '__bonus__' ? 'sel' : ''}" data-vid="__bonus__">Điểm cộng phong trào <span class="pts">cộng điểm</span></button></div>`;
  // Bảng lỗi dạng NGĂN KÉO bên phải — bạn đọc lại và chốt 04/12/2026:
  // ấn nguồn thì bảng trượt từ phải vào, rộng 2/3 màn hình, cao full
  // màn hình, bên trong kéo ngang + dọc để đọc hết lỗi; chừa 1/3 bên
  // trái, chạm vào đó (hoặc vuốt phải, hoặc nút Đóng) thì bảng trượt
  // ra, hiện mục 3 ở dưới.
  const vg = $('violationGroups');
  vg.innerHTML = `
    <div class="viol-panel-head"><strong>Lỗi nguồn ${state.source === 'SDB' ? 'SĐB (sổ đầu bài)' : 'TNXK'}</strong><button class="btn small" id="btnCloseViolPanel" type="button">✕ Đóng</button></div>
    <p class="muted" style="margin:2px 0 8px">Kéo dọc trong bảng để xem hết lỗi. Chạm vùng trống bên trái hoặc vuốt sang phải để đóng bảng.</p>
    <div class="viol-inner">${groupsHtml}</div>`;
  vg.classList.toggle('open', state.violListOpen);
  $('violScrim').hidden = !state.violListOpen;
  const bcp = $('btnCloseViolPanel');
  if (bcp) bcp.addEventListener('click', hideViolList);
  document.querySelectorAll('.violchip').forEach((chip) => chip.addEventListener('click', () => {
    // Ấn lại đúng lỗi đang chọn = bỏ chọn (giống chip lớp)
    const deselect = state.violationId === chip.dataset.vid;
    state.violationId = deselect ? null : chip.dataset.vid;
    document.querySelectorAll('.violchip').forEach((x) => x.classList.toggle('sel', x.dataset.vid === state.violationId));
    refreshDetailForm();
    // Chọn xong KHÔNG tự cuộn xuống nữa — vuốt qua phải để ẩn danh
    // sách, mục 3 dồn lên ngay tại chỗ (bạn chốt 04/12/2026).
  }));
}
// Đóng bảng lỗi: bảng trượt về phải, hiện lại mục 3 ở dưới.
function hideViolList() {
  if (!state.violListOpen) return;
  state.violListOpen = false;
  $('violationGroups').classList.remove('open');
  $('violScrim').hidden = true;
}
// Ô tên học sinh GỘP thành một ô duy nhất (bạn chốt 05/12/2026): gõ
// tên cách nhau bằng dấu phẩy, chấm phẩy, dấu chấm hoặc xuống dòng —
// "An, Nam", "An;Nam", "An. Nam", "An , Nam" đều tách được. Web tự
// đếm, Số lượng tự lấy theo số tên đếm được.
function parseStudentNames(text) {
  return String(text || '')
    .split(/[,;.\n]+/)
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter((s) => /\p{L}/u.test(s));
}
function syncStudentInputs() {
  const v = viol();
  const box = $('studentNamesBox');
  if (!v || v.per !== 'student' || v.noName) { box.hidden = true; return; }
  box.hidden = false;
  syncQtyFromNames();
}
// Số lượng của lỗi theo học sinh = số tên đếm được trong ô gộp; ô Số
// lượng khóa lại (chỉ để nhìn) tránh lệch giữa số lượng và số tên.
function syncQtyFromNames() {
  const v = viol();
  if (!v || v.per !== 'student' || v.noName) return;
  const n = currentStudents().length;
  $('qtyInput').value = n;
  const amb = state.lop ? ambiguousNames(state.lop, currentStudents()) : [];
  $('studentCountHint').textContent = amb.length
    ? `⚠ Lớp ${state.lop} có ${amb[0].hits.length} học sinh tên ${amb[0].name} (${amb[0].hits.join(', ')}) — nhập đúng tên đầy đủ mới nhận`
    : n
      ? `Đã đếm: ${n} học sinh`
      : 'Chưa đếm được tên nào — nhớ cách nhau bằng dấu phẩy, chấm phẩy hoặc dấu chấm';
  updatePointsPreview();
}
// Dòng "Đang chọn" ở đầu mục 3: hiện to rõ lỗi đang chọn + điểm để
// đối chiếu, chống chọn nhầm — bạn duyệt ý này 04/12/2026.
function updateChosenLine() {
  const el = $('chosenLine');
  if (!el) return;
  const v = viol();
  if (!v) {
    el.className = 'chosen-line none';
    el.textContent = 'Chưa chọn lỗi — ấn Nguồn TNXK hoặc SĐB ở mục 2 để mở danh sách lỗi.';
    return;
  }
  el.className = 'chosen-line';
  const pts = v.bonus ? 'cộng điểm' : v.special === 'muc8' ? 'điểm tự tính khi khóa tuần' : v.manual ? 'tự nhập điểm trừ' : `${v.points} điểm${v.per === 'student' ? '/HS' : ''}`;
  el.textContent = `Đang chọn: ${v.name} (${pts})`;
}
function refreshDetailForm() {
  const v = viol();
  $('unitHint').textContent = !v ? 'Chọn 1 lỗi ở bước 2' :
    v.bonus ? 'Điểm cộng: nhập số điểm cộng + ghi phong trào / lý do ở ô Ghi chú' :
    v.noName ? `Tính theo học sinh (${v.points} điểm/HS) — chỉ nhập SỐ LƯỢNG vắng, không cần tên (đã có trong sổ đầu bài)` :
    v.per === 'student' ? `Tính theo học sinh (${v.points} điểm/HS) — gõ tên vào ô Tên học sinh, web tự đếm số lượng` :
    v.special === 'muc8' ? 'Mục 8: điểm tự tính bằng điểm trừ lớn nhất của một lớp trong tuần, chốt khi khóa tuần' :
    v.manual ? 'Lỗi khác: tự nhập điểm trừ + ghi mô tả ở ghi chú' :
    `Tính theo ${ { lan: 'lần/lớp', tiet: 'tiết', gio: 'giờ', count: 'số đếm' }[v.per] || 'lần' } (${v.points} điểm/đơn vị) — không nhập tên`;
  $('manualBox').hidden = !(v && v.manual);
  $('bonusBox').hidden = !(v && v.bonus);
  $('qtyRow').hidden = !!(v && v.bonus);
  // Ô Ghi chú chỉ hiện cho: vệ sinh không đạt, vi phạm giao thông, Lỗi khác, Điểm cộng, và Mục 1 nguồn SĐB — còn lại ẩn cho gọn
  const showNote = !!(v && (v.bonus || v.manual || v.noName || v.id === 'vi-pham-giao-thong' || v.id === 'atgt-bien-ban-cong-an' || v.id === 've-sinh-khong-dat' || (v.muc === 1 && v.source === 'SDB')));
  $('noteRow').hidden = !showNote;
  if (!showNote && !state.editingId) $('noteInput').value = '';
  // Lỗi theo học sinh: Số lượng do web tự đếm theo tên nên khóa ô lại
  const isStudent = !!(v && v.per === 'student' && !v.noName);
  $('qtyInput').disabled = isStudent;
  $('qtyMinus').disabled = isStudent;
  $('qtyPlus').disabled = isStudent;
  syncStudentInputs();
  updatePointsPreview();
  updateChosenLine();
}
function currentStudents() {
  return parseStudentNames($('studentNamesText').value);
}
// Kiểm tra trùng tên trong lớp theo danh sách học sinh (bạn chốt
// 13/12/2026): lớp có Văn Long và Phi Long mà nhập "Long" thì báo nhập
// đúng tên đầy đủ mới nhận; tên khớp duy nhất hoặc chưa có trong danh
// sách thì nhập bình thường.
function ambiguousNames(lop, names) {
  const roster = (state.students || []).filter((s) => s.lop === lop);
  if (!roster.length) return [];
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const out = [];
  for (const n of names) {
    const nn = norm(n);
    if (roster.some((s) => norm(s.name) === nn)) continue;
    const hits = roster.filter((s) => norm(s.name).endsWith(' ' + nn));
    if (hits.length >= 2) out.push({ name: n, hits: hits.map((s) => s.name) });
  }
  return out;
}
function updatePointsPreview() {
  const v = viol();
  const qty = (v && v.per === 'student' && !v.noName) ? currentStudents().length : Math.max(0, Number($('qtyInput').value) || 0);
  let pts = '—';
  if (v) {
    if (v.bonus) pts = '+' + (Number($('bonusPoints').value) || 0);
    else if (v.special === 'muc8') pts = 'chờ chốt (Mục 8)';
    else if (v.manual) pts = String((Number($('manualPoints').value) || 0) * qty);
    else pts = String(v.points * qty);
  }
  $('pointsPreview').textContent = pts;
}
// Khi đang lưu: nút Lưu hiện vòng quay "Đang lưu…" và khóa nút để
// khỏi ấn đúp (bạn dặn 04/12/2026); lưu xong thì chớp "Đã lưu ✓".
function setSaving(on) {
  const btn = $('btnSaveEntry');
  if (on) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Đang lưu…';
  } else {
    btn.disabled = false;
    btn.innerHTML = '💾 Lưu lỗi';
  }
}
function flashSaved() {
  const btn = $('btnSaveEntry');
  btn.innerHTML = 'Đã lưu ✓';
  setTimeout(() => { if (!btn.disabled) btn.innerHTML = '💾 Lưu lỗi'; }, 1400);
}
async function saveEntry() {
  if ($('btnSaveEntry').disabled) return;
  $('entryErr').textContent = '';
  const v = viol();
  if (!state.lop) { $('entryErr').textContent = 'Chưa chọn lớp'; return; }
  if (!v) { $('entryErr').textContent = 'Chưa chọn lỗi'; return; }
  if (v.bonus) {
    // Điểm cộng phong trào: lưu qua /api/bonus, lý do lấy từ ô Ghi chú
    const points = Number($('bonusPoints').value);
    const reason = $('noteInput').value.trim();
    if (!Number.isInteger(points) || points <= 0) { $('entryErr').textContent = 'Số điểm cộng phải là số nguyên dương'; return; }
    if (!reason) { $('entryErr').textContent = 'Cần ghi phong trào / lý do cộng điểm ở ô Ghi chú'; return; }
    try {
      setSaving(true);
      await api('/api/bonus', { method: 'POST', body: { week: week(), lop: state.lop, points, reason } });
      $('bonusPoints').value = ''; $('noteInput').value = '';
      updatePointsPreview();
      setSaving(false);
      flashSaved();
      loadMyEntries(); refreshReviewOverlay();
    } catch (e) { setSaving(false); $('entryErr').textContent = e.message; }
    return;
  }
  const students = v.per === 'student' && !v.noName ? currentStudents() : [];
  // Số lượng tự đếm theo tên trong ô gộp; chưa có tên nào thì không cho lưu
  if (v.per === 'student' && !v.noName && !students.length) {
    $('entryErr').textContent = 'Chưa nhập tên học sinh — gõ tên vào ô Tên học sinh, cách nhau bằng dấu phẩy';
    return;
  }
  const amb = ambiguousNames(state.lop, students);
  if (amb.length) {
    $('entryErr').textContent = amb.map((a) => `Lớp ${state.lop} có ${a.hits.length} học sinh tên ${a.name} (${a.hits.join(', ')}) — nhập đúng tên đầy đủ mới nhận`).join('. ');
    return;
  }
  const qty = v.per === 'student' && !v.noName ? students.length : Number($('qtyInput').value);
  const payload = {
    week: week(), source: state.source, lop: state.lop, violationId: v.id,
    qty, students, note: $('noteInput').value,
    manualPoints: v.manual ? Number($('manualPoints').value) : undefined,
  };
  try {
    setSaving(true);
    if (state.editingId) {
      try { await api(`/api/entries/${state.editingId}`, { method: 'PATCH', body: payload }); }
      catch (e) { if (/Không tìm thấy phiếu/.test(e.message)) await api('/api/entries', { method: 'POST', body: payload }); else throw e; }
    }
    else await api('/api/entries', { method: 'POST', body: payload });
    state.editingId = null;
    $('btnCancelEdit').hidden = true;
    $('noteInput').value = ''; $('studentNamesText').value = ''; $('qtyInput').value = 1; syncStudentInputs(); updatePointsPreview();
    setSaving(false);
    flashSaved();
    loadMyEntries(); refreshReviewOverlay();
  } catch (e) { setSaving(false); $('entryErr').textContent = e.message; }
}
function entryRowHtml(e, mine, sfx = '') {
  const names = (e.students || []).length ? ` — ${esc(e.students.join(', '))}` : '';
  const when = e.createdAt ? new Date(e.createdAt).toLocaleString('vi-VN') : '';
  return `<div class="entry-row">
    <div><strong>${esc(e.lop)}</strong> · ${esc(e.violationName)}${names}
      <span class="badge">${e.points == null ? 'chờ chốt' : e.points + ' điểm'}</span></div>
    <div class="meta">${e.source} · SL ${e.qty}${e.note ? ` · ${esc(e.note)}` : ''} · ${esc(e.createdByName || '')} · ${when}</div>
    ${mine ? `<div class="flex"><button class="btn small" data-edit${sfx}="${e.id}">Sửa</button><button class="btn small danger" data-del${sfx}="${e.id}">Xóa</button></div>` : ''}
  </div>`;
}
// Nạp một lỗi có sẵn lên form để sửa (dùng chung cho danh sách "Lỗi của
// tôi" và thẻ "Toàn bộ lỗi của lớp").
function beginEditEntry(e) {
  state.editingId = e.id; state.lop = e.lop; state.source = e.source; state.violationId = e.violationId;
  buildClassGrid(); buildViolations();
  $('qtyInput').value = e.qty; $('noteInput').value = e.note || '';
  $('studentNamesText').value = (e.students || []).join(', ');
  if (e.manualPoints != null) $('manualPoints').value = e.manualPoints;
  refreshDetailForm();
  $('btnCancelEdit').hidden = false;
  loadAttendanceForClass(); refreshReviewOverlay();
  // Ấn Sửa thì cuộn THẲNG tới mục "3. Chi tiết lỗi" (chổ dấu +/− số
  // lượng và ô tên học sinh) để chỉnh ngay — trước đây cuộn lên đầu
  // trang (lưới lớp) nên phải cuộn xuống lại, bạn báo 04/12/2026.
  $('detailSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
async function loadMyEntries() {
  if (!$('myEntriesTitle').dataset.bound) {
    $('myEntriesTitle').dataset.bound = '1';
    $('myEntriesTitle').addEventListener('click', () => {
      const w = $('myEntriesWrap');
      w.hidden = !w.hidden;
      $('myEntriesArrow').textContent = w.hidden ? '▸' : '▾';
    });
    $('myEntriesClass').addEventListener('change', () => loadMyEntries());
  }
  try {
    const data = await api(`/api/entries?week=${week()}`);
    const bdata = await api(`/api/bonus?week=${week()}`).catch(() => ({ items: [] }));
    const bonusHtml = (bdata.items || []).slice()
      .sort((a, b) => String(a.lop).localeCompare(String(b.lop)) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
      .map((b) => {
      const mine = state.me.role === 'admin' || (classInMyKhoi(b.lop) && weekEditableForMe(b.week));
      const when = b.createdAt ? new Date(b.createdAt).toLocaleString('vi-VN') : '';
      return `<div class="entry-row">
        <div><strong>${esc(b.lop)}</strong> · Điểm cộng — ${esc(b.reason)} <span class="badge">+${b.points} điểm</span></div>
        <div class="meta">Điểm cộng phong trào · ${esc(b.createdByName || '')} · ${when}</div>
        ${mine ? `<div class="flex"><button class="btn small danger" data-del-bonus="${esc(b.id)}">Xóa</button></div>` : ''}
      </div>`;
    }).join('');
    state.myEntriesCache = data.entries;
    const classSel = $('myEntriesClass');
    const curClass = classSel.value;
    const classList = [...new Set(data.entries.map((e) => e.lop))].sort();
    classSel.innerHTML = '<option value="">Tất cả các lớp</option>' + classList.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    classSel.value = classList.includes(curClass) ? curClass : '';
    const shown = classSel.value ? data.entries.filter((e) => e.lop === classSel.value) : data.entries;
    $('myEntriesTitle').firstChild.textContent = (state.me.role === 'admin' ? `6. Tất cả lỗi tuần ${week()} (${data.entries.length} lỗi) ` : `6. Tất cả lỗi khối ${(state.me.khoi || []).join(', ') || '—'} — tuần ${week()} (${data.entries.length} lỗi) `);
    $('myEntries').innerHTML = (shown.length || bonusHtml)
      ? shown.map((e) => entryRowHtml(e, state.me.role === 'admin' || (classInMyKhoi(e.lop) && weekEditableForMe(e.week)))).join('') + (classSel.value ? '' : bonusHtml)
      : '<p class="muted">Chưa có lỗi nào.</p>';
    document.querySelectorAll('[data-del-bonus]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Xóa điểm cộng này?')) return;
      try { await api(`/api/bonus/${encodeURIComponent(b.dataset.delBonus)}`, { method: 'DELETE' }); loadMyEntries(); }
      catch (e) { alert(e.message); }
    }));
    document.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Xóa lỗi này?')) return;
      await api(`/api/entries/${b.dataset.del}`, { method: 'DELETE' });
      loadMyEntries(); refreshReviewOverlay();
    }));
    document.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
      const e = data.entries.find((x) => x.id === b.dataset.edit);
      if (e) beginEditEntry(e);
    }));
  } catch (e) { $('myEntries').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  applyReviewLock();
}

// ---------- Xem lại theo lớp (bạn yêu cầu 04/12/2026) ----------
// ---------- Xem lại theo lớp: nút ✓ xanh + khung đè lên lưới lớp ----------
// Cách dùng do bạn mô tả 04/12/2026: ấn nút ✓ xanh cạnh "1. Chọn lớp" để
// bật chế độ xem lại, rồi ấn vào một lớp — một khung hiện ĐÈ LÊN lưới
// lớp, nội dung như trang tra cứu của GVCN (2 phần TNXK / Sổ đầu bài,
// vắng chào cờ, tổng điểm trừ) nhưng KHÔNG hiện vị thứ toàn trường.
// Xem xong ấn Đóng, hoặc ấn ✓ lần nữa để tắt cả chế độ. Chỉ xem tại
// đây, không sửa/xoá (sửa vẫn ở form và danh sách như cũ).
function syncReviewBtn() {
  $('btnReviewClass').classList.toggle('active', state.reviewMode);
  $('btnReviewClass').textContent = state.reviewMode ? 'Đang xem lại — ấn để tắt' : '✓ Xem lại lỗi đã nhập';
  $('reviewHint').hidden = !state.reviewMode;
}
// TNXK phụ trách khối nào thì thấy và sửa được lỗi của khối đó (ai
// nhập cũng sửa được); tuần đã khóa thì chỉ sửa được ở tuần khóa MỚI
// NHẤT — bạn chốt 04/12/2026, khớp quy tắc máy chủ (tnxkCanEditWeek).
function classInMyKhoi(lop) {
  if (!state.me || state.me.role === 'admin') return true;
  return (state.me.khoi || []).map(String).includes(String(lop || '').slice(0, 2));
}
function weekEditableForMe(w) {
  if (!state.me || state.me.role === 'admin') return true;
  const info = (state.weeks || {})[String(w)];
  if (!info || !info.locked) return true;
  const locked = Object.keys(state.weeks || {}).filter((k) => state.weeks[k] && state.weeks[k].locked).map(Number);
  return locked.length > 0 && Number(w) === Math.max(...locked);
}
// Đang xem lại thì VÔ HIỆU HOÁ mọi nút/ô nhập phía dưới trong tab Nhập
// lỗi (trừ lưới lớp, nút ✓ và khung xem lại) để tránh nhập nhầm — bạn
// dặn thêm 04/12/2026. Tắt xem lại thì mở khoá lại. Các danh sách được
// vẽ lại (lỗi của tôi, hàng chờ duyệt, danh sách lỗi) đều gọi lại hàm
// này ở cuối để phần tử mới sinh ra cũng bị khoá khi đang xem lại.
function applyReviewLock() {
  const dis = state.reviewMode;
  document.querySelectorAll('#tab-entry button, #tab-entry input, #tab-entry select, #tab-entry textarea').forEach((el) => {
    if (el.id === 'btnReviewClass' || el.closest('#classGrid') || el.closest('#reviewOverlay')) return;
    el.disabled = dis;
  });
}
function reviewRowHtml(e) {
  const names = (e.students || []).length ? ` — ${esc(e.students.join(', '))}` : '';
  const when = e.createdAt ? new Date(e.createdAt).toLocaleString('vi-VN') : '';
  return `<div class="entry-row">
    <div>${esc(e.violationName)}${names}
      <span class="badge">${e.points == null ? 'chờ chốt' : e.points + ' điểm'}</span></div>
    <div class="meta">SL ${e.qty}${e.note ? ` · ${esc(e.note)}` : ''} · ${esc(e.createdByName || '')} · ${when}</div>
    <div class="flex"><button class="btn small" data-review-edit="${e.id}">Sửa</button><button class="btn small danger" data-review-del="${e.id}">Xóa</button></div>
  </div>`;
}
function closeReview() {
  state.reviewLop = null;
  $('reviewOverlay').hidden = true;
}
async function openReview(lop) {
  state.reviewLop = lop;
  const ov = $('reviewOverlay');
  ov.hidden = false;
  ov.scrollTop = 0;
  $('reviewOvTitle').textContent = `Lớp ${lop} — tuần ${week()}`;
  $('reviewOvMeta').textContent = 'Đang tải…';
  $('reviewOvBody').innerHTML = '';
  try {
    const data = await api(`/api/class-review?week=${week()}&lop=${encodeURIComponent(lop)}`);
    if (state.reviewLop !== lop) return; // đã đóng hoặc đã đổi sang lớp khác
    const cls = state.classes.find((c) => c.lop === lop);
    $('reviewOvTitle').textContent = `Lớp ${data.lop} — tuần ${data.week}${data.locked ? ' (đã khoá)' : ''}`;
    const attTxt = data.attendance ? `Vắng chào cờ: ${data.vangChaoCo || ''}` : 'Vắng chào cờ: chưa nhập';
    $('reviewOvMeta').textContent = `${cls && cls.gvcn ? `GVCN: ${cls.gvcn} · ` : ''}${attTxt}`;
    const section = (title, list) => {
      const sum = list.reduce((s, e) => s + (e.points || 0), 0);
      return `<h4 style="margin:12px 0 6px">${title}</h4>` +
        (list.length ? list.map(reviewRowHtml).join('') : '<p class="muted">Không có lỗi nào.</p>');
    };
    const bonusHtml = (data.bonus || []).length
      ? `<h4 style="margin:12px 0 6px">Điểm cộng — +${data.bonusPoints} điểm</h4>` +
        data.bonus.map((b) => `<div class="entry-row"><div>Điểm cộng — ${esc(b.reason)} <span class="badge">+${b.points} điểm</span></div><div class="meta">${esc(b.createdByName || '')}</div></div>`).join('')
      : '';
    $('reviewOvBody').innerHTML =
      section('TNXK', data.entries.filter((e) => e.source === 'TNXK')) +
      section('Sổ đầu bài', data.entries.filter((e) => e.source === 'SDB')) +
      bonusHtml +
      `<p style="margin-top:12px"><strong>Tổng điểm trừ của lớp tuần này: ${data.total}</strong></p>`;
    document.querySelectorAll('[data-review-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Xóa lỗi này?')) return;
      try { await api(`/api/entries/${b.dataset.reviewDel}`, { method: 'DELETE' }); openReview(lop); loadMyEntries(); }
      catch (e) { alert(e.message); }
    }));
    document.querySelectorAll('[data-review-edit]').forEach((b) => b.addEventListener('click', () => {
      const e = data.entries.find((x) => x.id === b.dataset.reviewEdit);
      if (!e) return;
      state.reviewMode = false; syncReviewBtn(); closeReview(); applyReviewLock();
      beginEditEntry(e);
    }));
  } catch (e) {
    $('reviewOvMeta').textContent = '';
    $('reviewOvBody').innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
}
// Sau khi nhập/sửa/xoá/duyệt: khung xem lại đang mở thì nạp lại số liệu.
function refreshReviewOverlay() {
  if (state.reviewLop && !$('reviewOverlay').hidden) openReview(state.reviewLop);
}

// ---------- Vắng chào cờ ----------
function updateAttPreview() {
  const cls = state.classes.find((c) => c.lop === state.lop);
  const p = Number($('attP').value) || 0, kp = Number($('attKp').value) || 0;
  $('attPreview').textContent = !cls ? 'Chọn lớp ở bước 1 để nhập vắng chào cờ' :
    cls.siSo == null ? `Lớp ${cls.lop} chưa có sĩ số nền — chữ cột D sẽ chỉ hiện "(${p}p${kp ? `, ${kp}kp` : ''})"` :
    `Cột D sẽ hiện: ${cls.siSo - p - kp}/${cls.siSo}${p || kp ? ` (${[p ? p + 'p' : '', kp ? kp + 'kp' : ''].filter(Boolean).join(', ')})` : ''}`;
}
// Vắng chào cờ: gõ tới đâu TỰ LƯU tới đó, không còn nút Lưu (anh Sinh,
// 01/12/2026). Lưu lặng, chỉ hiện trạng thái nhỏ ngay cạnh ô nhập.
let attSaveTimer = null;
async function autoSaveAttendance() {
  if (!state.lop) return;
  const status = $('attStatus');
  status.textContent = 'Đang lưu…';
  try {
    await api('/api/attendance', { method: 'PUT', body: { week: week(), lop: state.lop, p: Number($('attP').value) || 0, kp: Number($('attKp').value) || 0 } });
    status.textContent = 'Đã lưu ✓';
    refreshReviewOverlay();
    setTimeout(() => { if (status.textContent === 'Đã lưu ✓') status.textContent = ''; }, 1600);
  } catch (e) { status.textContent = e.message; }
}
function queueAutoSaveAttendance() {
  updateAttPreview();
  clearTimeout(attSaveTimer);
  attSaveTimer = setTimeout(autoSaveAttendance, 700);
}
// Nạp số vắng chào cờ ĐÃ LƯU của lớp đang chọn trong tuần hiện tại vào ô
// P/KP (đổi lớp hay đổi tuần là nạp lại, tránh ghi đè nhầm số của lớp khác)
async function loadAttendanceForClass() {
  if (!state.lop) { $('attP').value = 0; $('attKp').value = 0; updateAttPreview(); return; }
  try {
    const data = await api(`/api/attendance?week=${week()}`);
    const saved = (data.attendance || {})[state.lop];
    $('attP').value = saved ? (saved.p || 0) : 0;
    $('attKp').value = saved ? (saved.kp || 0) : 0;
  } catch { /* không nạp được thì giữ nguyên số đang hiện */ }
  updateAttPreview();
}

// ---------- Nhập từ Zalo: AI tách -> HÀNG CHỜ DUYỆT ----------
// Dán tin nhắn và/hoặc ảnh lúc nào cũng được; AI tách vào hàng chờ (chưa
// tính điểm). Duyệt ngay hoặc để cuối tuần duyệt một lượt đều được — chỉ
// dòng đã duyệt mới thành phiếu/điểm cộng chính thức.
async function loadDrafts() {
  if (!state.me) return;
  try {
    const data = await api(`/api/drafts?week=${week()}`);
    state.drafts = data.drafts || [];
    renderDrafts();
    // Duyệt hết hàng chờ của tuần đã tách -> tự xoá tin gốc (chữ + ảnh) khỏi
    // ô nhập cho khỏi chiếm dung lượng (bạn chốt 04/12/2026). Chỉ xoá khi ô
    // nhập còn nguyên đúng nội dung đã tách — đã sửa/dán tin mới thì thôi.
    const snap = state.zaloSnapshot;
    if (snap && Number(snap.week) === Number(week()) && state.drafts.length === 0
      && $('zaloText').value === snap.text && state.zaloImages.length === snap.imgs) {
      state.zaloSnapshot = null;
      if (snap.text || snap.imgs) {
        clearZaloInput();
        $('zaloOk').textContent = 'Đã duyệt hết hàng chờ — tin gốc đã tự xoá để khỏi chiếm dung lượng.';
      }
    }
  } catch { /* hàng chờ không tải được thì bỏ qua, không chặn việc nhập tay */ }
}
function renderDrafts() {
  const wrap = $('draftList');
  if (!wrap) return;
  $('draftMeta').textContent = `— Tuần ${week()} · ${state.drafts.length} dòng đang chờ`;
  $('btnApproveSure').disabled = !state.drafts.some((d) => !d.unsure);
  if (!state.drafts.length) { wrap.innerHTML = '<p class="muted">Chưa có dòng nào đang chờ duyệt.</p>'; return; }
  const classOpts = (sel) => state.classes.map((c) => `<option value="${esc(c.lop)}" ${c.lop === sel ? 'selected' : ''}>${esc(c.lop)}</option>`).join('');
  // Ô chọn lỗi: Mục tăng dần, trong Mục theo bảng chữ cái; Lỗi khác cuối cùng.
  const violOpts = (sel) => sortViolByMuc(state.violations.filter((v) => !v.manual))
    .concat(sortViolAlpha(state.violations.filter((v) => v.manual)))
    .map((v) => `<option value="${v.id}" ${v.id === sel ? 'selected' : ''}>${esc(v.name)} (${v.points == null ? 'đặc biệt' : v.points})</option>`).join('');
  wrap.innerHTML = state.drafts.map((d) => {
    const v = state.violations.find((x) => x.id === d.violationId);
    const warn = d.unsure ? `<div class="warn">⚠ Cần xem lại${d.aiReason ? `: ${esc(d.aiReason)}` : ''}</div>` : '';
    const by = d.createdByName ? `<span class="muted">· dán bởi ${esc(d.createdByName)}</span>` : '';
    const actions = `<div class="flex">
        <button class="btn small primary" data-approve="${d.id}">✓ Duyệt</button>
        <button class="btn small" data-save-draft="${d.id}">Lưu sửa</button>
        <button class="btn small danger" data-del-draft="${d.id}">Xoá</button>
      </div>`;
    if (d.kind === 'bonus') {
      return `<div class="entry-row" data-did="${d.id}">
        <div><strong>Điểm cộng phong trào</strong> <span class="badge">+${d.points || 0} điểm</span> ${by}</div>
        ${warn}
        <div class="flex">
          <label>Lớp <select data-f="lop">${classOpts(d.lop)}</select></label>
          <label>Điểm cộng <input type="number" data-f="points" value="${d.points || ''}" style="width:90px"></label>
        </div>
        <label>Lý do <input type="text" data-f="note" value="${esc(d.note || '')}"></label>
        ${actions}
      </div>`;
    }
    if (d.kind === 'attendance') {
      return `<div class="entry-row" data-did="${d.id}">
        <div><strong>Vắng chào cờ</strong> <span class="badge">chỉ ghi sĩ số — không tính điểm</span> ${by}</div>
        ${warn}
        <div class="flex">
          <label>Lớp <select data-f="lop">${classOpts(d.lop)}</select></label>
          <label>Vắng có phép (P) <input type="number" data-f="p" value="${d.p ?? 0}" min="0" style="width:80px"></label>
          <label>Vắng không phép (KP) <input type="number" data-f="kp" value="${d.kp ?? 0}" min="0" style="width:80px"></label>
        </div>
        ${actions}
      </div>`;
    }
    const srcSel = v && v.source === 'BOTH'
      ? `<label>Nguồn <select data-f="source"><option value="TNXK" ${d.source !== 'SDB' ? 'selected' : ''}>TNXK</option><option value="SDB" ${d.source === 'SDB' ? 'selected' : ''}>SĐB</option></select></label>` : '';
    return `<div class="entry-row" data-did="${d.id}">
      <div><strong>${esc(d.violationName)}</strong> <span class="badge">${d.pointsView == null ? 'chờ chốt' : d.pointsView + ' điểm'}</span> ${by}</div>
      ${warn}
      <div class="flex">
        <label>Lớp <select data-f="lop">${classOpts(d.lop)}</select></label>
        <label>Lỗi <select data-f="violationId">${violOpts(d.violationId)}</select></label>
        ${srcSel}
      </div>
      ${v && v.per === 'student' && !v.noName
        ? `<label>Tên học sinh (cách nhau bằng dấu phẩy) <input type="text" data-f="students" value="${esc((d.students || []).join(', '))}"></label>`
        : `<label>Số lượng <input type="number" data-f="qty" value="${d.qty || 1}" min="1" style="width:90px"></label>`}
      ${v && v.manual ? `<label>Điểm trừ tự nhập (số âm) <input type="number" data-f="manualPoints" value="${d.manualPoints ?? ''}" style="width:100px"></label>` : ''}
      <label>Ghi chú <input type="text" data-f="note" value="${esc(d.note || '')}"></label>
      ${actions}
    </div>`;
  }).join('');
  applyReviewLock();
}
async function downscaleImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url; });
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally { URL.revokeObjectURL(url); }
}
async function parseZalo() {
  $('zaloErr').textContent = ''; $('zaloOk').textContent = '';
  const btn = $('btnZaloParse');
  btn.disabled = true; btn.textContent = '🤖 Đang tách…';
  try {
    const data = await api('/api/ai/parse', { method: 'POST', body: { week: week(), text: $('zaloText').value, images: state.zaloImages } });
    state.zaloSnapshot = { week: week(), text: $('zaloText').value, imgs: state.zaloImages.length };
    // KHÔNG xoá tin gốc sau khi tách (bạn chốt 04/12/2026): giữ nguyên tin
    // nhắn + ảnh ở ô trên để đối chiếu với hàng chờ xem AI tách đúng chưa;
    // muốn dọn thì bấm nút "Xoá tin đã dán".
    const ignTxt = data.ignored ? ` Bỏ qua ${data.ignored} dòng không phải lỗi (trò chuyện, nhắc lịch).` : '';
    const skipTxt = (data.skipped && data.skipped.length)
      ? ` Không đưa vào hàng chờ ${data.skipped.length} dòng (${data.skipped.map((s) => `${s.lop}: ${s.reason}`).join('; ')}).` : '';
    $('zaloOk').textContent = `Đã tách ${data.created.length} dòng vào hàng chờ duyệt bên dưới.${ignTxt}${skipTxt} Tin gốc vẫn giữ ở ô trên để đối chiếu — kiểm tra xong bấm "Xoá tin đã dán" (đừng bấm tách lại kẻo trùng dòng chờ).`;
    await loadDrafts();
  } catch (e) { $('zaloErr').textContent = e.message; }
  finally { btn.disabled = false; btn.textContent = '🤖 AI tách lỗi'; }
}
function clearZaloInput() {
  $('zaloText').value = ''; state.zaloImages = []; $('zaloImages').value = ''; $('zaloImgInfo').textContent = '';
  $('zaloErr').textContent = ''; $('zaloOk').textContent = '';
  state.zaloSnapshot = null;
}
function collectDraftPatch(id) {
  const row = document.querySelector(`[data-did="${id}"]`);
  const get = (f) => row.querySelector(`[data-f="${f}"]`);
  const d = state.drafts.find((x) => x.id === id);
  if (d.kind === 'bonus') return { lop: get('lop').value, points: Number(get('points').value), note: get('note').value, unsure: false };
  if (d.kind === 'attendance') return { lop: get('lop').value, p: Number(get('p').value), kp: Number(get('kp').value), unsure: false };
  const patch = { lop: get('lop').value, violationId: get('violationId').value, note: get('note').value, unsure: false };
  const src = get('source'); if (src) patch.source = src.value;
  const st = get('students'); if (st) patch.students = st.value.split(',').map((s) => s.trim()).filter(Boolean);
  const q = get('qty'); if (q) patch.qty = Number(q.value);
  const mp = get('manualPoints'); if (mp) patch.manualPoints = mp.value === '' ? null : Number(mp.value);
  return patch;
}
async function saveDraft(id) {
  try { await api(`/api/drafts/${id}`, { method: 'PATCH', body: collectDraftPatch(id) }); await loadDrafts(); }
  catch (e) { alert(e.message); }
}
async function approveDraft(id) {
  try { await api(`/api/drafts/${id}`, { method: 'PATCH', body: collectDraftPatch(id) }); }
  catch (e) { alert('Chưa lưu được phần sửa: ' + e.message); return; }
  try {
    await api(`/api/drafts/${id}/approve`, { method: 'POST' });
    await loadDrafts(); loadMyEntries(); refreshReviewOverlay();
  } catch (e) { alert(e.message); await loadDrafts(); }
}
async function deleteDraft(id) {
  if (!confirm('Xoá dòng chờ này?')) return;
  try { await api(`/api/drafts/${id}`, { method: 'DELETE' }); await loadDrafts(); }
  catch (e) { alert(e.message); }
}
async function approveSure() {
  const ids = state.drafts.filter((d) => !d.unsure).map((d) => d.id);
  if (!ids.length) return;
  try {
    const r = await api('/api/drafts/approve-bulk', { method: 'POST', body: { ids } });
    await loadDrafts(); loadMyEntries(); refreshReviewOverlay();
    if (r.failed && r.failed.length) {
      alert(`Đã duyệt ${r.approved.length} dòng. Còn ${r.failed.length} dòng chưa duyệt được:\n` + r.failed.map((f) => '- ' + f.error).join('\n'));
    }
  } catch (e) { alert(e.message); }
}

// ---------- Tổng hợp (admin) ----------
function buildDetailClassSelect() {
  $('detailClassSelect').innerHTML = state.classes.map((c) => `<option value="${esc(c.lop)}">${esc(c.lop)}</option>`).join('');
}
async function loadSummary() {
  if (state.me.role !== 'admin') return;
  try {
    const data = await api(`/api/summary?week=${week()}`);
    $('summaryMeta').textContent = `Tuần ${data.week} — ${data.locked ? 'ĐÃ KHÓA' : 'chưa khóa'}${data.muc8Points != null ? ` · điểm Mục 8 tuần này: ${data.muc8Points}` : ''}`;
    const lockBtn = $('btnLockWeek');
    lockBtn.textContent = data.locked ? 'Đã khoá' : 'Khóa tuần';
    lockBtn.disabled = !!data.locked;
    lockBtn.style.opacity = data.locked ? '0.55' : '';
    $('summaryTable').innerHTML = `<tr><th>Lớp</th><th>GVCN</th><th>Vắng CC</th><th>TNXK</th><th>Điểm</th><th>SĐB</th><th>Điểm</th><th>Điểm cộng</th><th>Tổng</th><th>Vị thứ toàn trường tuần hiện tại</th><th>Đánh giá</th></tr>` +
      data.rows.map((r) => `<tr class="${r.rank <= 3 ? 'top3' : ''}">
        <td><strong>${esc(r.lop)}</strong>${r.warnings.map((w) => `<div class="warn">⚠ ${esc(w)}</div>`).join('')}</td>
        <td>${esc(r.gvcn || '')}</td><td>${esc(r.vangChaoCo || '')}</td>
        <td>${esc(r.tnxkText || '')}</td><td>${r.tnxkPoints}</td>
        <td>${esc(r.sdbText || '')}</td><td>${r.sdbPoints + (r.hasMuc8 ? (r.muc8Points ?? 0) : 0)}</td>
        <td>${r.bonusPoints || 0}</td>
        <td><strong>${r.total}</strong></td><td>${r.rank}</td><td>${esc(r.danhGia || '')}</td></tr>`).join('');
    const sel = $('detailClassSelect');
    const current = sel.value;
    sel.innerHTML = data.rows.map((r) => `<option value="${esc(r.lop)}">${esc(r.lop)}</option>`).join('');
    if (current) sel.value = current;
  } catch (e) { $('summaryMeta').textContent = e.message; }
}
async function loadCumulative() {
  if (state.me.role !== 'admin') return;
  try {
    const sel = $('cumWeekSelect');
    const upto = sel.value ? Number(sel.value) : 0;
    const data = await api(`/api/cumulative${upto ? `?upto=${upto}` : ''}`);
    const current = sel.value;
    sel.innerHTML = (data.weeks || []).map((w) => `<option value="${w}">Tuần ${w}</option>`).join('');
    sel.value = current && (data.weeks || []).includes(Number(current)) ? current : data.upto;
    $('cumMeta').textContent = `Tổng điểm từ đầu năm học đến hết tuần ${data.upto} · ${data.rows.length} lớp`;
    // Cột từng tuần liên tục từ tuần có dữ liệu đầu tiên đến tuần đang chọn;
    // cột Lớp + GVCN ghim bên trái để xem trên điện thoại không bị khuất.
    const startW = (data.weeks && data.weeks.length) ? Math.min(...data.weeks.filter((w) => w <= data.upto)) : data.upto;
    const wks = [];
    for (let w = startW; w <= data.upto; w++) wks.push(w);
    $('cumTable').innerHTML = `<tr><th class="sticky1">Lớp</th><th class="sticky2">GVCN</th>${wks.map((w) => `<th>T${w}</th>`).join('')}<th>Tổng điểm trừ</th><th>Vị thứ toàn trường</th></tr>` +
      data.rows.map((r) => `<tr class="${r.rank <= 3 ? 'top3' : ''}">
        <td class="sticky1"><strong>${esc(r.lop)}</strong></td><td class="sticky2">${esc(r.gvcn || '')}</td>
        ${wks.map((w) => `<td>${r.weekly && r.weekly[w] !== undefined ? r.weekly[w] : '–'}</td>`).join('')}
        <td><strong>${r.total}</strong></td><td>${r.rank}</td></tr>`).join('');
  } catch (e) { $('cumMeta').textContent = e.message; }
  loadViolators();
}
// Danh sách học sinh vi phạm từ X lần trở lên, tính đến hết tuần đang chọn
// ở bảng tổng điểm — anh Sinh dùng để nhắc GVCN khi xếp hạnh kiểm.
async function loadViolators() {
  if (state.me.role !== 'admin') return;
  try {
    const upto = $('cumWeekSelect').value ? Number($('cumWeekSelect').value) : 0;
    const min = Math.max(1, Number($('violMin').value) || 3);
    const data = await api(`/api/frequent-violators?upto=${upto}&min=${min}`);
    $('violMeta').textContent = `Có ${data.rows.length} học sinh vi phạm từ ${data.min} lần trở lên, tính đến hết tuần ${data.upto}`;
    $('violTable').innerHTML = '<tr><th>Lớp</th><th>GVCN</th><th>Học sinh</th><th>Số lần</th><th style="min-width:700px">Các tuần và lỗi vi phạm</th></tr>' +
      (data.rows.length ? data.rows.map((r) => `<tr class="fvmain"><td><strong>${esc(r.lop)}</strong></td><td>${esc(r.gvcn || '')}</td><td>${esc(r.name)}${(r.variants && r.variants.length > 1) ? `<div class="muted" style="font-size:.85em">(${r.variants.map(esc).join(', ')})</div>` : ''}</td><td>${r.count}</td><td style="min-width:700px">${(r.weekDetails || []).map((wd) => `<strong>T${wd.week}</strong> (${wd.names.map(esc).join(', ')})`).join(' · ')}</td></tr>`).join('')
        : '<tr><td colspan="5" class="muted">Chưa có học sinh nào đạt mức này.</td></tr>');
  } catch (e) { $('violMeta').textContent = e.message; }
}
// ---------- Tab Đánh giá và tổng hợp (chỉ quản trị) ----------
const EVAL_STATUS_LABELS = [['chua-xu-ly', 'Chưa xử lý'], ['dang-ho-tro', 'Đang hỗ trợ'], ['da-on', 'Đã ổn']];
const evalDelta = (d) => (d == null ? '–' : (d > 0 ? `+${d}` : String(d)));
async function loadEvaluation() {
  if (!state.me || state.me.role !== 'admin') return;
  if (!state.evalBound) {
    state.evalBound = true;
    $('evalWeekSelect').addEventListener('change', loadEvaluation);
    $('btnEvalExport').addEventListener('click', () => {
      window.location.href = `/api/admin/evaluation/export?week=${encodeURIComponent($('evalWeekSelect').value || '')}`;
    });
  }
  $('evalErr').textContent = '';
  try {
    const sel = $('evalWeekSelect');
    const weekSel = sel.value ? Number(sel.value) : 0;
    const data = await api(`/api/admin/evaluation${weekSel ? `?week=${weekSel}` : ''}`);
    state.evaluation = data;
    sel.innerHTML = (data.lockedWeeks || []).map((w) => `<option value="${w}">Tuần ${w}</option>`).join('');
    if (data.selectedWeek != null) sel.value = data.selectedWeek;
    renderEvaluation(data);
  } catch (e) { $('evalErr').textContent = e.message; }
}
function renderEvaluation(data) {
  // 1. Xu hướng toàn trường
  $('evalTrendMeta').textContent = data.trend.length
    ? `Theo ${data.trend.length} tuần đã khoá. Tỷ lệ tính trên tổng sĩ số các lớp có ghi sĩ số.`
    : 'Chưa có tuần nào đã khoá để đánh giá.';
  $('evalTrendTable').innerHTML = '<tr><th>Tuần</th><th>Lượt vi phạm</th><th>So tuần trước</th><th>Tỷ lệ/100 HS</th><th>So tuần trước</th><th>Tổng điểm trừ</th><th>So tuần trước</th><th>Vắng p chào cờ</th><th>Vắng kp chào cờ</th></tr>'
    + data.trend.map((t) => `<tr><td><strong>${t.week}</strong></td><td>${t.qty}</td><td>${evalDelta(t.qtyDelta)}</td><td>${t.rate == null ? '–' : t.rate}</td><td>${evalDelta(t.rateDelta)}</td><td>${t.points}</td><td>${evalDelta(t.pointsDelta)}</td><td>${t.p}</td><td>${t.kp}</td></tr>`).join('');
  $('evalBreakdown').textContent = data.breakdown
    ? `Tuần ${data.breakdown.week} (mới nhất): khối 10: ${data.breakdown.byKhoi['10'] || 0} lượt · khối 11: ${data.breakdown.byKhoi['11'] || 0} lượt · khối 12: ${data.breakdown.byKhoi['12'] || 0} lượt — TNXK: ${data.breakdown.bySource.TNXK} lượt · Sổ đầu bài: ${data.breakdown.bySource.SDB} lượt.`
    : '';
  // 2. Lỗi hay gặp
  const cm = data.common;
  $('evalCommonMeta').textContent = cm.week != null
    ? `Tuần ${cm.week}: ${cm.weekTotal} lượt · lũy kế đến hết tuần ${cm.week}: ${cm.cumTotal} lượt. Hiện 15 lỗi nhiều lượt nhất của tuần; bản Excel có đủ.`
    : 'Chưa có tuần đã khoá.';
  const cumById = new Map((cm.cumRows || []).map((r) => [r.violationId, r]));
  $('evalCommonTable').innerHTML = `<tr><th style="min-width:260px">Lỗi</th><th>Lượt tuần ${cm.week ?? ''}</th><th>Tỷ trọng %</th><th>So tuần trước</th><th>Khối tập trung</th><th>Lượt lũy kế</th><th>Tỷ trọng %</th><th>Khối tập trung</th></tr>`
    + ((cm.weekRows || []).slice(0, 15).map((r) => {
      const c = cumById.get(r.violationId);
      return `<tr><td>${esc(r.name)}</td><td>${r.qty}</td><td>${r.share}</td><td>${evalDelta(r.delta)}</td><td>${r.topKhoi ? `Khối ${esc(r.topKhoi.khoi)} (${r.topKhoi.qty})` : '–'}</td><td>${c ? c.qty : 0}</td><td>${c ? c.share : 0}</td><td>${c && c.topKhoi ? `Khối ${esc(c.topKhoi.khoi)} (${c.topKhoi.qty})` : '–'}</td></tr>`;
    }).join('') || '<tr><td colspan="8" class="muted">Tuần này chưa ghi lỗi nào.</td></tr>');
  // 3. Lớp cần chú ý
  const ca = data.classesAttention;
  const classTable = (title, rows, cols) => `<p style="margin:10px 0 4px;font-weight:700;color:#0369a1">${title}</p>`
    + (rows.length
      ? `<div class="tablewrap"><table><tr><th>Lớp</th><th style="min-width:200px">GVCN</th>${cols.head}</tr>${rows.map(cols.row).join('')}</table></div>`
      : '<p class="muted">Không có lớp nào.</p>');
  $('evalClasses').innerHTML = ca.week == null
    ? '<p class="muted">Chưa có tuần đã khoá.</p>'
    : classTable(`Tụt nhanh nhất so với tuần ${ca.prevWeek ?? 'trước'}`, ca.dropped, {
        head: '<th>Điểm tuần này</th><th>Điểm tuần trước</th><th>Biến động</th>',
        row: (r) => `<tr><td><strong>${esc(r.lop)}</strong></td><td>${esc(r.gvcn || '')}</td><td>${r.total}</td><td>${r.prevTotal}</td><td>${evalDelta(r.delta)}</td></tr>`,
      })
      + classTable(`Tiến bộ nhất so với tuần ${ca.prevWeek ?? 'trước'}`, ca.improved, {
        head: '<th>Điểm tuần này</th><th>Điểm tuần trước</th><th>Biến động</th>',
        row: (r) => `<tr><td><strong>${esc(r.lop)}</strong></td><td>${esc(r.gvcn || '')}</td><td>${r.total}</td><td>${r.prevTotal}</td><td>${evalDelta(r.delta)}</td></tr>`,
      })
      + classTable('Điểm trừ lũy kế cao kéo dài', ca.prolonged, {
        head: '<th>Tổng điểm trừ lũy kế</th><th>Số tuần đã khoá</th>',
        row: (r) => `<tr><td><strong>${esc(r.lop)}</strong></td><td>${esc(r.gvcn || '')}</td><td>${r.total}</td><td>${r.weeks}</td></tr>`,
      });
  // 4. Học sinh cần hỗ trợ
  $('evalStudentsMeta').textContent = `Có ${data.students.length} học sinh vi phạm từ 3 lần trở lên. AI chỉ nhận định từ dữ liệu lỗi đã ghi, là gợi ý để GVCN quyết định.`;
  $('evalStudents').innerHTML = data.students.length ? data.students.map((r, i) => `
    <div class="entry-row" style="display:block;padding:10px 4px">
      <div><strong>${esc(r.name)}</strong> — ${esc(r.lop)} · GVCN: ${esc(r.gvcn || '')} · ${r.count} lần · tuần gần nhất: ${r.lastWeek ?? '–'}</div>
      <div class="muted">${(r.weekDetails || []).map((wd) => `<strong>T${wd.week}</strong> (${wd.names.map(esc).join(', ')})`).join(' · ')}</div>
      <div class="flex" style="flex-wrap:wrap;gap:6px;margin-top:8px">
        ${EVAL_STATUS_LABELS.map(([val, label]) => `<button class="btn small${r.status === val ? ' primary' : ''}" data-eval-status="${i}|${val}" aria-pressed="${r.status === val}">${r.status === val ? 'Đang chọn: ' : ''}${label}</button>`).join('')}
        <button class="btn small" data-eval-ai="${i}">${r.ai ? 'AI phân tích lại' : 'AI phân tích'}</button>
      </div>
      <div id="evalAi-${i}">${r.ai ? evalAiHtml(r.ai) : ''}</div>
    </div>`).join('')
    : '<p class="muted">Chưa có học sinh nào vi phạm từ 3 lần trở lên.</p>';
  // 5. Học sinh vi phạm lỗi nghiêm trọng
  const sr = data.serious || { rows: [], byType: [], totalStudents: 0 };
  $('evalSeriousMeta').textContent = `Lũy kế đến hết tuần ${sr.week ?? '–'} (chỉ tuần đã khoá): ${sr.totalStudents} học sinh · `
    + (sr.byType || []).map((t) => `${t.name}: ${t.count} lượt`).join(' · ') + '.';
  $('evalSerious').innerHTML = sr.rows.length
    ? `<div class="tablewrap"><table><tr><th>Lớp</th><th style="min-width:200px">GVCN</th><th style="min-width:200px">Học sinh</th><th>Số lần</th><th style="min-width:340px">Chi tiết lỗi nghiêm trọng</th></tr>`
      + sr.rows.map((r) => `<tr><td><strong>${esc(r.lop)}</strong></td><td>${esc(r.gvcn || '')}</td><td><strong>${esc(r.name)}</strong></td><td>${r.count}</td><td>${r.items.map((it) => `<strong>T${it.week}</strong> ${esc(it.name)}${it.note ? ` — ${esc(it.note)}` : ''}`).join('<br>')}</td></tr>`).join('')
      + '</table></div>'
    : '<p class="muted">Chưa có học sinh nào vi phạm lỗi nghiêm trọng.</p>';
  document.querySelectorAll('[data-eval-status]').forEach((b) => b.addEventListener('click', async () => {
    const [idx, status] = b.dataset.evalStatus.split('|');
    const stu = data.students[Number(idx)];
    if (!stu || stu.status === status) return;
    b.disabled = true;
    try {
      await api('/api/admin/evaluation/status', { method: 'POST', body: { lop: stu.lop, name: stu.name, status } });
      stu.status = status;
      renderEvaluation(data);
    } catch (e) { $('evalErr').textContent = e.message; b.disabled = false; }
  }));
  document.querySelectorAll('[data-eval-ai]').forEach((b) => b.addEventListener('click', async () => {
    const idx = Number(b.dataset.evalAi);
    const stu = data.students[idx];
    if (!stu) return;
    b.disabled = true; b.textContent = 'AI đang phân tích…';
    try {
      const d = await api('/api/admin/evaluation/ai', { method: 'POST', body: { lop: stu.lop, name: stu.name, week: data.selectedWeek } });
      stu.ai = d.ai;
      renderEvaluation(data);
    } catch (e) {
      $('evalErr').textContent = e.message;
      b.disabled = false; b.textContent = stu.ai ? 'AI phân tích lại' : 'AI phân tích';
    }
  }));
}
function evalAiHtml(ai) {
  const when = ai.at ? new Date(ai.at).toLocaleString('vi-VN') : '';
  return `<div style="margin-top:8px;padding:10px 12px;background:#f0f9ff;border:1px solid #bae6fd;border-radius:10px">
    <div><strong>Mức ưu tiên: ${esc(ai.priority)}</strong>${when ? ` <span class="muted">· phân tích ${esc(when)}${ai.uptoWeek ? `, đến hết tuần ${ai.uptoWeek}` : ''}</span>` : ''}</div>
    <div style="margin-top:4px"><strong>Dấu hiệu chính:</strong> ${esc(ai.signs)}</div>
    <div style="margin-top:4px"><strong>Hướng xử lý cho GVCN:</strong> ${esc(ai.actions)}</div>
  </div>`;
}
// ---------- Sao lưu & khôi phục (tab Tài khoản, chỉ quản trị) ----------
async function loadSnapshots() {
  if (!state.me || state.me.role !== 'admin') return;
  try {
    const data = await api('/api/admin/snapshots');
    const fmt = (iso) => new Date(iso).toLocaleString('vi-VN');
    $('snapshotList').innerHTML = data.snapshots.length
      ? data.snapshots.map((s) => `<div class="entry-row"><strong>${fmt(s.at)}</strong> · ${esc(s.label || 'Bản chụp')} · ${s.entries} phiếu <button class="btn small" data-restore-snap="${esc(s.at)}">Khôi phục bản này</button></div>`).join('')
      : '<p class="muted">Chưa có bản chụp nào. Hệ thống sẽ tự chụp khi khoá tuần, hoặc anh bấm "Chụp bản sao ngay".</p>';
    document.querySelectorAll('[data-restore-snap]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm(`Khôi phục dữ liệu về bản chụp ${fmt(b.dataset.restoreSnap)}? Dữ liệu hiện tại sẽ được tự chụp lại một bản trước khi khôi phục.`)) return;
      try {
        const r = await api(`/api/admin/snapshots/${encodeURIComponent(b.dataset.restoreSnap)}/restore`, { method: 'POST', body: {} });
        alert(`Đã khôi phục xong (${r.entries} phiếu). Trang sẽ tải lại.`);
        location.reload();
      } catch (e) { $('backupErr').textContent = e.message; }
    }));
  } catch (e) { $('backupErr').textContent = e.message; }
}
async function loadClassDetail() {
  const lop = $('detailClassSelect').value;
  const data = await api(`/api/class-detail?week=${week()}&lop=${encodeURIComponent(lop)}`);
  $('classDetail').innerHTML = `
    <p><strong>${esc(data.row.lop)}</strong> — GVCN: ${esc(data.row.gvcn || '')} · TNXK ${data.row.tnxkPoints} · SĐB ${data.row.sdbPoints + (data.row.hasMuc8 ? (data.row.muc8Points ?? 0) : 0)} · Tổng <strong>${data.row.total}</strong> · Vị thứ toàn trường tuần hiện tại ${data.row.rank}</p>
    ${data.entries.length ? data.entries.map((e) => entryRowHtml(e, false)).join('') : '<p class="muted">Chưa có lỗi nào.</p>'}`;
}

// ---------- Nhập tuần từ file Excel tổng hợp (admin) ----------
async function importExcel() {
  $('importErr').textContent = '';
  $('importResult').innerHTML = '';
  const file = $('importFile').files[0];
  if (!file) { $('importErr').textContent = 'Chưa chọn file Excel'; return; }
  const btn = $('btnImport');
  btn.disabled = true; btn.textContent = 'Đang nhập...';
  try {
    const buf = await file.arrayBuffer();
    let binary = '';
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    const data = await api('/api/admin/import-excel', { method: 'POST', body: { week: week(), fileBase64: btoa(binary) } });
    $('importResult').innerHTML = `
      <p class="ok">Đã nhập <strong>${data.created} phiếu</strong> cho tuần ${week()}.</p>
      ${data.warnings.length ? `<div class="warn">Lưu ý:<br>${data.warnings.map((w) => `• ${esc(w)}`).join('<br>')}</div>` : ''}
      <div class="tablewrap"><table>
        <tr><th>Lớp</th><th>TNXK</th><th>SĐB</th><th>Tổng</th><th>Vị thứ toàn trường tuần hiện tại</th></tr>
        ${data.rows.map((r) => `<tr><td><strong>${esc(r.lop)}</strong></td><td>${r.tnxkPoints}</td><td>${r.sdbPoints}</td><td><strong>${r.total}</strong></td><td>${r.rank}</td></tr>`).join('')}
      </table></div>`;
    loadMyEntries(); loadSummary();
  } catch (e) { $('importErr').textContent = e.message; }
  btn.disabled = false; btn.textContent = 'Nhập file cho tuần đang chọn';
}

// ---------- Tài khoản (admin) ----------
function updateGvcnBadge() {
  const btn = document.querySelector('#tabbar .tabbtn[data-tab="users"]');
  if (!btn) return;
  const old = btn.querySelector('.tabbadge');
  if (old) old.remove();
  if (state.gvcnPending > 0) btn.insertAdjacentHTML('beforeend', `<span class="tabbadge">${state.gvcnPending}</span>`);
}
let accessLogData = [];
function renderAccessLog() {
  const f = $('accessLogFilter').value;
  const rows = accessLogData.filter((x) => !f || x.username === f).slice(0, 50);
  $('accessLogList').innerHTML = rows.length
    ? rows.map((x) => `<div class="entry-row"><div><strong>${esc(x.displayName || '')}</strong> (${esc(x.username)}) ${x.type === 'login' ? 'đăng nhập' : `xem lớp <strong>${esc(x.lop || '')}</strong> tuần ${x.week}`}</div><div class="meta">${new Date(x.at).toLocaleString('vi-VN')}${x.device ? ` · ${esc(x.device)}` : ''}${x.ip ? ` · IP ${esc(x.ip)}` : ''}</div></div>`).join('')
    : '<p class="muted">Chưa có lịch sử.</p>';
}
async function loadAccessLog() {
  try {
    const data = await api('/api/admin/access-log');
    accessLogData = data.log || [];
    const users = [...new Map(accessLogData.map((x) => [x.username, x.displayName])).entries()];
    const cur = $('accessLogFilter').value;
    $('accessLogFilter').innerHTML = '<option value="">Tất cả tài khoản</option>' + users.map(([u, n]) => `<option value="${esc(u)}">${esc(n || u)} (${esc(u)})</option>`).join('');
    $('accessLogFilter').value = cur;
    if (!$('accessLogFilter').dataset.bound) { $('accessLogFilter').dataset.bound = '1'; $('accessLogFilter').addEventListener('change', renderAccessLog); }
    renderAccessLog();
  } catch { /* bỏ qua */ }
}
async function loadStudentsCount() {
  try {
    const data = await api('/api/admin/students');
    $('studentsCount').textContent = `Đang có ${data.total} học sinh trong danh sách.`;
  } catch { /* bỏ qua */ }
}
// Các mục đánh số trong tab Tài khoản GVCN (1-5) và Tài khoản TNXK (1-3)
// mặc định thu gọn, chỉ hiện tiêu đề, ấn vào mới mở (bạn yêu cầu
// 13/12/2026) — cùng kiểu mục thu gọn của tab Ôn thi TN. Mục 2-4 của
// GVCN là h4 nằm chung thẻ với mục 1 nên gom nội dung tới tiêu đề đánh
// số kế tiếp; phần "Cấp hàng loạt" không đánh số thuộc về mục 1.
function collapseNumberedHeadings(selector) {
  const isNumbered = (el) => el && (el.tagName === 'H3' || el.tagName === 'H4')
    && /^\s*\d+\.\s/.test(el.textContent);
  document.querySelectorAll(selector).forEach((h) => {
    if (!isNumbered(h) || h.dataset.accsec) return;
    h.dataset.accsec = '1';
    const body = document.createElement('div');
    body.hidden = true;
    body.style.marginTop = '8px';
    h.after(body);
    while (body.nextSibling && !isNumbered(body.nextSibling)) {
      body.appendChild(body.nextSibling);
    }
    const arrow = document.createElement('span');
    arrow.textContent = ' ▸';
    arrow.style.color = '#0369a1';
    h.appendChild(arrow);
    h.style.cursor = 'pointer';
    h.style.margin = (h.parentElement && h.parentElement.classList.contains('card')
      && h.parentElement.firstElementChild === h) ? '0' : '10px 0 0';
    h.addEventListener('click', () => {
      body.hidden = !body.hidden;
      arrow.textContent = body.hidden ? ' ▸' : ' ▾';
    });
  });
}
function setupAccountSections() {
  collapseNumberedHeadings('#accTnxk h3, #accGvcn h3, #accGvcn h4');
}
// Mọi tab còn lại (trừ Nhập lỗi — để mở hết cho dễ cuộn khi nhập, và
// Ôn thi TN đã thu gọn riêng) các mục đánh số cũng mặc định thu gọn,
// ấn tiêu đề mới mở (bạn yêu cầu 13/12/2026). Gồm cả mục 6 Sao lưu
// của tab Tài khoản (h3 trực tiếp trong thẻ ngoài cùng).
function setupTabSections() {
  collapseNumberedHeadings(
    '#tab-summary h3, #tab-summary h4, #tab-cumulative h3, #tab-cumulative h4, #tab-evaluation h3, #tab-evaluation h4,'
    + ' #tab-classes h3, #tab-classes h4, #tab-violations h3, #tab-violations h4,'
    + ' #tab-reports h3, #tab-reports h4, #tab-users > .card > h3');
}
function buildUsersTab() {
  setupAccountSections();
  loadUsers();
  if (!state.studentsBound) {
    state.studentsBound = true;
    $('btnStudentsBulk').addEventListener('click', async () => {
      $('studentsErr').textContent = ''; $('studentsOk').textContent = '';
      const btn = $('btnStudentsBulk');
      btn.disabled = true; btn.textContent = 'Đang nạp…';
      try {
        const d = await api('/api/admin/students/bulk', { method: 'POST', body: { text: $('studentsText').value } });
        $('studentsOk').textContent = `Đã thêm ${d.added} học sinh · bỏ qua ${d.skipped} dòng trùng · ${d.errors} dòng lỗi. Tổng danh sách: ${d.total} học sinh.`;
        $('studentsText').value = '';
        loadStudentsCount();
      } catch (e) { $('studentsErr').textContent = e.message; }
      btn.disabled = false; btn.textContent = '⬇ Nạp danh sách học sinh';
    });
    document.querySelectorAll('[data-acctab]').forEach((b) => b.addEventListener('click', () => {
      document.querySelectorAll('[data-acctab]').forEach((x) => x.classList.toggle('active', x === b));
      $('accTnxk').hidden = b.dataset.acctab !== 'tnxk';
      $('accGvcn').hidden = b.dataset.acctab !== 'gvcn';
      $('backupTitle').textContent = (b.dataset.acctab === 'gvcn' ? '6' : '4') + '. Sao lưu & khôi phục dữ liệu';
    }));
    $('btnMgrCreate').addEventListener('click', async () => {
      $('mgrErr').textContent = ''; $('mgrOk').textContent = '';
      const perms = [];
      if ($('mgrOnthi').checked) perms.push('onthi');
      if ($('mgrReports').checked) perms.push('reports');
      if (!perms.length) { $('mgrErr').textContent = 'Chọn ít nhất một tab quản lý.'; return; }
      try {
        const d = await api('/api/admin/users', { method: 'POST', body: {
          displayName: $('mgrName').value.trim(), username: $('mgrUser').value.trim().toLowerCase(),
          password: $('mgrPass').value, khoi: [], nguon: [], perms } });
        $('mgrOk').textContent = `✅ Đã tạo tài khoản ${d.user.username}.`;
        $('mgrName').value = ''; $('mgrUser').value = '';
        loadUsers();
      } catch (e) { $('mgrErr').textContent = e.message; }
    });
    $('btnGvcnCreate').addEventListener('click', async () => {
      $('gvcnErr').textContent = ''; $('gvcnOk').textContent = '';
      try {
        const d = await api('/api/admin/users', { method: 'POST', body: {
          role: 'gvcn', displayName: $('gvcnName').value.trim(), lop: $('gvcnLop').value,
          username: $('gvcnUser').value.trim().toLowerCase(), password: $('gvcnPass').value,
        } });
        $('gvcnOk').textContent = `Đã cấp: ${d.user.displayName} · lớp ${d.user.lop} · tên đăng nhập ${d.user.username} · mật khẩu ${$('gvcnPass').value}`;
        $('gvcnName').value = ''; $('gvcnUser').value = '';
        loadUsers();
      } catch (e) { $('gvcnErr').textContent = e.message; }
    });
    $('btnGvcnBulk').addEventListener('click', async () => {
      const btn = $('btnGvcnBulk');
      if (btn.disabled) return;
      btn.disabled = true; btn.textContent = 'Đang cấp…';
      $('gvcnBulkErr').textContent = ''; $('gvcnBulkOk').textContent = '';
      try {
        const d = await api('/api/admin/gvcn-bulk', { method: 'POST', body: { text: $('gvcnBulkText').value } });
        $('gvcnBulkOk').textContent = `Đã cấp ${d.added} tài khoản${d.skipped.length ? ` · bỏ qua ${d.skipped.length} dòng: ${d.skipped.join(' | ')}` : ''}`;
        if (!d.skipped.length) $('gvcnBulkText').value = '';
        loadUsers();
      } catch (e) { $('gvcnBulkErr').textContent = e.message; }
      btn.disabled = false; btn.textContent = '⬇ Cấp hàng loạt';
    });
    $('btnStudentsClear').addEventListener('click', async () => {
      if (!confirm('Xoá toàn bộ danh sách học sinh?')) return;
      try { await api('/api/admin/students', { method: 'DELETE' }); loadStudentsCount(); }
      catch (e) { $('studentsErr').textContent = e.message; }
    });
  }
}
async function loadUsers() {
  const data = await api('/api/admin/users');
  const lopSel = $('gvcnLop');
  if (lopSel && !lopSel.options.length) {
    lopSel.innerHTML = (state.classes || []).map((c) => `<option value="${esc(c.lop)}">${esc(c.lop)}</option>`).join('');
  }
  const staff = data.users.filter((u) => u.role !== 'gvcn' && !(u.perms && u.perms.length));
  const managers = data.users.filter((u) => u.role !== 'gvcn' && u.perms && u.perms.length);
  const gvcns = data.users.filter((u) => u.role === 'gvcn');
  state.gvcnPending = gvcns.filter((u) => !u.approved).length;
  updateGvcnBadge();
  $('gvcnList').innerHTML = gvcns.length ? gvcns.map((u) => `
    <div class="entry-row"><strong>${esc(u.displayName)}</strong> · ${esc(u.username)} · lớp <strong>${esc(u.lop || '')}</strong> · ${u.approved ? '<strong style="color:#16a34a">Đã duyệt</strong>' : '<strong style="color:#dc2626">Chờ duyệt</strong>'} ${u.active ? '' : '· <span class="err">ĐÃ THU HỒI</span>'}
      <div class="flex">
        ${u.approved ? '' : `<button class="btn small primary" data-gvcn-approve="${u.id}">Duyệt</button>`}
        <button class="btn small" data-gvcn-class="${u.id}">Gắn lại lớp</button>
        <button class="btn small" data-reset="${u.id}">Đặt lại mật khẩu</button>
        <button class="btn small" data-toggle="${u.id}">${u.active ? 'Thu hồi quyền' : 'Mở lại quyền'}</button>
        <button class="btn small danger" data-deluser="${u.id}">Xóa</button>
      </div></div>`).join('') : '<p class="muted">Chưa có GVCN nào đăng kí.</p>';
  document.querySelectorAll('[data-gvcn-approve]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/api/admin/users/${b.dataset.gvcnApprove}`, { method: 'PATCH', body: { approved: true } }); }
    catch (e) { alert(e.message); }
    loadUsers();
  }));
  document.querySelectorAll('[data-gvcn-class]').forEach((b) => b.addEventListener('click', async () => {
    const u = data.users.find((x) => x.id === b.dataset.gvcnClass);
    const val = prompt(`Gắn tài khoản ${u.displayName} với lớp chủ nhiệm nào? (vd: 10A01)`, u.lop || '');
    if (!val) return;
    try { await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { lop: val.trim().toUpperCase() } }); }
    catch (e) { alert(e.message); }
    loadUsers();
  }));
  loadAccessLog(); loadStudentsCount();
  // Tài khoản giáo viên quản lý tab gom chung chỗ với GVCN (bạn chốt 13/12/2026)
  $('managerList').innerHTML = managers.length ? managers.map((u) => `
    <div class="entry-row"><strong>${esc(u.displayName)}</strong> · ${esc(u.username)} · <strong>${esc(permLabel(u.perms))}</strong> ${u.active ? '' : '· <span class="err">ĐÃ KHÓA</span>'}
      <div class="flex">
        <button class="btn small" data-toggle="${u.id}">${u.active ? 'Khóa' : 'Mở khóa'}</button>
        <button class="btn small" data-perms="${u.id}">Sửa quyền tab</button>
        <button class="btn small" data-reset="${u.id}">Đặt lại mật khẩu</button>
        <button class="btn small danger" data-deluser="${u.id}">Xóa</button>
      </div></div>`).join('') : '<p class="muted">Chưa có tài khoản giáo viên quản lý tab nào.</p>';
  $('userList').innerHTML = staff.length ? staff.map((u) => `
    <div class="entry-row"><strong>${esc(u.displayName)}</strong> · ${esc(u.username)} · ${(u.perms && u.perms.length) ? `<strong>${esc(permLabel(u.perms))}</strong>` : `TNXK · khối: <strong>${(u.khoi || []).join(', ') || 'chưa gán'}</strong> · nguồn: <strong>${(u.nguon && u.nguon.length ? u.nguon : ['TNXK', 'SDB']).join(', ')}</strong>`} ${u.active ? '' : '· <span class="err">ĐÃ KHÓA</span>'}
      <div class="flex">
        <button class="btn small" data-toggle="${u.id}">${u.active ? 'Khóa' : 'Mở khóa'}</button>
        ${(u.perms && u.perms.length) ? `<button class="btn small" data-perms="${u.id}">Sửa quyền tab</button>` : ''}
        <button class="btn small" data-khoi="${u.id}">Sửa khối</button>
        <button class="btn small" data-nguon="${u.id}">Sửa nguồn</button>
        <button class="btn small" data-reset="${u.id}">Đặt lại mật khẩu</button>
        <button class="btn small danger" data-deluser="${u.id}">Xóa</button>
      </div></div>`).join('') : '<p class="muted">Chưa có tài khoản nào.</p>';
  document.querySelectorAll('[data-perms]').forEach((b) => b.addEventListener('click', async () => {
    const u = data.users.find((x) => x.id === b.dataset.perms);
    const val = prompt(`Quyền quản lý tab của ${u.displayName}: ghi "onthi" (Ôn thi TN), "reports" (Phản ánh HS) hoặc cả hai cách nhau dấu phẩy:`, (u.perms || []).join(', '));
    if (val === null) return;
    try {
      await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { perms: val.split(',').map((s) => s.trim()).filter(Boolean) } });
    } catch (e) { alert(e.message); }
    loadUsers();
  }));
  document.querySelectorAll('[data-khoi]').forEach((b) => b.addEventListener('click', async () => {
    const val = prompt('Khối phụ trách, cách nhau bằng dấu phẩy (vd: 10,11). Để trống = chưa gán khối nào:');
    if (val === null) return;
    await api(`/api/admin/users/${b.dataset.khoi}`, { method: 'PATCH', body: { khoi: val.split(',').map((s) => s.trim()).filter(Boolean) } });
    loadUsers();
  }));
  document.querySelectorAll('[data-nguon]').forEach((b) => b.addEventListener('click', async () => {
    const u = data.users.find((x) => x.id === b.dataset.nguon);
    const cur = (u.nguon && u.nguon.length ? u.nguon : ['TNXK', 'SDB']).join(', ');
    const val = prompt(`Nguồn được nhập của ${u.displayName}, cách nhau bằng dấu phẩy (TNXK, SDB). Phải có ít nhất 1 nguồn:`, cur);
    if (val === null) return;
    try {
      await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { nguon: val.split(',').map((s) => s.trim()).filter(Boolean) } });
    } catch (e) { alert(e.message); }
    loadUsers();
  }));
  document.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', async () => {
    const u = data.users.find((x) => x.id === b.dataset.toggle);
    await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { active: !u.active } });
    loadUsers();
  }));
  document.querySelectorAll('[data-reset]').forEach((b) => b.addEventListener('click', async () => {
    const pw = prompt('Mật khẩu mới (≥ 6 ký tự):');
    if (!pw) return;
    await api(`/api/admin/users/${b.dataset.reset}`, { method: 'PATCH', body: { password: pw } });
    alert('Đã đặt lại mật khẩu');
  }));
  document.querySelectorAll('[data-deluser]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Xóa tài khoản này?')) return;
    await api(`/api/admin/users/${b.dataset.deluser}`, { method: 'DELETE' });
    loadUsers();
  }));
}
async function createUser() {
  $('userErr').textContent = '';
  $('userOk').textContent = '';
  try {
    const khoi = [...document.querySelectorAll('.uKhoi:checked')].map((i) => i.value);
    const nguon = [...document.querySelectorAll('.uNguon:checked')].map((i) => i.value);
    const perms = [];
    const data = await api('/api/admin/users', {
      method: 'POST',
      body: { displayName: $('uName').value, password: $('uPass').value, username: $('uUser').value, khoi, nguon, perms },
    });
    $('uName').value = '';
    $('uPass').value = '';
    $('uUser').value = '';
    $('userOk').textContent = `✅ Đã tạo tài khoản — tên đăng nhập: ${data.user.username}. Hãy đăng nhập thử bằng đúng tên này trước khi phát cho HS. (Form đã xoá trắng sẵn cho lần tạo tiếp theo.)`;
    loadUsers();
  } catch (e) { $('userErr').textContent = e.message; }
}
async function bulkUsers() {
  const khoi = [...document.querySelectorAll('.bulkKhoi:checked')].map((i) => i.value);
  const nguon = [...document.querySelectorAll('.bulkNguon:checked')].map((i) => i.value);
  const data = await api('/api/admin/users/bulk', { method: 'POST', body: { text: $('bulkText').value, khoi, nguon } });
  $('bulkResult').innerHTML = `
    <p class="ok">Đã tạo ${data.created.length} tài khoản. Chép lại danh sách này để phát cho các bạn (mật khẩu chỉ hiện lần này):</p>
    <pre class="detail">${data.created.map((c) => `${c.displayName} (khối ${(c.khoi || []).join(', ') || 'chưa gán'}; nguồn ${(c.nguon || []).join(', ')}) — đăng nhập: ${c.username} / mật khẩu: ${c.password}`).join('\n')}</pre>
    ${data.skipped.length ? `<p class="err">Bỏ qua ${data.skipped.length} dòng không hợp lệ: ${esc(data.skipped.join('; '))}</p>` : ''}`;
  $('bulkText').value = '';
  loadUsers();
}

// ---------- Danh sách lớp (admin) ----------
function buildClassesTab() {
  const years = [...new Set(state.allClasses.map((c) => c.namHoc))];
  if (!years.includes(state.currentNamHoc)) years.push(state.currentNamHoc);
  state.classYearFilter = state.classYearFilter || state.currentNamHoc;
  $('classYearFilter').innerHTML = years.map((y) => `<option ${y === state.classYearFilter ? 'selected' : ''}>${esc(y)}</option>`).join('');
  $('currentYearLabel').textContent = state.currentNamHoc;
  $('cNamHoc').value = state.classYearFilter;
  $('copyFrom').value = state.currentNamHoc;
  renderClassAdmin();
}
function renderClassAdmin() {
  const list = state.allClasses.filter((c) => c.namHoc === state.classYearFilter);
  $('classAdmin').innerHTML = list.length ? list.map((c) => `<div class="viol-item">
      <div class="viol-head"><strong style="font-size:1.05rem">${esc(c.lop)}</strong>
        ${c.active ? '<span class="badge">Đang dùng</span>' : '<span class="badge" style="background:#fee2e2;color:#b91c1c">Ngừng dùng</span>'}</div>
      <label>GVCN <input type="text" data-gvcn="${esc(c.lop)}" value="${esc(c.gvcn || '')}"></label>
      <label>Sĩ số <input type="number" data-siso="${esc(c.lop)}" value="${c.siSo ?? ''}"></label>
      <div class="flex" style="margin-top:10px">
        <button class="btn small" data-saveclass="${esc(c.lop)}">Lưu</button>
        <button class="btn small" data-renameclass="${esc(c.lop)}">Đổi tên</button>
        <button class="btn small ${c.active ? 'danger' : ''}" data-activeclass="${esc(c.lop)}" data-active="${c.active ? '0' : '1'}">${c.active ? 'Ngừng dùng' : 'Dùng lại'}</button>
      </div>
    </div>`).join('') : '<p class="muted">Năm học này chưa có lớp nào.</p>';
  document.querySelectorAll('[data-saveclass]').forEach((b) => b.addEventListener('click', async () => {
    const lop = b.dataset.saveclass;
    await api(`/api/admin/classes/${encodeURIComponent(lop)}?namHoc=${encodeURIComponent(state.classYearFilter)}`, {
      method: 'PATCH',
      body: { gvcn: document.querySelector(`[data-gvcn="${lop}"]`).value, siSo: document.querySelector(`[data-siso="${lop}"]`).value },
    });
    await refreshClasses();
  }));
  document.querySelectorAll('[data-renameclass]').forEach((b) => b.addEventListener('click', async () => {
    const lop = b.dataset.renameclass;
    const newLop = prompt(`Tên mới cho lớp ${lop} (chỉ đổi ở danh sách gốc, snapshot tuần cũ giữ nguyên):`);
    if (!newLop) return;
    await api(`/api/admin/classes/${encodeURIComponent(lop)}?namHoc=${encodeURIComponent(state.classYearFilter)}`, { method: 'PATCH', body: { newLop } });
    await refreshClasses();
  }));
  document.querySelectorAll('[data-activeclass]').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/admin/classes/${encodeURIComponent(b.dataset.activeclass)}?namHoc=${encodeURIComponent(state.classYearFilter)}`, {
      method: 'PATCH', body: { active: b.dataset.active === '1' },
    });
    await refreshClasses();
  }));
}
async function refreshClasses() {
  const b = await api('/api/bootstrap');
  state.allClasses = b.allClasses || []; state.classes = b.classes; state.currentNamHoc = b.currentNamHoc;
  buildClassGrid(); buildClassesTab();
}
async function addClass() {
  $('classErr').textContent = '';
  try {
    await api('/api/admin/classes', {
      method: 'POST',
      body: { lop: $('cLop').value, gvcn: $('cGvcn').value, siSo: $('cSiSo').value, namHoc: $('cNamHoc').value },
    });
    await refreshClasses();
  } catch (e) { $('classErr').textContent = e.message; }
}

// ---------- Bảng điểm trừ (admin) ----------
function buildViolationsTab() {
  const srcLabel = { BOTH: 'TNXK + SĐB', TNXK: 'TNXK', SDB: 'SĐB' };
  const perLabel = { student: 'theo học sinh', lan: 'theo lần/lớp', tiet: 'theo tiết', gio: 'theo giờ', count: 'theo số đếm' };
  // Hiển thị Mục tăng dần + bảng chữ cái trong Mục (lỗi khác cuối Mục);
  // data-vi giữ chỉ số gốc để saveViolations() đọc đúng ô.
  $('violAdminList').innerHTML = sortViolByMuc(state.violations.map((v, i) => ({ ...v, _i: i })))
    .map((v) => { const i = v._i; return `
    <div class="viol-item">
      <div class="viol-head">
        <span class="badge">Mục ${v.muc}</span>
        <span class="muted">${srcLabel[v.source] || v.source} · ${perLabel[v.per] || v.per}</span>
        <span class="viol-points"><label>Điểm</label>
          <input type="number" data-vi="${i}" data-f="points" value="${v.points ?? ''}" ${v.points == null ? 'disabled' : ''}>
        </span>
      </div>
      <label>Tên lỗi</label>
      <input type="text" data-vi="${i}" data-f="name" value="${esc(v.name)}">
      <label>Tên ngắn (xuất Excel)</label>
      <input type="text" data-vi="${i}" data-f="short" value="${esc(v.short || '')}">
    </div>`; }).join('');
}
async function saveViolations() {
  $('violErr').textContent = '';
  const list = state.violations.map((v, i) => {
    const get = (f) => document.querySelector(`[data-vi="${i}"][data-f="${f}"]`);
    return { ...v, name: get('name').value, short: get('short').value, points: v.points == null ? null : Number(get('points').value) };
  });
  try {
    await api('/api/admin/violations', { method: 'PUT', body: { violations: list } });
    state.violations = list;
    buildViolations(); refreshDetailForm();
    alert('Đã lưu bảng điểm trừ');
  } catch (e) { $('violErr').textContent = e.message; }
}

// ---------- Gắn sự kiện ----------
document.addEventListener('DOMContentLoaded', async () => {
  $('btnLogin').addEventListener('click', doLogin);
  $('loginPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
  $('btnLogout').addEventListener('click', async () => { await api('/api/logout', { method: 'POST' }); location.reload(); });
  $('btnReviewClass').addEventListener('click', () => {
    state.reviewMode = !state.reviewMode;
    if (!state.reviewMode) closeReview();
    syncReviewBtn();
    applyReviewLock();
  });
  // Vuốt QUA PHẢI trên danh sách lỗi -> danh sách trượt ra và ẩn hẳn,
  // mục 3 dồn lên (bạn chốt 04/12/2026).
  let violSwipeX = null, violSwipeY = null;
  const vgSwipe = $('violationGroups');
  vgSwipe.addEventListener('touchstart', (e) => {
    const t = e.changedTouches[0]; violSwipeX = t.clientX; violSwipeY = t.clientY;
  }, { passive: true });
  vgSwipe.addEventListener('touchend', (e) => {
    if (violSwipeX == null) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - violSwipeX, dy = t.clientY - violSwipeY;
    violSwipeX = null;
    if (dx > 60 && Math.abs(dy) < 50) hideViolList();
  }, { passive: true });
  // Chạm vào vùng trống 1/3 bên trái (lớp phủ trong suốt) -> đóng bảng lỗi
  $('violScrim').addEventListener('click', hideViolList);
  $('btnCloseReview').addEventListener('click', closeReview);
  $('weekInput').addEventListener('change', () => {
    state.week = Number($('weekInput').value) || state.week;
    localStorage.setItem('neNepWeek', state.week);
    loadMyEntries(); loadAttendanceForClass(); loadDrafts(); refreshReviewOverlay();
    if (state.me && state.me.role === 'admin') loadSummary();
  });
  $('studentNamesText').addEventListener('input', syncQtyFromNames);
  $('qtyMinus').addEventListener('click', () => { $('qtyInput').value = Math.max(1, (Number($('qtyInput').value) || 1) - 1); syncStudentInputs(); updatePointsPreview(); });
  $('qtyPlus').addEventListener('click', () => { $('qtyInput').value = (Number($('qtyInput').value) || 1) + 1; syncStudentInputs(); updatePointsPreview(); });
  $('qtyInput').addEventListener('input', () => { syncStudentInputs(); updatePointsPreview(); });
  $('manualPoints').addEventListener('input', updatePointsPreview);
  $('btnSaveEntry').addEventListener('click', saveEntry);
  $('btnCancelEdit').addEventListener('click', () => { state.editingId = null; $('btnCancelEdit').hidden = true; });
  $('attP').addEventListener('input', queueAutoSaveAttendance);
  $('attKp').addEventListener('input', queueAutoSaveAttendance);
  $('btnReloadCum').addEventListener('click', loadCumulative);
  $('btnExportCum').addEventListener('click', () => {
    const upto = $('cumWeekSelect').value || '';
    window.location.href = `/api/export-cumulative?week=${encodeURIComponent(upto)}`;
  });
  $('cumWeekSelect').addEventListener('change', loadCumulative);
  $('btnViolators').addEventListener('click', loadViolators);
  $('btnExportViolators').addEventListener('click', () => {
    const upto = $('cumWeekSelect').value || '';
    const min = Math.max(1, Number($('violMin').value) || 3);
    window.location.href = `/api/export-violators?week=${encodeURIComponent(upto)}&min=${min}`;
  });
  // Nút nổi ⬆: hiện khi lướt sâu quá 400px, bấm là trượt mượt về đầu trang
  window.addEventListener('scroll', () => { $('btnTop').hidden = window.scrollY < 400; }, { passive: true });
  $('btnTop').addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
  $('btnSnapshotNow').addEventListener('click', async () => {
    $('backupErr').textContent = '';
    try { await api('/api/admin/snapshots', { method: 'POST', body: {} }); loadSnapshots(); }
    catch (e) { $('backupErr').textContent = e.message; }
  });
  $('btnDownloadBackup').addEventListener('click', () => { window.location.href = '/api/admin/backup'; });
  $('restoreFile').addEventListener('change', async (ev) => {
    const file = ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    if (!confirm(`Khôi phục TOÀN BỘ dữ liệu từ file "${file.name}"? Dữ liệu hiện tại sẽ được tự chụp lại một bản trước khi khôi phục.`)) return;
    $('backupErr').textContent = '';
    try {
      const buf = await file.arrayBuffer();
      let bin = '';
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
      const r = await api('/api/admin/restore', { method: 'POST', body: { fileBase64: btoa(bin) } });
      alert(`Đã khôi phục xong (${r.entries} phiếu). Trang sẽ tải lại.`);
      location.reload();
    } catch (e) { $('backupErr').textContent = e.message; }
  });
  $('bonusPoints').addEventListener('input', updatePointsPreview);
  $('btnImport').addEventListener('click', importExcel);
  $('btnClassDetail').addEventListener('click', loadClassDetail);
  if ($('btnActCreate')) $('btnActCreate').addEventListener('click', createActivity);
  $('btnExport').addEventListener('click', () => { location.href = `/api/export?week=${week()}`; });
  $('btnLockWeek').addEventListener('click', async () => {
    try {
      const d = await api(`/api/drafts?week=${week()}`);
      if (d.drafts.length && !confirm(`Tuần ${week()} còn ${d.drafts.length} dòng trong hàng chờ Zalo CHƯA DUYỆT. Khoá tuần xong, TNXK sẽ không duyệt thêm được vào tuần này nữa. Vẫn khoá?`)) return;
    } catch { /* không kiểm tra được hàng chờ thì vẫn cho khoá như cũ */ }
    await api(`/api/admin/weeks/${week()}/lock`, { method: 'POST' });
    loadSummary();
  });
  $('btnZaloParse').addEventListener('click', parseZalo);
  $('btnZaloClear').addEventListener('click', clearZaloInput);
  $('btnApproveSure').addEventListener('click', approveSure);
  $('zaloImages').addEventListener('change', async (ev) => {
    const files = [...ev.target.files].slice(0, 6);
    state.zaloImages = [];
    for (const f of files) { try { state.zaloImages.push(await downscaleImage(f)); } catch { /* bỏ qua ảnh không đọc được */ } }
    $('zaloImgInfo').textContent = state.zaloImages.length ? `Đã chọn ${state.zaloImages.length} ảnh` : '';
  });
  $('draftList').addEventListener('click', (e) => {
    const ap = e.target.closest('[data-approve]'); if (ap) return approveDraft(ap.dataset.approve);
    const sv = e.target.closest('[data-save-draft]'); if (sv) return saveDraft(sv.dataset.saveDraft);
    const del = e.target.closest('[data-del-draft]'); if (del) return deleteDraft(del.dataset.delDraft);
  });
  $('btnUnlockWeek').addEventListener('click', async () => { await api(`/api/admin/weeks/${week()}/unlock`, { method: 'POST' }); loadSummary(); });
  $('btnCreateUser').addEventListener('click', createUser);
  $('btnBulk').addEventListener('click', bulkUsers);
  $('btnSaveViol').addEventListener('click', saveViolations);
  $('btnAddClass').addEventListener('click', addClass);
  $('classYearFilter').addEventListener('change', () => { state.classYearFilter = $('classYearFilter').value; $('cNamHoc').value = state.classYearFilter; renderClassAdmin(); });
  $('btnCopyYear').addEventListener('click', async () => {
    await api('/api/admin/nam-hoc/copy', { method: 'POST', body: { from: $('copyFrom').value, to: $('copyTo').value } });
    state.classYearFilter = $('copyTo').value;
    await refreshClasses();
  });
  $('btnSetCurrentYear').addEventListener('click', async () => {
    await api('/api/admin/nam-hoc/current', { method: 'POST', body: { namHoc: state.classYearFilter } });
    await refreshClasses();
  });
  // Đã có phiên đăng nhập còn hạn thì vào thẳng
  try {
    const me = await api('/api/me');
    state.me = me.user;
    await boot();
  } catch { $('loginView').hidden = false; }
});

async function loadActivities() {
  if (!$('actList')) return;
  try {
    const r = await api('/api/public/activities');
    $('actList').innerHTML = (r.activities || []).length ? r.activities.map((a) => {
      const recs = Object.entries(a.records || {}).sort((x, y) => x[0].localeCompare(y[0])).map(([lop, rec]) => {
        const ss = (r.siSo || {})[lop];
        const present = ss ? `${ss - rec.p - rec.kp}/${ss}` : '';
        const parts = [rec.p ? `${rec.p}p` : '', rec.kp ? `${rec.kp}kp` : ''].filter(Boolean).join('; ');
        const at = rec.at ? new Date(rec.at).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '';
        return `<div class="flex" style="justify-content:space-between;margin:2px 0 2px 12px"><span>${lop}: ${present}${present && parts ? ': ' : ''}${parts}${at ? ` <span class="muted">(${at})</span>` : ''}</span><button class="btn danger" data-act-rec-del="${a.id}|${lop}" style="padding:2px 10px;display:none">Xoá vắng</button></div>`;
      }).join('');
      return `<div style="margin:8px 0"><div class="flex" style="justify-content:space-between"><span><strong>${esc(a.name)}</strong> — lưu lỗi tuần ${a.week} · đã điểm danh ${(a.doneClasses || []).length}/42 lớp</span><span><button class="btn" data-act-lock="${a.id}" data-closed="${a.closed ? 1 : 0}" style="padding:2px 10px">${a.closed ? 'Đã khoá — ấn mở' : 'Khoá điểm danh'}</button> <button class="btn" data-act-toggle-del="${a.id}" style="padding:2px 10px">Hiện Xoá vắng</button> <button class="btn danger" data-act-del="${a.id}">Xoá</button></span></div>${recs}</div>`;
    }).join('')
      : '<p class="muted">Chưa có hoạt động nào.</p>';
    document.querySelectorAll('[data-act-lock]').forEach((b) => b.addEventListener('click', async () => {
      const closed = b.dataset.closed !== '1';
      if (!confirm(closed ? 'Khoá điểm danh hoạt động này? Giáo viên sẽ không lưu/sửa được nữa.' : 'Mở khoá điểm danh hoạt động này?')) return;
      await api(`/api/admin/activities/${b.dataset.actLock}/lock`, { method: 'POST', body: { closed } });
      loadActivities();
    }));
    document.querySelectorAll('[data-act-toggle-del]').forEach((b) => b.addEventListener('click', () => {
      const show = b.textContent.startsWith('Hiện');
      document.querySelectorAll(`[data-act-rec-del^="${b.dataset.actToggleDel}|"]`).forEach((x) => { x.style.display = show ? '' : 'none'; });
      b.textContent = show ? 'Ẩn Xoá vắng' : 'Hiện Xoá vắng';
    }));
    document.querySelectorAll('[data-act-rec-del]').forEach((b) => b.addEventListener('click', async () => {
      const [aid, lop] = b.dataset.actRecDel.split('|');
      if (!confirm(`Xoá điểm danh vắng của lớp ${lop}? Lỗi vắng tuần này của lớp sẽ mất theo.`)) return;
      await api(`/api/admin/activities/${aid}/records/${lop}`, { method: 'DELETE' });
      loadActivities();
    }));
    document.querySelectorAll('[data-act-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Xoá hoạt động này? Lỗi vắng đã lưu vẫn giữ nguyên.')) return;
      await api(`/api/admin/activities/${b.dataset.actDel}`, { method: 'DELETE' });
      loadActivities();
    }));
  } catch {}
}
async function createActivity() {
  $('actErr').textContent = '';
  try {
    await api('/api/admin/activities', { method: 'POST', body: { name: $('actName').value, week: $('actWeek').value } });
    $('actName').value = ''; $('actWeek').value = '';
    loadActivities();
  } catch (e) { $('actErr').textContent = e.message; }
}
