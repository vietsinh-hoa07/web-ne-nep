'use strict';
/* Trang điểm danh ôn thi TN — CÔNG KHAI cho GV dạy (không mật khẩu, bạn
   chốt 10/12/2026): chọn môn + ngày + buổi, tích HS VẮNG rồi Lưu.
   GV chỉ GẮN CỜ "đã nghỉ học" lên HS; quản trị mới xoá khỏi danh sách. */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const state = { subject: '', group: '', buoi: 'Sáng', roster: [], absent: new Set(), subjectsData: [] };

function todayLocal() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
async function getJSON(url) {
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Không tải được dữ liệu');
  return data;
}
async function postJSON(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Không thực hiện được');
  return data;
}

async function loadSubjects() {
  const data = await getJSON('/api/public/onthi/subjects');
  if (!data.subjects.length) {
    $('subjectChips').innerHTML = '<span class="muted">Chưa có danh sách học sinh ôn thi. Thầy/cô báo quản trị nạp danh sách giúp.</span>';
    return;
  }
  state.subjectsData = data.subjects;
  $('subjectChips').innerHTML = data.subjects.map((s) =>
    `<button type="button" class="catchip" data-subject="${esc(s.subject)}">${esc(s.subject)} (${s.count})</button>`).join('');
  document.querySelectorAll('#subjectChips .catchip').forEach((chip) => chip.addEventListener('click', () => {
    state.subject = chip.dataset.subject;
    document.querySelectorAll('#subjectChips .catchip').forEach((c) => c.classList.toggle('sel', c === chip));
    renderGroupChips();
  }));
  document.querySelector('#subjectChips .catchip').click();
}
function renderGroupChips() {
  const s = state.subjectsData.find((x) => x.subject === state.subject);
  const groups = s ? s.groups : [];
  $('groupRow').hidden = groups.length <= 1;
  $('groupChips').innerHTML = groups.map((g) =>
    `<button type="button" class="catchip" data-group="${esc(g.group)}">${esc(g.group)} (${g.count})</button>`).join('');
  document.querySelectorAll('#groupChips .catchip').forEach((chip) => chip.addEventListener('click', () => {
    state.group = chip.dataset.group;
    document.querySelectorAll('#groupChips .catchip').forEach((c) => c.classList.toggle('sel', c === chip));
    loadSession();
  }));
  const first = document.querySelector('#groupChips .catchip');
  if (first) first.click();
  else { state.group = state.subject; loadSession(); }
}

async function loadSession() {
  if (!state.subject) return;
  $('formErr').textContent = '';
  const date = $('fDate').value;
  const q = `subject=${encodeURIComponent(state.subject)}&group=${encodeURIComponent(state.group)}&date=${encodeURIComponent(date)}&buoi=${encodeURIComponent(state.buoi)}`;
  try {
    const [roster, att] = await Promise.all([
      getJSON(`/api/public/onthi/roster?subject=${encodeURIComponent(state.subject)}&group=${encodeURIComponent(state.group)}`),
      getJSON(`/api/public/onthi/attendance?${q}`),
    ]);
    state.roster = roster.students;
    state.absent = new Set(att.absent || []);
    $('savedNote').textContent = att.savedAt
      ? `Buổi này đã điểm danh lúc ${new Date(att.savedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} — tích sửa rồi bấm Lưu để cập nhật.`
      : 'Buổi này chưa điểm danh.';
    renderList();
  } catch (e) { $('formErr').textContent = e.message; }
}

function renderList() {
  const date = $('fDate').value;
  const dstr = date ? date.split('-').reverse().join('/') : '';
  $('listTitle').textContent = `${state.group || state.subject} — ${state.buoi} ngày ${dstr} (${state.roster.length} học sinh)`;
  const groups = new Map();
  for (const s of state.roster) {
    if (!groups.has(s.lop)) groups.set(s.lop, []);
    groups.get(s.lop).push(s);
  }
  $('listBody').innerHTML = [...groups.entries()].map(([lop, list]) =>
    `<div class="lophead">Lớp ${esc(lop)} — ${list.length} HS</div>` + list.map((s) => `
    <div class="srow ${state.absent.has(s.id) ? 'absent' : ''}" data-row="${s.id}">
      <span class="nm">${esc(s.name)}</span>
      ${s.flagged ? '<span class="flagtag">Đã báo nghỉ học</span>' : `<button type="button" class="btnflag" data-flag="${s.id}">Báo nghỉ học</button>`}
      <input type="checkbox" data-abs="${s.id}" ${state.absent.has(s.id) ? 'checked' : ''} aria-label="Vắng">
    </div>`).join('')).join('');
  $('listCard').hidden = false;
  document.querySelectorAll('[data-abs]').forEach((cb) => cb.addEventListener('change', () => {
    if (cb.checked) state.absent.add(cb.dataset.abs); else state.absent.delete(cb.dataset.abs);
    cb.closest('.srow').classList.toggle('absent', cb.checked);
    updateCount();
  }));
  document.querySelectorAll('[data-row]').forEach((row) => row.addEventListener('click', (e) => {
    if (e.target.matches('input,button')) return;
    const cb = row.querySelector('[data-abs]');
    cb.checked = !cb.checked;
    cb.dispatchEvent(new Event('change'));
  }));
  document.querySelectorAll('[data-flag]').forEach((btn) => btn.addEventListener('click', async () => {
    const s = state.roster.find((x) => x.id === btn.dataset.flag);
    if (!s || !confirm(`Báo học sinh ${s.name} (${s.lop}) ĐÃ NGHỈ HỌC?\nQuản trị sẽ xoá em này khỏi danh sách ôn thi.`)) return;
    btn.disabled = true;
    try {
      await postJSON('/api/public/onthi/flag-quit', { studentId: s.id });
      s.flagged = true;
      renderList();
    } catch (e) { $('formErr').textContent = e.message; btn.disabled = false; }
  }));
  updateCount();
}
function updateCount() { $('absentCount').textContent = `Vắng: ${state.absent.size} / ${state.roster.length}`; }

async function saveAttendance() {
  const btn = $('btnSave');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = 'Đang lưu…';
  try {
    const r = await postJSON('/api/public/onthi/attendance', {
      date: $('fDate').value, subject: state.subject, group: state.group, buoi: state.buoi,
      absentIds: [...state.absent],
    });
    btn.textContent = 'Đã lưu ✓';
    $('savedNote').textContent = `Đã lưu điểm danh: vắng ${r.count} học sinh.`;
    setTimeout(() => { btn.textContent = old; btn.disabled = false; }, 1800);
  } catch (e) {
    $('formErr').textContent = e.message;
    btn.textContent = old;
    btn.disabled = false;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  $('fDate').value = todayLocal();
  $('fDate').addEventListener('change', loadSession);
  document.querySelectorAll('#buoiChips .catchip').forEach((chip) => chip.addEventListener('click', () => {
    state.buoi = chip.dataset.buoi;
    document.querySelectorAll('#buoiChips .catchip').forEach((c) => c.classList.toggle('sel', c === chip));
    loadSession();
  }));
  $('btnSave').addEventListener('click', saveAttendance);
  loadSubjects().catch((e) => { $('formErr').textContent = e.message; });
});
