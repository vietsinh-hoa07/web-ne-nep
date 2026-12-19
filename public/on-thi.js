'use strict';
/* Trang điểm danh ôn thi TN — CÔNG KHAI cho GV dạy (không mật khẩu, bạn
   chốt 10/12/2026): chọn môn + ngày + buổi, tích HS VẮNG rồi Lưu.
   GV chỉ GẮN CỜ "đã nghỉ học" lên HS; quản trị mới xoá khỏi danh sách. */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const state = { subject: '', group: '', buoi: 'Sáng', roster: [], absent: new Map(), subjectsData: [] };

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
    $('subjectSelect').hidden = true;
    $('subjectEmpty').hidden = false;
    return;
  }
  state.subjectsData = data.subjects;
  // Bạn chốt 10/12/2026: ấn vào ô mới mở danh sách môn, không trải nút ra.
  const sel = $('subjectSelect');
  sel.innerHTML = data.subjects.map((s) =>
    `<option value="${esc(s.subject)}">${esc(s.subject)}</option>`).join('');
  sel.addEventListener('change', () => {
    state.subject = sel.value;
    renderGroupChips();
  });
  state.subject = sel.value;
  renderGroupChips();
}
function renderGroupChips() {
  const s = state.subjectsData.find((x) => x.subject === state.subject);
  const groups = s ? s.groups : [];
  $('groupRow').hidden = groups.length <= 1;
  // Bạn chốt 10/12/2026: nhóm ôn cũng ấn vào mới mở danh sách, cho gọn.
  const sel = $('groupSelect');
  sel.innerHTML = groups.map((g) =>
    `<option value="${esc(g.group)}">${esc(g.group)}</option>`).join('');
  sel.onchange = () => { state.group = sel.value; loadSession(); };
  state.group = groups.length ? sel.value : state.subject;
  loadSession();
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
    state.absent = new Map((att.absent || []).map((a) => [a.id, { loai: a.loai === 'P' ? 'P' : 'KP', lyDo: a.lyDo || '' }]));
    $('savedNote').textContent = att.savedAt
      ? `Buổi này đã điểm danh lúc ${new Date(att.savedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} — tích sửa là tự cập nhật.`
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
  // Số thứ tự chạy liên tục trong cả nhóm ôn (bạn yêu cầu 10/12/2026).
  // Vắng ghi P (có phép) / KP (không phép) + lý do bên cạnh (bạn chốt
  // 10/12/2026). Nút "Báo nghỉ học" KHÔNG để ở từng dòng nữa (dễ ấn nhầm)
  // mà gom xuống cuối danh sách, chọn HS rồi mới bấm.
  let stt = 0;
  $('listBody').innerHTML = [...groups.entries()].map(([lop, list]) =>
    `<div class="lophead">Lớp ${esc(lop)} — ${list.length} HS</div>` + list.map((s) => {
      const a = state.absent.get(s.id);
      return `
    <div class="srow ${a ? 'absent' : ''}" data-row="${s.id}">
      <span style="flex:none;width:2em;text-align:right;color:#0369a1;font-weight:700">${++stt}.</span>
      <span class="nm">${esc(s.name)}${s.flagged ? ' <span class="flagtag">Đã báo nghỉ học</span>' : ''}</span>
      <button type="button" class="btnpk ${a && a.loai === 'P' ? 'selP' : ''}" data-pk="P" data-id="${s.id}">P</button>
      <button type="button" class="btnpk ${a && a.loai === 'KP' ? 'selKP' : ''}" data-pk="KP" data-id="${s.id}">KP</button>
    </div>
    <div class="lydorow" data-lydo-row="${s.id}" ${a ? '' : 'hidden'}>
      <input type="text" data-lydo="${s.id}" placeholder="Lý do vắng (nếu có)" value="${esc(a ? a.lyDo : '')}">
    </div>`;
    }).join('')).join('');
  $('listCard').hidden = false;
  // Ô chọn HS để báo nghỉ học hẳn (cuối danh sách)
  $('flagSelect').innerHTML = '<option value="">— Chọn học sinh đã nghỉ học hẳn —</option>' +
    state.roster.filter((s) => !s.flagged).map((s) =>
      `<option value="${s.id}">${esc(s.name)} — ${esc(s.lop)}</option>`).join('');
  document.querySelectorAll('[data-pk]').forEach((btn) => btn.addEventListener('click', () => {
    const id = btn.dataset.id;
    const cur = state.absent.get(id);
    if (cur && cur.loai === btn.dataset.pk) state.absent.delete(id); // ấn lại = bỏ vắng
    else state.absent.set(id, { loai: btn.dataset.pk, lyDo: cur ? cur.lyDo : '' });
    renderList();
    autoSave();
  }));
  document.querySelectorAll('[data-lydo]').forEach((inp) => inp.addEventListener('input', () => {
    const a = state.absent.get(inp.dataset.lydo);
    if (a) { a.lyDo = inp.value; autoSave(); } // ghi lý do là tự lưu, không ghi cũng được
  }));
  updateCount();
}
function updateCount() {
  let p = 0, kp = 0;
  for (const a of state.absent.values()) { if (a.loai === 'P') p++; else kp++; }
  $('absentCount').textContent = `Vắng: ${state.absent.size} (P: ${p} · KP: ${kp}) / ${state.roster.length}`;
}

// Tích P/KP hay ghi lý do là TỰ LƯU (bạn chốt 10/12/2026 — tránh GV không
// lướt xuống bấm nút lưu). Gom các lần tích nhanh thành một lần gửi.
let saveTimer = null;
function autoSave() {
  $('saveStatus').textContent = 'Đang lưu…';
  $('saveStatus').style.color = '#0369a1';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const r = await postJSON('/api/public/onthi/attendance', {
        date: $('fDate').value, subject: state.subject, group: state.group, buoi: state.buoi,
        absent: [...state.absent.entries()].map(([id, a]) => ({ id, loai: a.loai, lyDo: a.lyDo })),
      });
      $('saveStatus').textContent = 'Đã lưu ✓';
      $('saveStatus').style.color = '#16a34a';
      $('savedNote').textContent = `Đã lưu điểm danh: vắng ${r.count} học sinh.`;
      $('formErr').textContent = '';
    } catch (e) {
      $('saveStatus').textContent = 'Chưa lưu được!';
      $('saveStatus').style.color = '#dc2626';
      $('formErr').textContent = e.message + ' — thầy/cô tích lại để lưu.';
    }
  }, 600);
}

document.addEventListener('DOMContentLoaded', () => {
  $('fDate').value = todayLocal();
  $('fDate').addEventListener('change', loadSession);
  document.querySelectorAll('#buoiChips .catchip').forEach((chip) => chip.addEventListener('click', () => {
    state.buoi = chip.dataset.buoi;
    document.querySelectorAll('#buoiChips .catchip').forEach((c) => c.classList.toggle('sel', c === chip));
    loadSession();
  }));
  $('btnFlag').addEventListener('click', async () => {
    const id = $('flagSelect').value;
    const s = state.roster.find((x) => x.id === id);
    if (!s) { $('formErr').textContent = 'Thầy/cô chọn học sinh cần báo nghỉ học trước.'; return; }
    if (!confirm(`Báo học sinh ${s.name} (${s.lop}) ĐÃ NGHỈ MÔN ${state.subject}?\nQuản trị sẽ xoá em này khỏi môn ${state.subject}, các môn khác vẫn giữ.`)) return;
    const btn = $('btnFlag');
    btn.disabled = true;
    try {
      await postJSON('/api/public/onthi/flag-quit', { studentId: s.id, subject: state.subject });
      s.flagged = true;
      $('formErr').textContent = '';
      renderList();
    } catch (e) { $('formErr').textContent = e.message; }
    btn.disabled = false;
  });
  loadSubjects().catch((e) => { $('formErr').textContent = e.message; });
});
