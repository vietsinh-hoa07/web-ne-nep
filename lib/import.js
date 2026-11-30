'use strict';
/*
 * Tách dữ liệu từ file Excel "TỔNG HỢP THI ĐUA TUẦN" (định dạng cũ của Ban
 * nề nếp: mỗi lớp 1 dòng, cột E/G là mô tả vi phạm dạng chữ tự do, F/H là
 * điểm trừ) thành các phiếu nhập của web.
 *
 * Nguyên tắc: TỔNG ĐIỂM LẤY TỪ FILE LÀ CHUẨN. Bộ tách nhận diện được phần
 * nào thì tạo phiếu đúng lỗi đó (p/kp, giờ B/C/D, các lỗi có tên HS rõ
 * ràng...); phần còn lại dồn vào MỘT phiếu "Lỗi phát sinh khác" với điểm =
 * phần chênh lệch và ghi chú = nguyên văn đoạn chưa tách được, để tổng
 * điểm từng nguồn của từng lớp luôn khớp file tuyệt đối.
 */
const core = require('./core');

// Từ khóa -> mã lỗi. Xếp theo độ ưu tiên khớp dài/cụ thể trước.
const KEYWORDS = [
  [/vi phạm quy chế thi/i, 'vi-pham-quy-che-thi'],
  [/không chú ý|không nghiêm túc/i, 'khong-chu-y'],
  [/sử dụng điện thoại|dùng điện thoại|\bsddt\b/i, 'dung-dien-thoai'],
  [/dùng bten|bten trường khác|bảng tên trường khác/i, 'dung-bang-ten-khac'],
  [/không bảng tên|không có bảng tên|k bten|kbten|\bbten\b/i, 'khong-bang-ten'],
  [/không logo|ko logo|k logo/i, 'khong-logo'],
  [/đội mũ|mũ bảo hiểm/i, 'khong-mu-bao-hiem'],
  [/đi học muộn|đi học trễ|đi trễ|đi muộn/i, 'di-tre'],
  [/nói chuyện/i, 'noi-chuyen-trong-gio'],
  [/bỏ tiết|cúp tiết/i, 'cup-tiet'],
  [/ăn trong (lớp|giờ)/i, 'xa-rac-an-trong-gio'],
  [/đồng phục|cavat|ca vat|không mang giày|cài quai dép/i, 'sai-dong-phuc'],
  [/dép lê/i, 'dep-le'],
];
const CLASS_LEVEL = [
  [/tập trung muộn/i, 'tap-trung-muon'],
  [/phòng học bẩn/i, 'phong-hoc-ban'],
  [/vệ sinh|rác|vỏ chai|hộc bàn/i, 've-sinh-khong-dat'],
  [/không tổng kết/i, 'gvcn-khong-tong-ket'],
];

const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// Tách tên HS ở đầu đoạn: "Văn,Tú,Trúc,Bảo Anh,Đạt ..." -> mảng tên
function splitNames(text) {
  return text
    .split(',')
    .flatMap((part) => part.split(/\s+và\s+|\s*&\s*/i))
    .map((s) => s.trim())
    .filter(Boolean);
}

// Bóc các đếm p/kp ở đầu đoạn SĐB: "5(p), ...", "3p, 2kp , ...", "13(p), ..."
// Trả { counts: [{violationId, qty}], rest }
function stripCounts(segment) {
  const counts = [];
  let rest = segment;
  const re = /^\s*(\d+)\s*\(\s*(kp|p)\s*\)\s*,?\s*|^\s*(\d+)\s*(kp|p)\b\s*,?\s*/i;
  let m;
  while ((m = rest.match(re))) {
    const qty = Number(m[1] || m[3]);
    const kind = (m[2] || m[4]).toLowerCase();
    if (qty > 0) counts.push({ violationId: kind === 'kp' ? 'sdb-kp' : 'sdb-p', qty });
    rest = rest.slice(m[0].length);
    if (!rest) break;
  }
  return { counts, rest: rest.trim() };
}

// Tách 1 ô mô tả (1 nguồn của 1 lớp) thành các phiếu.
// targetPoints: điểm của ô trong file (số âm hoặc 0). Trả { entries, warnings }
function parseSourceCell({ week, source, lop, text, targetPoints, violations }) {
  const warnings = [];
  const entries = [];
  const push = (violationId, qty, students = [], note = '', manualPoints = undefined) => {
    entries.push({ week, source, lop, violationId, qty, students, note, manualPoints });
  };
  const raw = norm(text);
  if (!raw && !targetPoints) return { entries, warnings };
  const segments = raw.split(';').map((s) => s.trim()).filter(Boolean);
  const unparsed = [];

  for (let seg of segments) {
    // 1) Đếm p/kp (chỉ SĐB mới có)
    if (source === 'SDB') {
      const { counts, rest } = stripCounts(seg);
      for (const c of counts) push(c.violationId, c.qty);
      seg = rest;
      if (!seg) continue;
    }
    // 2) Giờ B/C/D của SĐB
    const gio = seg.match(/^(\d+)\s*giờ\s*([BCD])\b\.?$/i);
    if (gio) {
      push(`gio-${gio[2].toLowerCase()}`, Number(gio[1]));
      continue;
    }
    // 3) "không ghi tiết chương trình:18" -> 18 tiết Mục 1
    const prog = seg.match(/không ghi tiết chương trình[:\s]*(\d+)/i);
    if (prog) { push('sdb-thieu-ky-ghi', Number(prog[1])); continue; }
    // 4) Lỗi theo lớp (không tên HS)
    const clsKw = CLASS_LEVEL.find(([re]) => re.test(seg));
    if (clsKw && !KEYWORDS.some(([re]) => re.test(seg))) {
      push(clsKw[1], 1);
      continue;
    }
    // 5) Lỗi có tên HS: tìm mọi từ khóa trong đoạn, tên = phần trước từ khóa đầu.
    // Từ khóa xếp theo độ ưu tiên: khớp nào đã nhận thì bỏ khớp khác chồng lấn
    // lên nó (vd "dùng bten trường khác" không tách thêm thành "k bten").
    const hits = [];
    for (const [re, id] of KEYWORDS) {
      const m = seg.match(re);
      if (!m) continue;
      const from = m.index; const to = m.index + m[0].length;
      if (hits.some((h) => from < h.to && to > h.from)) continue;
      hits.push({ id, index: from, from, to });
    }
    if (hits.length) {
      hits.sort((a, b) => a.index - b.index);
      const names = splitNames(seg.slice(0, hits[0].index).replace(/[:.,\s]+$/, ''));
      const uniqIds = [...new Set(hits.map((h) => h.id))];
      if (names.length && uniqIds.every((id) => {
        const v = (violations || core.DEFAULT_VIOLATIONS).find((x) => x.id === id);
        return v && v.per === 'student';
      })) {
        for (const id of uniqIds) push(id, names.length, names);
        continue;
      }
    }
    unparsed.push(seg);
  }

  // Đối soát tổng: phần chưa khớp dồn vào phiếu "Lỗi phát sinh khác"
  const parsedPoints = entries.reduce((s, e) => s + (core.entryPoints(e, violations) ?? 0), 0);
  let remainder = targetPoints - parsedPoints;
  if (remainder > 0) {
    // Tách quá tay (khớp nhầm): bỏ hết phiếu đoán theo tên, chỉ giữ p/kp/giờ
    const keep = entries.filter((e) => ['sdb-p', 'sdb-kp', 'gio-b', 'gio-c', 'gio-d'].includes(e.violationId));
    const keepPoints = keep.reduce((s, e) => s + (core.entryPoints(e, violations) ?? 0), 0);
    remainder = targetPoints - keepPoints;
    if (remainder <= 0) {
      entries.length = 0;
      entries.push(...keep);
      warnings.push(`${lop} (${source}): phần mô tả chữ chưa tách tự động được, đã gộp vào 1 phiếu kèm nguyên văn`);
    } else {
      warnings.push(`${lop} (${source}): điểm tách được lệch so với file, cần kiểm tra tay`);
    }
  }
  if (remainder < 0) {
    push('loi-khac', 1, [], unparsed.length ? unparsed.join('; ') : `Phần còn lại nhập từ file tổng hợp tuần ${week}`, remainder);
  } else if (unparsed.length && remainder === 0) {
    warnings.push(`${lop} (${source}): còn đoạn chưa tách được nhưng tổng điểm đã khớp: "${unparsed.join('; ')}"`);
  }
  return { entries, warnings };
}

// Cột D "Vắng chào cờ": "38/39 (1kp)", "41/44(3p); ", "(2p)", "43/46"...
// Trả { p, kp } hoặc null nếu không xác định được (vd "43/46" thiếu ghi chú).
function parseAttendance(text, siSo) {
  const raw = norm(text);
  if (!raw) return null;
  let kp = 0; let p = 0;
  const mKp = raw.match(/(\d+)\s*kp/i);
  if (mKp) kp = Number(mKp[1]);
  const withoutKp = raw.replace(/(\d+)\s*kp/i, '');
  const mP = withoutKp.match(/(\d+)\s*p(?![a-zà-ỹ])/i);
  if (mP) p = Number(mP[1]);
  if (mKp || mP) return { p, kp };
  const mFrac = raw.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (mFrac) {
    const present = Number(mFrac[1]); const total = Number(mFrac[2]);
    if (present === total) return { p: 0, kp: 0 };
    return null; // có vắng nhưng không rõ p/kp
  }
  // "38/39 có tang": số vắng = mẫu số - tử số, mặc định tính là có phép
  const mFrac2 = raw.match(/^(\d+)\s*\/\s*(\d+)/);
  if (mFrac2) {
    const absent = Number(mFrac2[2]) - Number(mFrac2[1]);
    if (absent > 0) return { p: absent, kp: 0, guessed: true };
    if (absent === 0) return { p: 0, kp: 0 };
  }
  return null;
}

// Đọc workbook (ExcelJS) -> { rows, warnings }
// rows: [{ lop, attendance|null, sources: { TNXK: {entries,target}, SDB: {...} } }]
async function parseWeekWorkbook(wb, { week, violations }) {
  const ws = wb.getWorksheet('ĐIỂM THI ĐUA TUẦN') || wb.worksheets[0];
  if (!ws) throw new Error('File không có sheet nào');
  const rows = [];
  const warnings = [];
  for (let r = 6; r <= 200; r++) {
    const lop = norm(ws.getCell(`B${r}`).value);
    if (!lop) {
      if (r > 47) break;
      continue;
    }
    const attText = ws.getCell(`D${r}`).value;
    // Ô mô tả để trống trong file thường chứa số 0 — coi như không có mô tả
    const cellText = (v) => (v == null || v === 0 || norm(v) === '0' ? '' : v);
    const tnxkText = cellText(ws.getCell(`E${r}`).value);
    const tnxkPts = Number(ws.getCell(`F${r}`).value) || 0;
    const sdbText = cellText(ws.getCell(`G${r}`).value);
    const sdbPtsRaw = ws.getCell(`H${r}`).value;
    const sdbPts = sdbPtsRaw == null || sdbPtsRaw === '' ? null : Number(sdbPtsRaw);
    const row = { lop, attendance: parseAttendance(attText, null), sources: {} };
    if (row.attendance && row.attendance.guessed) warnings.push(`${lop}: vắng chào cờ "${norm(attText)}" — tạm tính là vắng có phép`);
    if (attText && row.attendance == null) warnings.push(`${lop}: vắng chào cờ "${norm(attText)}" chưa rõ p/kp nên chưa nhập phần chào cờ`);
    for (const [source, text, pts] of [['TNXK', tnxkText, tnxkPts], ['SDB', sdbText, sdbPts]]) {
      if (pts == null) {
        warnings.push(`${lop} (${source}): ô điểm trống trong file — bỏ qua nguồn này`);
        row.sources[source] = { entries: [], target: null };
        continue;
      }
      const parsed = parseSourceCell({ week, source, lop, text, targetPoints: pts, violations });
      row.sources[source] = { entries: parsed.entries, target: pts };
      warnings.push(...parsed.warnings);
    }
    rows.push(row);
  }
  return { rows, warnings };
}

module.exports = { parseWeekWorkbook, parseSourceCell, parseAttendance };
