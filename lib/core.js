'use strict';
/*
 * Logic thuần của web tổng kết nề nếp (không phụ thuộc server/lưu trữ) để
 * kiểm thử tự động được: bảng lỗi mặc định, kiểm tra phiếu nhập, tính điểm
 * phiếu, sinh chuỗi mô tả xuất Excel, tính tổng hợp tuần + vị thứ + cảnh báo.
 *
 * Quy ước một "lỗi" (violation):
 *   { id, muc, name, short, source: 'TNXK'|'SDB'|'BOTH', points, per }
 *   - points: điểm trừ cho MỘT đơn vị (số âm). Riêng 'loi-khac' points = 0 và
 *     điểm lấy từ entry.manualPoints; 'khong-nop-sdb' points = null (đặc biệt).
 *   - per: 'student' = tính theo học sinh (BẮT BUỘC nhập đủ tên, số tên = số
 *     lượng), 'lan' = theo lần/lớp (không nhập tên), 'tiet' = theo tiết,
 *     'gio' = theo giờ SĐB, 'count' = theo số đếm nhanh (p/kp của SĐB).
 *     Mọi per khác 'student' đều KHÔNG có ô tên học sinh.
 */

// ---------- Bảng lỗi mặc định: Bảng trừ điểm thi đua 2026–2027 ----------
// QUY TẮC (anh Sinh chốt 30/11/2026): KHÔNG gộp lỗi — mỗi lỗi cụ thể là một
// mục riêng để tích đúng lỗi và nhìn là biết cụ thể lỗi nào. Khi tách một
// lỗi gộp, GIỮ NGUYÊN id của lỗi đầu tiên (phiếu cũ vẫn tính đúng điểm),
// các lỗi còn lại mang id mới.
const DEFAULT_VIOLATIONS = [
  // Mục 1 — SĐB, −1 điểm/lần/1 tiết (3 lỗi riêng)
  { id: 'sdb-thieu-ky-ghi', muc: 1, name: 'SĐB không ký đủ tiết', short: 'SĐB không ký đủ tiết', source: 'SDB', points: -1, per: 'tiet' },
  { id: 'sdb-khong-ghi-ppct', muc: 1, name: 'SĐB không ghi PPCT', short: 'SĐB không ghi PPCT', source: 'SDB', points: -1, per: 'tiet' },
  { id: 'sdb-khong-ghi-ten-bai-day', muc: 1, name: 'SĐB không ghi tên bài dạy', short: 'SĐB không ghi tên bài dạy', source: 'SDB', points: -1, per: 'tiet' },
  // Mục 2 — −2 điểm/lần/HS
  { id: 'vang-co-phep', muc: 2, name: 'Vắng học có phép', short: 'vắng có phép', source: 'BOTH', points: -2, per: 'student', noName: true, prefix: 'p' },
  { id: 'di-tre', muc: 2, name: 'Đi trễ (sinh hoạt 15p / tiết 1)', short: 'đi trễ', source: 'BOTH', points: -2, per: 'student' },
  { id: 'gvcn-khong-tong-ket', muc: 2, name: 'GVCN không tổng kết cuối tuần', short: 'GVCN không tổng kết', source: 'SDB', points: -2, per: 'lan' },
  { id: 'gvcn-khong-ky-tong-ket', muc: 2, name: 'GVCN không ký tổng kết', short: 'GVCN không ký tổng kết', source: 'SDB', points: -2, per: 'lan' },
  // Mục 3 — −5 điểm/lần/HS
  { id: 'vang-khong-phep', muc: 3, name: 'Vắng học không phép', short: 'vắng không phép', source: 'BOTH', points: -5, per: 'student', noName: true, prefix: 'kp' },
  { id: 'vang-le-khong-phep', muc: 3, name: 'Vắng lễ / ngoại khóa không phép', short: 'vắng lễ không phép', source: 'BOTH', points: -5, per: 'student', noName: true, prefix: 'kp' },
  { id: 'dep-le', muc: 3, name: 'Đi dép lê', short: 'dép lê', source: 'BOTH', points: -5, per: 'student' },
  { id: 'di-crocs', muc: 3, name: 'Đi dép crocs', short: 'crocs', source: 'BOTH', points: -5, per: 'student' },
  { id: 'dep-got-cao', muc: 3, name: 'Đi dép gót quá cao', short: 'dép gót cao', source: 'BOTH', points: -5, per: 'student' },
  { id: 'son-mong-moi', muc: 3, name: 'Sơn móng tay / móng chân', short: 'sơn móng', source: 'BOTH', points: -5, per: 'student' },
  { id: 'son-moi', muc: 3, name: 'Son môi', short: 'son môi', source: 'BOTH', points: -5, per: 'student' },
  { id: 'sai-dong-phuc', muc: 3, name: 'Không mang / sai đồng phục', short: 'sai đồng phục', source: 'BOTH', points: -5, per: 'student' },
  { id: 'khong-dong-thung', muc: 3, name: 'Không đóng thùng', short: 'k đóng thùng', source: 'BOTH', points: -5, per: 'student' },
  { id: 'ra-ngoai-khong-li-do', muc: 3, name: 'Ra ngoài trong giờ học không có lí do', short: 'ra ngoài trong giờ không lí do', source: 'BOTH', points: -5, per: 'student' },
  { id: 'khong-bang-ten', muc: 3, name: 'Không có bảng tên', short: 'k bten', source: 'BOTH', points: -5, per: 'student' },
  { id: 'khong-logo', muc: 3, name: 'Không có logo', short: 'k logo', source: 'BOTH', points: -5, per: 'student' },
  { id: 'bang-ten-logo-dan', muc: 3, name: 'Bảng tên DÁN (dễ rớt)', short: 'bảng tên dán', source: 'BOTH', points: -5, per: 'student' },
  { id: 'logo-dan', muc: 3, name: 'Logo DÁN (dễ rớt)', short: 'logo dán', source: 'BOTH', points: -5, per: 'student' },
  { id: 'khong-ghe-chao-co', muc: 3, name: 'Không có ghế ngồi tiết chào cờ', short: 'không ghế chào cờ', source: 'TNXK', points: -5, per: 'student' },
  { id: 'om-nhau-chao-co', muc: 3, name: 'Ôm nhau khi ngồi chào cờ', short: 'ôm nhau khi chào cờ', source: 'TNXK', points: -5, per: 'student' },
  { id: 'ngoi-sang-hang-lop-khac', muc: 3, name: 'Ngồi sang hàng lớp khác', short: 'ngồi sang hàng lớp khác', source: 'TNXK', points: -5, per: 'student' },
  { id: 'noi-chuyen-trong-gio', muc: 3, name: 'Nói chuyện trong giờ học', short: 'nói chuyện', source: 'BOTH', points: -5, per: 'student' },
  { id: 'khong-chu-y', muc: 3, name: 'Không chú ý nghe giảng', short: 'không chú ý nghe giảng', source: 'SDB', points: -5, per: 'student' },
  { id: 'nam-guc-tren-ban', muc: 3, name: 'Nằm gục trên bàn trong giờ học', short: 'nằm gục trên bàn', source: 'SDB', points: -5, per: 'student' },
  { id: 'dung-hanh-lang', muc: 3, name: 'Đứng ở hành lang khi trống đánh vào lớp', short: 'đứng ở hành lang khi trống vào lớp', source: 'BOTH', points: -5, per: 'student' },
  // Mục 4 — SĐB theo giờ
  { id: 'gio-b', muc: 4, name: 'SĐB có giờ B', short: 'giờ B', source: 'SDB', points: -10, per: 'gio' },
  { id: 'gio-c', muc: 4, name: 'SĐB có giờ C', short: 'giờ C', source: 'SDB', points: -20, per: 'gio' },
  { id: 'gio-d', muc: 4, name: 'SĐB có giờ D', short: 'giờ D', source: 'SDB', points: -30, per: 'gio' },
  // Mục 5 — −10 điểm/lần/HS
  { id: 'cup-tiet', muc: 5, name: 'Cúp tiết', short: 'cúp tiết', source: 'BOTH', points: -10, per: 'student' },
  { id: 'xa-rac-an-trong-gio', muc: 5, name: 'Xả rác trên lớp sau khi ăn', short: 'xả rác sau khi ăn', source: 'BOTH', points: -10, per: 'student' },
  { id: 'an-trong-gio', muc: 5, name: 'Ăn trong giờ học', short: 'ăn trong giờ', source: 'BOTH', points: -10, per: 'student' },
  { id: 'khong-ghi-vang', muc: 5, name: 'Không ghi vắng vào SĐB (không vắng cũng ghi V0)', short: 'không ghi vắng', source: 'SDB', points: -10, per: 'lan' },
  { id: 'nhan-do-an-cong', muc: 5, name: 'Nhận đồ ăn ở cổng trường', short: 'nhận đồ ăn ở cổng', source: 'BOTH', points: -10, per: 'student' },
  { id: 'xuong-canteen-trong-gio', muc: 5, name: 'Xuống canteen mua đồ ăn trong giờ', short: 'xuống canteen trong giờ', source: 'BOTH', points: -10, per: 'student' },
  { id: 'di-cong-giao-vien', muc: 5, name: 'Đi cổng dành cho cán bộ giáo viên, nhân viên', short: 'đi cổng giáo viên', source: 'BOTH', points: -10, per: 'student' },
  { id: 'dung-dien-thoai', muc: 5, name: 'Sử dụng điện thoại không có sự cho phép của GV', short: 'sử dụng điện thoại', source: 'BOTH', points: -10, per: 'student' },
  { id: 'dung-bang-ten-khac', muc: 5, name: 'Dùng bảng tên lớp cũ', short: 'dùng bten lớp cũ', source: 'BOTH', points: -10, per: 'student' },
  { id: 'dung-bang-ten-cua-hs-khac', muc: 5, name: 'Dùng bảng tên của HS khác', short: 'dùng bten của HS khác', source: 'BOTH', points: -10, per: 'student' },
  // Mục 6 — −20 điểm/lần/HS hoặc /lần lớp
  { id: 'khong-mu-bao-hiem', muc: 6, name: 'Không đội mũ bảo hiểm', short: 'k đội mũ bảo hiểm', source: 'TNXK', points: -20, per: 'student' },
  { id: 'vi-pham-giao-thong', muc: 6, name: 'Vi phạm luật giao thông', short: 'vi phạm giao thông', source: 'TNXK', points: -20, per: 'student' },
  { id: 'atgt-bien-ban-cong-an', muc: 6, name: 'Vi phạm ATGT có biên bản công an', short: 'ATGT biên bản công an', source: 'BOTH', points: -20, per: 'student' },
  { id: 'bao-sai-ten-lop', muc: 6, name: 'Báo sai tên / lớp', short: 'báo sai tên/lớp', source: 'BOTH', points: -20, per: 'student' },
  { id: 'khai-bao-gian-doi', muc: 6, name: 'Khai báo gian dối', short: 'khai báo gian dối', source: 'BOTH', points: -20, per: 'student' },
  { id: 'hut-thuoc', muc: 6, name: 'Hút thuốc lá', short: 'hút thuốc', source: 'BOTH', points: -20, per: 'student' },
  { id: 'hut-thuoc-la-dien-tu', muc: 6, name: 'Hút thuốc lá điện tử', short: 'thuốc lá điện tử', source: 'BOTH', points: -20, per: 'student' },
  { id: 'uong-ruou-danh-bai', muc: 6, name: 'Uống rượu', short: 'uống rượu', source: 'BOTH', points: -20, per: 'student' },
  { id: 'danh-bai', muc: 6, name: 'Đánh bài', short: 'đánh bài', source: 'BOTH', points: -20, per: 'student' },
  { id: 'gay-go-danh-nhau', muc: 6, name: 'Đánh nhau', short: 'đánh nhau', source: 'BOTH', points: -20, per: 'student' },
  { id: 'gay-roi-gay-go', muc: 6, name: 'Gây rối / tụ tập gây gổ', short: 'gây gổ', source: 'BOTH', points: -20, per: 'student' },
  { id: 'khuyen-tai-toc', muc: 6, name: 'Đeo khuyên tai / khuyên mũi', short: 'khuyên tai/mũi', source: 'BOTH', points: -20, per: 'student' },
  { id: 'cao-troc-dau', muc: 6, name: 'Cạo trọc đầu', short: 'cạo trọc', source: 'BOTH', points: -20, per: 'student' },
  { id: 'toc-xe-duong', muc: 6, name: 'Tóc xẻ đường', short: 'tóc xẻ đường', source: 'BOTH', points: -20, per: 'student' },
  { id: 'uon-toc', muc: 6, name: 'Uốn tóc', short: 'uốn tóc', source: 'BOTH', points: -20, per: 'student' },
  { id: 'nhuom-toc', muc: 6, name: 'Nhuộm tóc', short: 'nhuộm tóc', source: 'BOTH', points: -20, per: 'student' },
  { id: 'tap-trung-muon', muc: 6, name: 'Lớp tập trung muộn (chào cờ, meeting…)', short: 'Tập trung muộn', source: 'TNXK', points: -20, per: 'lan' },
  { id: 'khong-hoan-thanh-nhiem-vu', muc: 6, name: 'Lớp không hoàn thành nhiệm vụ được giao (trực tuần, lao động…)', short: 'không hoàn thành nhiệm vụ', source: 'BOTH', points: -20, per: 'lan' },
  { id: 've-sinh-khong-dat', muc: 6, name: 'Vệ sinh không đạt', short: 'vệ sinh không đạt', source: 'BOTH', points: -20, per: 'lan' },
  { id: 'phong-hoc-ban', muc: 6, name: 'Phòng học bẩn', short: 'phòng học bẩn', source: 'BOTH', points: -20, per: 'lan' },
  // Mục 7 — −30 điểm/lần/HS
  { id: 'de-doa-tnxk', muc: 7, name: 'Đe dọa TNXK', short: 'đe dọa TNXK', source: 'BOTH', points: -30, per: 'student' },
  { id: 'bo-tron-tnxk', muc: 7, name: 'Cố tình bỏ trốn tổ nề nếp / TNXK', short: 'bỏ trốn TNXK', source: 'BOTH', points: -30, per: 'student' },
  { id: 'mang-hung-khi', muc: 7, name: 'Mang hung khí đến trường', short: 'mang hung khí', source: 'BOTH', points: -30, per: 'student' },
  { id: 'vo-le-gv', muc: 7, name: 'Vô lễ với giáo viên', short: 'vô lễ với GV', source: 'BOTH', points: -30, per: 'student' },
  { id: 'treo-rao', muc: 7, name: 'Trèo rào', short: 'trèo rào', source: 'BOTH', points: -30, per: 'student' },
  { id: 'vi-pham-quy-che-thi', muc: 7, name: 'Vi phạm quy chế thi', short: 'vi phạm quy chế thi', source: 'BOTH', points: -30, per: 'student' },
  { id: 'phao-no', muc: 7, name: 'Sử dụng, tàng trữ, mua bán pháo nổ', short: 'pháo nổ', source: 'BOTH', points: -30, per: 'student' },
  // Mục 8 — đặc biệt: không nộp SĐB
  { id: 'khong-nop-sdb', muc: 8, name: 'Không nộp sổ đầu bài', short: 'Không nộp SĐB', source: 'SDB', points: null, per: 'lan', special: 'muc8' },

  // Ô số nhanh riêng của SĐB: p / kp
  { id: 'sdb-p', muc: 2, name: 'SĐB: số vắng có phép “p”', short: 'p', source: 'SDB', points: -2, per: 'count', prefix: 'p' },
  { id: 'sdb-kp', muc: 3, name: 'SĐB: số vắng không phép “kp”', short: 'kp', source: 'SDB', points: -5, per: 'count', prefix: 'kp' },
  // Lỗi khác — TNXK tự nhập lỗi + điểm trừ; LUÔN để cuối cùng (anh Sinh chốt)
  { id: 'loi-khac', muc: 3, name: 'Lỗi phát sinh khác (tự nhập điểm + mô tả)', short: '', source: 'BOTH', points: 0, per: 'lan', manual: true },
];

const violationsMap = (violations) => new Map((violations || DEFAULT_VIOLATIONS).map((v) => [v.id, v]));

// ---------- Kiểm tra + chuẩn hoá phiếu nhập ----------
// input: { week, source, lop, violationId, qty, students[], note, manualPoints }
// Trả { ok, errors[], entry } — entry đã chuẩn hoá (qty/students nhất quán).
function validateEntryInput(input, violations) {
  const errors = [];
  const map = violationsMap(violations);
  const v = map.get(input && input.violationId);
  if (!v) errors.push('Chưa chọn lỗi vi phạm hợp lệ');
  const week = Number(input && input.week);
  if (!Number.isInteger(week) || week < 1 || week > 60) errors.push('Số tuần không hợp lệ');
  const source = String((input && input.source) || '');
  if (!['TNXK', 'SDB'].includes(source)) errors.push('Nguồn phiếu phải là TNXK hoặc SĐB');
  if (v && v.source !== 'BOTH' && v.source !== source) errors.push(`Lỗi “${v.name}” không áp dụng cho nguồn ${source}`);
  const lop = String((input && input.lop) || '').trim();
  if (!lop) errors.push('Chưa chọn lớp');
  let qty = Number(input && input.qty);
  if (!Number.isInteger(qty) || qty < 1) { errors.push('Số lượng phải là số nguyên ≥ 1'); qty = 0; }
  // Tên học sinh: danh sách riêng từng em, bỏ ô trống ở cuối, giữ thứ tự nhập
  let students = Array.isArray(input && input.students)
    ? input.students.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  let manualPoints = null;
  if (v) {
    if (v.per === 'student' && v.noName) {
      // Lỗi vắng học (bạn chốt gấp 04/12/2026): chỉ cần SỐ LƯỢNG HS vắng,
      // KHÔNG cần tên — tên đã có trong sổ đầu bài. Tên gửi kèm (nếu có)
      // cũng bỏ, chỉ giữ số lượng + ghi chú.
      students = [];
    } else if (v.per === 'student') {
      // Lỗi theo HS: số lượng TỰ BẰNG số tên đã nhập; lệch là chặn lưu.
      if (students.length === 0) errors.push(`Lỗi “${v.name}” tính theo học sinh: phải nhập tên học sinh`);
      else if (students.length !== qty) errors.push(`Số lượng đã chọn là ${qty} nhưng mới nhập ${students.length} tên học sinh — số ô tên phải bằng số lượng`);
    } else {
      // Lỗi theo lớp/lần/tiết/giờ/số đếm: không có tên học sinh.
      if (students.length) errors.push(`Lỗi “${v.name}” tính theo lớp/lần nên không nhập tên học sinh`);
      students = [];
    }
    if (v.manual) {
      manualPoints = Number(input && input.manualPoints);
      if (!Number.isFinite(manualPoints) || manualPoints >= 0) errors.push('Lỗi phát sinh khác: phải nhập điểm trừ (số âm) bằng tay');
      if (!String((input && input.note) || '').trim()) errors.push('Lỗi phát sinh khác: phải ghi mô tả lỗi ở phần ghi chú');
    }
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    entry: {
      week, source, lop, violationId: v.id,
      qty, students,
      note: String((input && input.note) || '').trim(),
      manualPoints: v.manual ? manualPoints : null,
    },
  };
}

// Điểm của 1 phiếu. Mục 8 trả null (chưa tính được cho tới khi có tổng tuần).
function entryPoints(entry, violations) {
  const v = violationsMap(violations).get(entry.violationId);
  if (!v) return null;
  if (v.special === 'muc8') return null;
  if (v.manual) return Number(entry.manualPoints) * (Number(entry.qty) || 1);
  return v.points * (Number(entry.qty) || 0);
}

// ---------- Sinh chuỗi mô tả (cột VI PHẠM khi xuất Excel) ----------
// Mỗi phiếu 1 đoạn; riêng phiếu SĐB dạng tiền tố (p, kp, giờ B/C/D) được đưa
// lên đầu và rút gọn thành "5p;", "2kp;", "2 giờ B;".
function segmentFor(entry, v) {
  if (!v) return entry.note || '';
  if (v.prefix) return `${entry.qty}${v.prefix}`;
  if (v.per === 'gio') return `${entry.qty} ${v.short}`;
  if (v.manual) return entry.note || v.name;
  const names = (entry.students || []).filter(Boolean);
  if (names.length) return `${names.join(', ')} ${v.short}`;
  return v.short;
}

function describeSource(entries, violations) {
  const map = violationsMap(violations);
  const items = (entries || []).map((e) => ({ e, v: map.get(e.violationId) }));
  const head = items.filter(({ v }) => v && (v.prefix || v.per === 'gio'));
  const tail = items.filter(({ v }) => !(v && (v.prefix || v.per === 'gio')));
  const order = { p: 0, kp: 1 };
  head.sort((a, b) => ((order[a.v.prefix] ?? 2) - (order[b.v.prefix] ?? 2)));
  // Các lỗi vắng có ký hiệu p/kp (sdb-p, sdb-kp và cả vang-co-phep,
  // vang-khong-phep, vang-le-khong-phep) phải GỘP số lượng thành một
  // đoạn duy nhất dạng "5p", "2kp" ở đầu mô tả — đúng định dạng file
  // tổng hợp của bạn (bạn báo 06/12/2026: xuất file mà ghi chữ "vắng
  // có phép;" là sai, phải là 2p, 4p... 2kp).
  const byPrefix = new Map();
  const rest = [];
  for (const { e, v } of head) {
    if (v.prefix) byPrefix.set(v.prefix, (byPrefix.get(v.prefix) || 0) + (Number(e.qty) || 0));
    else rest.push({ e, v });
  }
  const headSegs = [...byPrefix.entries()]
    .sort((a, b) => ((order[a[0]] ?? 2) - (order[b[0]] ?? 2)))
    .map(([prefix, qty]) => `${qty}${prefix}`);
  const segs = [...headSegs, ...rest.map(({ e, v }) => segmentFor(e, v)), ...tail.map(({ e, v }) => segmentFor(e, v))].filter(Boolean);
  return segs.length ? segs.join('; ') + ';' : '';
}

// ---------- Cột D "Vắng chào cờ" ----------
function vangChaoCoText(cls, att) {
  // Lớp CHƯA nhập vắng chào cờ hiện "0" để phân biệt với lớp đã nhập
  // (đã nhập thì hiện dạng 45/45, 44/45 (1kp)...) — bạn chốt 04/12/2026.
  if (!att) return '0';
  const p = Number(att.p) || 0;
  const kp = Number(att.kp) || 0;
  const parts = [];
  if (p) parts.push(`${p}p`);
  if (kp) parts.push(`${kp}kp`);
  const suffix = parts.length ? ` (${parts.join(', ')})` : '';
  if (cls && Number.isFinite(cls.siSo) && cls.siSo != null) {
    return `${cls.siSo - p - kp}/${cls.siSo}${suffix}`;
  }
  return suffix.trim();
}

// ---------- Tổng hợp tuần ----------
// classes: [{lop, gvcn, siSo}], entries: phiếu của tuần, attendance: {lop:{p,kp}}
// bonus: [{lop, points}] — điểm cộng phong trào của tuần, cộng vào tổng điểm.
function computeSummary({ classes, entries, violations, attendance = {}, locked = false, bonus = [] }) {
  const map = violationsMap(violations);
  const byClass = new Map(classes.map((c) => [c.lop, { cls: c, TNXK: [], SDB: [] }]));
  for (const e of entries || []) {
    const slot = byClass.get(e.lop);
    if (slot && slot[e.source]) slot[e.source].push(e);
  }
  const rows = [];
  for (const c of classes) {
    const slot = byClass.get(c.lop);
    const sumSrc = (list) => list.reduce((s, e) => s + (entryPoints(e, violations) ?? 0), 0);
    rows.push({
      lop: c.lop, gvcn: c.gvcn, siSo: c.siSo ?? null,
      vangChaoCo: vangChaoCoText(c, attendance[c.lop]),
      tnxkText: describeSource(slot.TNXK, violations),
      tnxkPoints: sumSrc(slot.TNXK),
      sdbText: describeSource(slot.SDB, violations),
      sdbPoints: sumSrc(slot.SDB),
      bonusPoints: (bonus || []).filter((b) => b.lop === c.lop).reduce((s, b) => s + (Number(b.points) || 0), 0),
      hasMuc8: slot.SDB.some((e) => (map.get(e.violationId) || {}).special === 'muc8'),
      entries: [...slot.TNXK, ...slot.SDB],
      warnings: [],
    });
  }
  // Mục 8: trừ bằng điểm trừ lớn nhất của MỘT lớp trong tuần (tổng âm nhất,
  // chưa tính điểm Mục 8). Chưa có lớp nào bị trừ -> "chờ chốt".
  const totalsNo8 = rows.map((r) => r.tnxkPoints + r.sdbPoints);
  const worst = Math.min(0, ...totalsNo8);
  const muc8Points = worst < 0 ? worst : null; // vd lớp tệ nhất −89 thì lớp không nộp SĐB cũng −89
  for (const r of rows) {
    r.muc8Points = r.hasMuc8 ? muc8Points : null;
    r.total = r.tnxkPoints + r.sdbPoints + (r.hasMuc8 ? (muc8Points ?? 0) : 0) + (r.bonusPoints || 0);
  }
  // Vị thứ kiểu RANK của Excel: điểm cao hơn (ít âm hơn) xếp trên, đồng điểm
  // đồng hạng và hạng kế tiếp bị nhảy (1,1,3...).
  for (const r of rows) r.rank = 1 + rows.filter((o) => o.total > r.total).length;
  for (const r of rows) {
    r.danhGia = r.rank <= 3 ? 'Tuyên dương' : '';
    if ((r.tnxkText && r.tnxkPoints === 0) || (r.sdbText && r.sdbPoints === 0 && !r.hasMuc8)) {
      r.warnings.push('Có mô tả vi phạm nhưng điểm nguồn đó đang là 0 — kiểm tra lại phiếu');
    }
    if (r.hasMuc8 && muc8Points == null) r.warnings.push('Lớp bị đánh dấu không nộp SĐB nhưng chưa tính được điểm Mục 8 (chưa có lớp nào bị trừ điểm) — chờ chốt');
    if (r.hasMuc8 && !locked) r.warnings.push('Lớp không nộp SĐB: điểm Mục 8 mới là tạm tính, chỉ chốt khi khóa tuần');
    for (const e of r.entries) {
      if (!map.has(e.violationId)) r.warnings.push(`Phiếu ${e.id || ''} dùng lỗi không còn trong bảng điểm trừ`);
      const v = map.get(e.violationId);
      if (v && v.per === 'student' && !v.noName && (e.students || []).length !== e.qty) {
        r.warnings.push(`Phiếu lỗi “${v.name}” có ${e.qty} lượng nhưng ${(e.students || []).length} tên — điểm có thể không khớp`);
      }
    }
    delete r.entries;
  }
  rows.sort((a, b) => a.rank - b.rank || a.lop.localeCompare(b.lop));
  return { rows, muc8Points };
}

// Gỡ dấu tiếng Việt + tạo tên đăng nhập từ họ tên: "Nguyễn Văn An" -> "nguyen.van.an"
function slugifyName(name) {
  const s = String(name || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');
  return s || 'user';
}

module.exports = {
  DEFAULT_VIOLATIONS, violationsMap, validateEntryInput, entryPoints,
  segmentFor, describeSource, vangChaoCoText, computeSummary, slugifyName,
};
