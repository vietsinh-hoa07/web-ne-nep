'use strict';
/*
 * Web tổng kết nề nếp — THPT Cư M'gar (host riêng, cùng phong cách web thi thử).
 * Chỉ dùng module có sẵn của Node.js + exceljs (chỉ để xuất Excel theo mẫu).
 *
 * Vai trò:
 *  - admin (anh Sinh): đăng nhập bằng tên đăng nhập để trống hoặc "admin" +
 *    ADMIN_PASSWORD. Toàn quyền: tài khoản, chốt khóa tuần, bảng điểm trừ,
 *    tổng hợp, xuất Excel.
 *  - tnxk: nhập phiếu CẢ HAI nguồn TNXK và SĐB (không còn vai sdb riêng),
 *    sửa/xóa phiếu của mình khi tuần chưa khóa. Mỗi tài khoản TNXK được
 *    admin gán phụ trách theo KHỐI (10/11/12, có thể nhiều khối): chỉ thấy
 *    và nhập được lớp thuộc khối được gán — server chặn phiếu cho lớp
 *    ngoài khối, không chỉ ẩn giao diện. Admin không bị giới hạn khối.
 * Không còn tài khoản GVCN: GVCN tra cứu CÔNG KHAI ở /tra-cuu (không đăng
 * nhập), chọn tuần + lớp để xem chi tiết đúng lớp đó. Quản lý lớp, bảng
 * điểm trừ, khóa tuần, tài khoản: CHỈ admin, kiểm tra role ở server trong
 * mọi endpoint /api/admin/* (không chỉ ẩn giao diện).
 *
 * Dữ liệu lưu ở Upstash Redis khi có UPSTASH_REDIS_REST_URL +
 * UPSTASH_REDIS_REST_TOKEN (hoặc KV_REST_API_URL/KV_REST_API_TOKEN), ngược
 * lại lưu file JSON trong data/ (chạy local). Phiếu nhập lưu ở kho riêng
 * theo từng phiếu (hash Redis / file entries.json) để nhiều người ghi cùng
 * lúc không đè nhau — xem mục "Lưu trữ" bên dưới. Mật khẩu băm scrypt;
 * phiên đăng nhập là cookie được ký HMAC như web thi thử.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const core = require('./lib/core');
const weekImport = require('./lib/import');
const aiParse = require('./lib/ai');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env['ADMIN_PASSWORD'] || 'admin-ne-nep';
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const TEMPLATE_FILE = path.join(ROOT, 'template', 'tong-hop-tuan-mau.xlsx');
const SEED_CLASSES = JSON.parse(fs.readFileSync(path.join(ROOT, 'seed', 'classes.json'), 'utf8'));

function resolveDataDir() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  if (process.env.VERCEL) return path.join(os.tmpdir(), 'web-ne-nep-data');
  const local = path.join(ROOT, 'data');
  try { fs.mkdirSync(local, { recursive: true }); fs.accessSync(local, fs.constants.W_OK); return local; }
  catch { return path.join(os.tmpdir(), 'web-ne-nep-data'); }
}
const DATA_DIR = resolveDataDir();
const DB_FILE = path.join(DATA_DIR, 'db.json');
// Phiếu nhập (entries) lưu ở kho RIÊNG, tách khỏi db.json — xem mục lưu trữ.
const ENTRIES_FILE = path.join(DATA_DIR, 'entries.json');
const DB_BACKUP_FILE = path.join(DATA_DIR, 'db.json.legacy-backup');

// ---------- Lưu trữ: Upstash Redis (REST) hoặc file JSON ----------
// Hai kho tách biệt (giống cách web thi thử tách bài nộp khỏi đề/tài khoản):
//  - Kho "chính": tài khoản, lớp, tuần/snapshot, bảng lỗi, vắng chào cờ. Ít
//    ghi và hầu như không ghi đồng thời nên vẫn lưu một document JSON:
//    Redis key REDIS_DB_KEY, hoặc file data/db.json. Document này KHÔNG
//    còn chứa phiếu nhập.
//  - Kho PHIẾU: mỗi phiếu là MỘT field trong Redis hash
//    REDIS_ENTRIES_HASH_KEY (field = id phiếu, value = JSON phiếu): thêm
//    phiếu = HSET đúng một field (nguyên tử), sửa = HSET lại field đó,
//    xóa = HDEL đúng field đó, liệt kê = HGETALL. Nhờ vậy nhiều TNXK nộp
//    phiếu cùng một tích tắc không thể ghi đè phiếu của nhau (cách cũ đọc–
//    ghi cả cục JSON chứa mọi phiếu có cửa sổ ghi đè đó). Bản file tương
//    đương là data/entries.json: mỗi lần ghi phiếu đều ĐỌC LẠI file ngay
//    trong cùng một khối đồng bộ rồi ghi nguyên tử (file tạm + đổi tên),
//    nên trong cùng một tiến trình hai lần ghi không xen vào giữa nhau được.
//  Di trú dữ liệu cũ: bản đầu tiên chạy cơ chế mới, nếu kho phiếu đang
//  trống mà document cũ (trong key/file db) còn mảng "entries" thì tự nhập
//  từng phiếu sang kho phiếu, đánh dấu đã di trú để không nhập lại (phiếu
//  đã xóa không bị "hồi sinh"), và GIỮ NGUYÊN bản cũ làm sao lưu (Redis:
//  copy nguyên văn sang key REDIS_DB_BACKUP_KEY trước khi ghi đè; file:
//  copy db.json sang db.json.legacy-backup).
const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').replace(/\/+$/, '');
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const USE_REDIS = Boolean(UPSTASH_URL && UPSTASH_TOKEN);
const REDIS_DB_KEY = 'web-ne-nep:db';
const REDIS_ENTRIES_HASH_KEY = 'web-ne-nep:entries';
const REDIS_ENTRIES_MIGRATED_KEY = 'web-ne-nep:entries-migrated';
const REDIS_DB_BACKUP_KEY = 'web-ne-nep:db-backup-legacy';

// Bộ nhớ đệm đọc 60 giây (21/12/2026): kho miễn phí hết 10GB băng thông
// tháng vì mỗi yêu cầu đều đọc toàn bộ dữ liệu (~1MB), web lại tự kiểm
// tra mỗi phút. Đệm trong tiến trình + xoá đệm khi ghi cắt gần hết lượt đọc.
const redisReadCache = new Map();
async function redisCmd(...args) {
  const cmd = String(args[0] || '').toUpperCase();
  const key = String(args[1] || '');
  if (cmd === 'GET' || cmd === 'HGETALL') {
    const hit = redisReadCache.get(cmd + '|' + key);
    if (hit && Date.now() - hit.at < 60000) return hit.value;
  } else {
    redisReadCache.delete('GET|' + key);
    redisReadCache.delete('HGETALL|' + key);
  }
  const res = await fetch(UPSTASH_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`Upstash Redis trả HTTP ${res.status}`);
  const data = await res.json();
  if (data && data.error) throw new Error(`Upstash Redis: ${data.error}`);
  const result = data ? data.result : null;
  if (cmd === 'GET' || cmd === 'HGETALL') {
    redisReadCache.set(cmd + '|' + key, { at: Date.now(), value: result });
  }
  return result;
}
// --- Lệnh hash cho kho phiếu (cùng phong cách web thi thử): HSET ghi đúng
// một field (nguyên tử ở phía Redis); HGETALL trả mảng phẳng
// [field1, value1, field2, value2, ...]; HDEL xóa đúng các field được nêu.
const redisHSetJSON = (key, field, data) => redisCmd('HSET', key, field, JSON.stringify(data));
const redisHDel = (key, fields) => (fields.length ? redisCmd('HDEL', key, ...fields) : Promise.resolve(0));
async function redisHGetAllJSON(key) {
  const res = await redisCmd('HGETALL', key);
  const out = [];
  if (Array.isArray(res)) {
    for (let i = 0; i + 1 < res.length; i += 2) {
      try {
        const v = JSON.parse(res[i + 1]);
        if (v && typeof v === 'object') out.push(v);
      } catch { /* bỏ qua field hỏng, không để một field lỗi làm sập cả danh sách */ }
    }
  }
  return out;
}

const DEFAULT_NAM_HOC = '2026–2027';
function defaultDB() {
  return {
    users: [], entries: [], attendance: {}, bonus: [], drafts: [], evaluationSupport: {},
    classes: SEED_CLASSES.map((c) => ({ ...c, namHoc: DEFAULT_NAM_HOC, active: true })),
    violations: core.DEFAULT_VIOLATIONS.map((v) => ({ ...v })),
    weeks: {},
    currentNamHoc: DEFAULT_NAM_HOC,
  };
}
function readJSONFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJSONFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
// Phần dữ liệu ghi vào kho chính: mọi thứ TRỪ phiếu nhập (phiếu có kho
// riêng, saveDB không bao giờ đụng vào kho phiếu nên không ghi đè được).
function metaOf(db) {
  const { entries, ...meta } = db;
  return meta;
}
function sortEntries(entries) {
  // Hash Redis không đảm bảo thứ tự field: sắp lại theo thời gian tạo cho
  // khớp thứ tự nhập tăng dần như khi phiếu còn nằm trong mảng JSON cũ.
  return (entries || []).slice().sort((a, b) => {
    const ta = String(a.createdAt || ''); const tb = String(b.createdAt || '');
    return ta < tb ? -1 : ta > tb ? 1 : 0;
  });
}

// ---------- Kho phiếu nhập ----------
// Di trú Redis: chạy tối đa một lần cho mỗi tiến trình (idempotent theo id
// phiếu kể cả khi chạy lại/chạy song song từ hai instance).
let entriesMigrationPromise = null;
function migrateLegacyEntries(legacyEntries, rawBlob) {
  if (!USE_REDIS) return Promise.resolve();
  if (!entriesMigrationPromise) {
    entriesMigrationPromise = (async () => {
      if ((await redisCmd('GET', REDIS_ENTRIES_MIGRATED_KEY)) != null) return;
      // Giữ nguyên bản document cũ làm sao lưu trước khi kho chính bị ghi
      // đè lần đầu theo cơ chế mới (chỉ copy khi chưa có bản sao lưu).
      if (rawBlob != null && (await redisCmd('GET', REDIS_DB_BACKUP_KEY)) == null) {
        await redisCmd('SET', REDIS_DB_BACKUP_KEY, rawBlob);
      }
      for (const e of legacyEntries || []) {
        if (e && e.id) await redisHSetJSON(REDIS_ENTRIES_HASH_KEY, e.id, e);
      }
      // Đánh dấu đã chuyển xong: các lần chạy sau bỏ qua, kể cả khi hash bị
      // xóa bớt phiếu (phiếu đã xóa không bị hồi sinh từ bản sao lưu cũ).
      await redisCmd('SET', REDIS_ENTRIES_MIGRATED_KEY, '1');
    })().catch((err) => { entriesMigrationPromise = null; throw err; });
  }
  return entriesMigrationPromise;
}
// Di trú bản file (đồng bộ): nếu chưa có entries.json mà db.json còn mảng
// entries (định dạng cũ) thì tách mảng đó sang entries.json, copy db.json
// gốc sang file sao lưu, rồi ghi lại db.json không còn mảng entries.
// Kho phiếu là nguồn sự thật duy nhất: loadDB luôn bỏ qua mảng entries nếu
// còn sót trong db.json, nên kể cả khi việc tách bị ngắt giữa chừng thì lần
// chạy sau vẫn nhất quán.
function migrateFileEntries() {
  if (fs.existsSync(ENTRIES_FILE)) return;
  const rawDb = fs.existsSync(DB_FILE) ? readJSONFile(DB_FILE, null) : null;
  const legacy = rawDb && Array.isArray(rawDb.entries) ? rawDb.entries : [];
  writeJSONFile(ENTRIES_FILE, legacy);
  if (rawDb && Array.isArray(rawDb.entries)) {
    if (!fs.existsSync(DB_BACKUP_FILE)) fs.copyFileSync(DB_FILE, DB_BACKUP_FILE);
    writeJSONFile(DB_FILE, metaOf(rawDb));
  }
}
function readEntriesFile() {
  migrateFileEntries();
  const arr = readJSONFile(ENTRIES_FILE, []);
  return Array.isArray(arr) ? arr : [];
}
// Ghi MỘT phiếu vào bản file: đọc lại entries.json ngay trong cùng khối
// đồng bộ (không await ở giữa) rồi ghi nguyên tử — hai phiếu ghi "cùng lúc"
// trong cùng tiến trình không thể xen vào giữa đọc–ghi của nhau.
function upsertEntryFile(entry) {
  const arr = readEntriesFile();
  const idx = arr.findIndex((e) => e.id === entry.id);
  if (idx >= 0) arr[idx] = entry; else arr.push(entry);
  writeJSONFile(ENTRIES_FILE, arr);
}
function removeEntryFile(id) {
  writeJSONFile(ENTRIES_FILE, readEntriesFile().filter((e) => e.id !== id));
}
async function loadEntries(rawBlob, legacyEntries) {
  if (USE_REDIS) {
    await migrateLegacyEntries(legacyEntries, rawBlob);
    return sortEntries(await redisHGetAllJSON(REDIS_ENTRIES_HASH_KEY));
  }
  return readEntriesFile();
}
async function addEntry(entry) {
  if (USE_REDIS) {
    await migrateLegacyEntries([], null);
    await redisHSetJSON(REDIS_ENTRIES_HASH_KEY, entry.id, entry);
    return;
  }
  upsertEntryFile(entry);
}
// Sửa phiếu = ghi lại đúng phiếu đó (HSET cùng field / thay đúng phần tử).
const updateEntry = addEntry;
async function deleteEntryById(id) {
  if (USE_REDIS) {
    await migrateLegacyEntries([], null);
    await redisHDel(REDIS_ENTRIES_HASH_KEY, [id]);
    return;
  }
  removeEntryFile(id);
}

// ---------- Kho phản ánh ẩn danh của học sinh (tab thứ 7: Phản ánh HS) ----------
// Học sinh gửi qua trang công khai /phan-anh (quét mã QR dán khắp trường),
// CHỈ quản trị xem được (bạn chốt 07/12/2026: TNXK cũng là học sinh nên
// không cho xem — tránh đúng nỗi sợ lộ thông tin của người phản ánh).
// Lưu riêng như kho phiếu: Redis hash field = id, hoặc file JSON local.
const REDIS_REPORTS_HASH_KEY = 'web-ne-nep:reports';
const REPORTS_FILE = path.join(DATA_DIR, 'reports.json');
const reportHits = new Map(); // chống gửi rác: đếm lượt gửi theo IP (bộ nhớ)
function readReportsFile() { return readJSONFile(REPORTS_FILE, []); }
function sortReports(list) { return list.sort((a, b) => String(b.at).localeCompare(String(a.at))); }
async function loadReports() {
  const list = USE_REDIS ? await redisHGetAllJSON(REDIS_REPORTS_HASH_KEY) : readReportsFile();
  // Trạng thái "seen" (Đã xem) đã bỏ từ 07/12/2026, thay bằng "processing"
  // (Đang xử lý) — bản ghi cũ tự quy về trạng thái mới khi đọc.
  for (const r of list) if (r && r.status === 'seen') r.status = 'processing';
  return sortReports(list);
}
async function upsertReport(r) {
  if (USE_REDIS) { await redisHSetJSON(REDIS_REPORTS_HASH_KEY, r.id, r); return; }
  const arr = readReportsFile();
  const idx = arr.findIndex((x) => x.id === r.id);
  if (idx >= 0) arr[idx] = r; else arr.push(r);
  writeJSONFile(REPORTS_FILE, arr);
}
async function deleteReportById(id) {
  if (USE_REDIS) { await redisHDel(REDIS_REPORTS_HASH_KEY, [id]); return; }
  writeJSONFile(REPORTS_FILE, readReportsFile().filter((x) => x.id !== id));
}
async function replaceReports(list) {
  if (USE_REDIS) {
    await redisCmd('DEL', REDIS_REPORTS_HASH_KEY);
    for (const r of list) await redisHSetJSON(REDIS_REPORTS_HASH_KEY, r.id, r);
    return;
  }
  writeJSONFile(REPORTS_FILE, list);
}

// ---------- Kho ÔN THI TN (tab thứ 8, bạn yêu cầu 10/12/2026) ----------
// Danh sách học sinh đăng ký ôn thi tốt nghiệp THPT (chỉ trường chính —
// lớp phân hiệu không có trong danh sách lớp của web nên tự bị loại) và
// điểm danh từng buổi ôn theo MÔN. GV dạy vào trang CÔNG KHAI /on-thi
// điểm danh (không mật khẩu, như trang tra cứu GVCN — bạn chốt 10/12/2026):
// chọn môn + ngày + buổi, tích HS VẮNG. Kết quả hiện về theo LỚP cho
// GVCN xem ở /tra-cuu. Môn Sinh và Tiếng Anh ít HS nên KHÔNG tổ chức
// (bạn chốt) — không có trong ONTHI_SUBJECTS. Thêm/bớt HS chỉ QUẢN TRỊ
// làm; GV có nút "Báo HS đã nghỉ học" gắn cờ lên HS, quản trị thấy cờ
// thì xoá khỏi danh sách.
// Học sinh: { id, name, lop, subjects: [{ subject, group }], flagQuit }
//   group = NHÓM ÔN (Toán 1/2/3, Văn 1/2/3, Lịch sử 1/2; môn 1 nhóm thì
//   group = tên môn) — GV điểm danh đúng lớp ôn của mình theo thời khóa
//   biểu (bạn chốt 10/12/2026). Danh sách gồm CẢ học sinh phân hiệu
//   (154/189 HS; lớp ôn học tại phân hiệu) — bạn chốt nạp hết 10/12/2026;
//   chỉ riêng trang tra cứu GVCN là không hiện lớp phân hiệu.
// Buổi điểm danh (hash field = "<date>|<subject>|<group>|<buoi>"):
// { date, subject, group, buoi, absent: [studentId], at }
const ONTHI_SUBJECTS = ['Toán', 'Ngữ văn', 'Vật lí', 'Hóa học', 'Lịch sử', 'Địa lí', 'GD KTPL'];
const ONTHI_BUOI = ['Sáng', 'Chiều'];
const REDIS_ONTHI_STUDENTS_KEY = 'web-ne-nep:onthi-students';
const REDIS_ONTHI_ATT_KEY = 'web-ne-nep:onthi-attendance';
const ONTHI_STUDENTS_FILE = path.join(DATA_DIR, 'onthi-students.json');
const ONTHI_ATT_FILE = path.join(DATA_DIR, 'onthi-attendance.json');
function readOnthiStudentsFile() { const v = readJSONFile(ONTHI_STUDENTS_FILE, []); return Array.isArray(v) ? v : []; }
function readOnthiAttFile() { const v = readJSONFile(ONTHI_ATT_FILE, {}); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
function sortOnthiStudents(list) {
  return list.sort((a, b) => String(a.lop).localeCompare(String(b.lop)) || String(a.name).localeCompare(String(b.name), 'vi'));
}
async function loadOnthiStudents() {
  const list = USE_REDIS ? await redisHGetAllJSON(REDIS_ONTHI_STUDENTS_KEY) : readOnthiStudentsFile();
  const clean = list.filter((s) => s && s.id);
  // Báo nghỉ cũ của Lê Đức Anh (12A04) là GV Vật lí báo, trước khi hệ
  // thống ghi môn báo nghỉ (bạn xác nhận 19/12/2026) — gán đúng môn.
  for (const s of clean) {
    if (s.flagQuit && !s.flagQuit.subject && s.name === 'Lê Đức Anh' && s.lop === '12A04') {
      s.flagQuit.subject = 'Vật lí';
      await upsertOnthiStudent(s);
    }
  }
  return sortOnthiStudents(clean);
}
async function upsertOnthiStudent(s) {
  if (USE_REDIS) { await redisHSetJSON(REDIS_ONTHI_STUDENTS_KEY, s.id, s); return; }
  const arr = readOnthiStudentsFile();
  const idx = arr.findIndex((x) => x.id === s.id);
  if (idx >= 0) arr[idx] = s; else arr.push(s);
  writeJSONFile(ONTHI_STUDENTS_FILE, arr);
}
async function deleteOnthiStudentById(id) {
  if (USE_REDIS) { await redisHDel(REDIS_ONTHI_STUDENTS_KEY, [id]); return; }
  writeJSONFile(ONTHI_STUDENTS_FILE, readOnthiStudentsFile().filter((x) => x.id !== id));
}
async function replaceOnthiStudents(list) {
  if (USE_REDIS) {
    await redisCmd('DEL', REDIS_ONTHI_STUDENTS_KEY);
    for (const s of list) await redisHSetJSON(REDIS_ONTHI_STUDENTS_KEY, s.id, s);
    return;
  }
  writeJSONFile(ONTHI_STUDENTS_FILE, list);
}
async function loadOnthiAttendance() {
  if (USE_REDIS) {
    const out = {};
    for (const rec of await redisHGetAllJSON(REDIS_ONTHI_ATT_KEY)) {
      if (rec && rec.date) out[`${rec.date}|${rec.subject}|${rec.group || rec.subject}|${rec.buoi}`] = rec;
    }
    return out;
  }
  return readOnthiAttFile();
}
async function saveOnthiSession(rec) {
  const key = `${rec.date}|${rec.subject}|${rec.group || rec.subject}|${rec.buoi}`;
  if (USE_REDIS) { await redisHSetJSON(REDIS_ONTHI_ATT_KEY, key, rec); return; }
  const map = readOnthiAttFile();
  map[key] = rec;
  writeJSONFile(ONTHI_ATT_FILE, map);
}
async function replaceOnthiAttendance(map) {
  if (USE_REDIS) {
    await redisCmd('DEL', REDIS_ONTHI_ATT_KEY);
    for (const [key, rec] of Object.entries(map || {})) await redisHSetJSON(REDIS_ONTHI_ATT_KEY, key, rec);
    return;
  }
  writeJSONFile(ONTHI_ATT_FILE, map || {});
}
// Chuẩn hoá 1 dòng HS nạp vào: tên bắt buộc; lớp phải là lớp 12 (chỉ
// lớp 12 mới ôn thi tốt nghiệp — bạn chốt 10/12/2026), gồm cả lớp phân
// hiệu (12A15 trở đi); lớp ghi 12A2 được chuẩn thành 12A02 cho khớp web.
// Môn phải thuộc ONTHI_SUBJECTS, kèm nhóm ôn (thiếu thì nhóm = tên môn).
function sanitizeOnthiStudent(db, input) {
  const name = String((input && input.name) || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const lopRaw = String((input && input.lop) || '').trim().toUpperCase();
  const m = lopRaw.match(/^12A(\d{1,2})$/);
  const lop = m ? `12A${String(Number(m[1])).padStart(2, '0')}` : lopRaw;
  const bySubject = new Map();
  for (const s of Array.isArray(input && input.subjects) ? input.subjects : []) {
    const subject = typeof s === 'string' ? s.trim() : String((s && s.subject) || '').trim();
    if (!ONTHI_SUBJECTS.includes(subject) || bySubject.has(subject)) continue;
    const group = (typeof s === 'object' && s && String(s.group || '').trim()) || subject;
    bySubject.set(subject, { subject, group: group.slice(0, 40) });
  }
  const subjects = [...bySubject.values()];
  if (!name) return { error: 'Thiếu họ tên học sinh' };
  if (!m) return { error: `Chỉ học sinh lớp 12 mới ôn thi tốt nghiệp (lớp ${lopRaw || '(trống)'} không thuộc diện ôn)` };
  if (!subjects.length) return { error: 'Chưa chọn môn ôn nào (Sinh và Tiếng Anh không tổ chức ôn)' };
  return { name, lop, subjects };
}
function onthiHasSubject(s, subject, group) {
  return (s.subjects || []).some((x) => x && x.subject === subject && (!group || x.group === group));
}
// Điểm danh vắng có loại P (có phép) / KP (không phép) + lý do (bạn chốt
// 10/12/2026). Bản ghi cũ chỉ lưu id (chuỗi) thì coi là KP.
function onthiAbsentList(rec) {
  return ((rec && rec.absent) || []).map((a) => (typeof a === 'string'
    ? { id: a, loai: 'KP', lyDo: '' }
    : { id: String(a.id || ''), loai: a.loai === 'P' ? 'P' : 'KP', lyDo: String(a.lyDo || '') }))
    .filter((a) => a.id);
}
// Tuần ôn thi tính theo SỐ TUẦN CỦA BAN NỀ NẾP (bạn chốt 10/12/2026):
// hôm đó là tuần 14, nên thứ Hai của tuần 1 là 07/09/2026. Tuần chạy
// thứ Hai → Chủ nhật. Dữ liệu điểm danh LƯU ĐẾN KHI THI (không tự xoá,
// có trong sao lưu) để xuất vắng theo từng tuần.
const ONTHI_WEEK1_MONDAY = '2026-09-07';
function onthiWeekRange(week) {
  const base = new Date(ONTHI_WEEK1_MONDAY + 'T00:00:00Z');
  const from = new Date(base.getTime() + (week - 1) * 7 * 24 * 3600 * 1000);
  const to = new Date(from.getTime() + 6 * 24 * 3600 * 1000);
  const iso = (d) => d.toISOString().slice(0, 10);
  return { from: iso(from), to: iso(to) };
}

async function exportOnthiStudents() {
  const ExcelJS = require('exceljs');
  const students = await loadOnthiStudents();
  const wb = new ExcelJS.Workbook();
  const font = (bold) => ({ name: 'Times New Roman', size: 12, bold: !!bold });
  const byName = (a, b) => a.name.localeCompare(b.name, 'vi');
  // Sheet 1: danh sách theo nhóm ôn (Toán 1, Toán 2, ...)
  const ws1 = wb.addWorksheet('Theo nhom on');
  ws1.columns = [{ width: 8 }, { width: 32 }, { width: 10 }];
  const t1 = ws1.addRow(['DANH SÁCH HỌC SINH ÔN THI TN THEO NHÓM ÔN']);
  t1.font = { name: 'Times New Roman', size: 13, bold: true };
  ws1.mergeCells('A1:C1');
  const groups = new Map();
  for (const st of students) for (const x of st.subjects || []) {
    const g = x.group || x.subject;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(st);
  }
  for (const g of [...groups.keys()].sort((a, b) => a.localeCompare(b, 'vi', { numeric: true }))) {
    const list = groups.get(g).sort((a, b) => a.lop.localeCompare(b.lop) || byName(a, b));
    const gh = ws1.addRow([`${g} (${list.length} học sinh)`]);
    gh.font = font(true);
    ws1.mergeCells(`A${gh.number}:C${gh.number}`);
    const head = ws1.addRow(['STT', 'Họ và tên', 'Lớp']);
    head.eachCell((c) => { c.font = font(true); });
    list.forEach((st, i) => { const r = ws1.addRow([i + 1, st.name, st.lop]); r.eachCell((c) => { c.font = font(false); }); });
    ws1.addRow([]);
  }
  // Sheet 2: cả trường theo tên, môn 1/2/3
  const ws2 = wb.addWorksheet('Ca truong theo ten');
  ws2.columns = [{ width: 8 }, { width: 32 }, { width: 10 }, { width: 20 }, { width: 20 }, { width: 20 }, { width: 18 }];
  const t2 = ws2.addRow(['DANH SÁCH HỌC SINH ÔN THI TN TOÀN TRƯỜNG']);
  t2.font = { name: 'Times New Roman', size: 13, bold: true };
  ws2.mergeCells('A1:G1');
  const head2 = ws2.addRow(['STT', 'Họ và tên', 'Lớp', 'Môn 1', 'Môn 2', 'Môn 3', 'Ghi chú']);
  head2.eachCell((c) => { c.font = font(true); });
  [...students].sort((a, b) => a.lop.localeCompare(b.lop) || byName(a, b)).forEach((st, i) => {
    const subs = (st.subjects || []).map((x) => (x.group && x.group !== x.subject ? `${x.subject} (${x.group})` : x.subject));
    const r = ws2.addRow([i + 1, st.name, st.lop, subs[0] || '', subs[1] || '', subs[2] || '', st.deleted ? 'Đã nghỉ học' : '']);
    r.eachCell((c) => { c.font = font(false); });
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function exportOnthiWeek(week) {
  const ExcelJS = require('exceljs');
  const { from, to } = onthiWeekRange(week);
  const students = await loadOnthiStudents();
  const byId = new Map(students.map((s) => [s.id, s]));
  const att = await loadOnthiAttendance();
  const sessions = Object.values(att)
    .filter((r) => r && r.date >= from && r.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date)
      || String(a.buoi).localeCompare(String(b.buoi))
      || String(a.group || a.subject).localeCompare(String(b.group || b.subject), 'vi'));
  const dmy = (iso) => iso.split('-').reverse().join('/');
  const wb = new ExcelJS.Workbook();
  const font = (bold) => ({ name: 'Times New Roman', size: 12, bold: !!bold });
  // Trang 1: chi tiết từng lượt vắng
  const ws = wb.addWorksheet(`Vang tuan ${week}`);
  ws.columns = [{ width: 13 }, { width: 10 }, { width: 16 }, { width: 30 }, { width: 10 }, { width: 8 }, { width: 34 }];
  const title = ws.addRow([`HỌC SINH VẮNG ÔN THI TN — TUẦN ${week} (${dmy(from)} – ${dmy(to)})`]);
  title.font = { name: 'Times New Roman', size: 13, bold: true };
  ws.mergeCells('A1:G1');
  const head = ws.addRow(['Ngày', 'Buổi', 'Nhóm ôn', 'Họ và tên', 'Lớp', 'P/KP', 'Lý do']);
  head.eachCell((c) => { c.font = font(true); });
  const perStudent = new Map();
  for (const r of sessions) {
    const absent = onthiAbsentList(r)
      .map((a) => ({ s: byId.get(a.id), loai: a.loai, lyDo: a.lyDo }))
      .filter((x) => x.s)
      .sort((a, b) => a.s.lop.localeCompare(b.s.lop) || a.s.name.localeCompare(b.s.name, 'vi'));
    for (const x of absent) {
      const s = x.s;
      const row = ws.addRow([dmy(r.date), r.buoi, r.group || r.subject, s.name, s.lop, x.loai, x.lyDo]);
      row.eachCell((c) => { c.font = font(false); });
      const e = perStudent.get(s.id) || { name: s.name, lop: s.lop, count: 0, details: [] };
      e.count++;
      e.details.push(`${r.group || r.subject} ${r.buoi.toLowerCase()} ${dmy(r.date).slice(0, 5)} (${x.loai}${x.lyDo ? ': ' + x.lyDo : ''})`);
      perStudent.set(s.id, e);
    }
  }
  if (!perStudent.size) ws.addRow(['(Tuần này không có học sinh vắng buổi ôn nào)']).eachCell((c) => { c.font = font(false); });
  // Trang 2: tổng hợp theo học sinh
  const ws2 = wb.addWorksheet('Tong hop theo HS');
  ws2.columns = [{ width: 30 }, { width: 10 }, { width: 14 }, { width: 70 }];
  const title2 = ws2.addRow([`TỔNG HỢP VẮNG ÔN THI TN THEO HỌC SINH — TUẦN ${week}`]);
  title2.font = { name: 'Times New Roman', size: 13, bold: true };
  ws2.mergeCells('A1:D1');
  const head2 = ws2.addRow(['Họ và tên', 'Lớp', 'Số buổi vắng', 'Chi tiết']);
  head2.eachCell((c) => { c.font = font(true); });
  for (const e of [...perStudent.values()].sort((a, b) => b.count - a.count || a.lop.localeCompare(b.lop) || a.name.localeCompare(b.name, 'vi'))) {
    const row = ws2.addRow([e.name, e.lop, e.count, e.details.join('; ')]);
    row.eachCell((c) => { c.font = font(false); });
    row.getCell(4).alignment = { wrapText: true, vertical: 'top' };
  }
  return wb.xlsx.writeBuffer();
}

async function loadDB() {
  let db;
  if (USE_REDIS) {
    const raw = await redisCmd('GET', REDIS_DB_KEY);
    if (raw == null) {
      db = defaultDB();
      await redisCmd('SET', REDIS_DB_KEY, JSON.stringify(metaOf(db)));
      db.entries = await loadEntries(null, []);
      return finishLoadDB(db);
    }
    const parsed = JSON.parse(raw);
    const legacyEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
    db = { ...defaultDB(), ...metaOf(parsed) };
    db.entries = await loadEntries(raw, legacyEntries);
  } else if (!fs.existsSync(DB_FILE)) {
    db = defaultDB();
    writeJSONFile(DB_FILE, metaOf(db));
    writeJSONFile(ENTRIES_FILE, []);
    return finishLoadDB(db);
  } else {
    migrateFileEntries();
    db = { ...defaultDB(), ...metaOf(readJSONFile(DB_FILE, {})) };
    db.entries = readEntriesFile();
  }
  return finishLoadDB(db);
}
// Các lỗi từng bị GỘP nay đã tách riêng (anh Sinh chốt 30/11/2026: bảng lỗi
// không gộp, mỗi lỗi cụ thể một mục riêng). Mã lỗi gốc được giữ để phiếu cũ
// vẫn tính đúng điểm; tên/tên ngắn của mã gốc được thu hẹp theo lỗi đầu tiên.
const SPLIT_PARENT_IDS = new Set([
  'sdb-thieu-ky-ghi', 'gvcn-khong-tong-ket', 'vang-khong-phep', 'dep-le',
  'son-mong-moi', 'bang-ten-logo-dan', 'khong-ghe-chao-co', 'khong-chu-y',
  'xa-rac-an-trong-gio', 'nhan-do-an-cong', 'dung-bang-ten-khac',
  'khong-mu-bao-hiem', 'bao-sai-ten-lop', 'hut-thuoc', 'uong-ruou-danh-bai',
  'gay-go-danh-nhau', 'khuyen-tai-toc', 've-sinh-khong-dat', 'de-doa-tnxk',
]);
// Đồng bộ bảng lỗi đã lưu với bảng mặc định trong code: lỗi mặc định nào
// chưa có thì thêm vào; lỗi thuộc nhóm vừa tách thì cập nhật tên cho hẹp
// nghĩa (điểm/nguồn/cách tính giữ nguyên như đã lưu để không đổi điểm cũ).
function syncDefaultViolations(db) {
  if (!Array.isArray(db.violations) || !db.violations.length) {
    db.violations = core.DEFAULT_VIOLATIONS.map((v) => ({ ...v }));
    return;
  }
  const byId = new Map(db.violations.map((v) => [v.id, v]));
  for (const def of core.DEFAULT_VIOLATIONS) {
    const cur = byId.get(def.id);
    if (!cur) { db.violations.push({ ...def }); byId.set(def.id, def); continue; }
    if (SPLIT_PARENT_IDS.has(def.id)) { cur.name = def.name; cur.short = def.short; }
    if (def.noName !== undefined) cur.noName = def.noName;
    if (def.prefix !== undefined) cur.prefix = def.prefix;
  }
  // "Lỗi khác" (tự nhập) luôn nằm cuối danh sách (anh Sinh chốt 30/11/2026)
  const li = db.violations.findIndex((v) => v.id === 'loi-khac');
  if (li >= 0 && li !== db.violations.length - 1) {
    db.violations.push(db.violations.splice(li, 1)[0]);
  }
}
function finishLoadDB(db) {
  syncDefaultViolations(db);
  if (!Array.isArray(db.bonus)) db.bonus = [];
  if (!Array.isArray(db.drafts)) db.drafts = [];
  if (!db.evaluationSupport || typeof db.evaluationSupport !== 'object') db.evaluationSupport = {};
  // Di trú nhẹ cho dữ liệu cũ: lớp nào chưa có năm học / trạng thái thì bổ sung
  for (const c of db.classes || []) {
    if (!c.namHoc) c.namHoc = db.currentNamHoc || DEFAULT_NAM_HOC;
    if (c.active === undefined) c.active = true;
  }
  // Di trú vai trò: vai "sdb" đã bỏ — tài khoản sdb cũ thành tnxk (nhập cả
  // hai nguồn) và được gán đủ 3 khối để không bị mất quyền đang dùng.
  for (const u of db.users || []) {
    if (u.role === 'sdb') { u.role = 'tnxk'; if (!Array.isArray(u.khoi) || !u.khoi.length) u.khoi = ['10', '11', '12']; }
    if (!Array.isArray(u.khoi)) u.khoi = [];
    // Quyền theo nguồn nhập: tài khoản cũ chưa có thì mặc định được cả hai nguồn
    u.nguon = normalizeNguon(u.nguon);
    if (!u.nguon.length) u.nguon = ['TNXK', 'SDB'];
  }
  return db;
}
async function saveDB(db) {
  // Chỉ ghi kho chính (metaOf đã bỏ mảng entries): phiếu nằm ở kho riêng
  // nên saveDB không bao giờ ghi đè được phiếu do người khác vừa ghi.
  const meta = metaOf(db);
  if (USE_REDIS) await redisCmd('SET', REDIS_DB_KEY, JSON.stringify(meta));
  else writeJSONFile(DB_FILE, meta);
}

// ---------- Sao lưu & khôi phục ----------
// Dữ liệu phải giữ CẢ NĂM HỌC mới tổng kết hạnh kiểm (anh Sinh, 01/12/2026)
// nên hệ thống tự chụp bản sao (snapshot = kho chính + toàn bộ phiếu) vào
// các thời điểm: khi KHOÁ tuần, 3 ngày một lần qua Vercel Cron, và khi
// quản trị bấm chụp tay. MỌI loại bản chụp nằm chung MỘT danh sách, giữ
// tối đa 5 bản mới nhất, cũ hơn tự xóa (bạn chốt giảm 05/12/2026: tự
// động 1 ngày 1 bản là hơi nhiều). Quản trị cũng tải được file sao lưu
// về máy và khôi phục từ file/bản chụp khi có sự cố.
// Lượt gọi cron mỗi ngày còn giữ kho Upstash luôn "có hoạt động" để bản
// Free không bị lưu trữ (archive) sau 30 ngày không dùng (nghỉ hè).
const REDIS_SNAPSHOTS_KEY = 'web-ne-nep:snapshots';
const SNAPSHOTS_FILE = path.join(DATA_DIR, 'snapshots.json');
const MAX_SNAPSHOTS = 5;

function backupPayload(db, label) {
  return { app: 'web-ne-nep', version: 1, at: new Date().toISOString(), label: label || '', meta: metaOf(db), entries: db.entries || [] };
}
async function readSnapshots() {
  if (USE_REDIS) {
    const res = await redisCmd('HGETALL', REDIS_SNAPSHOTS_KEY);
    const out = [];
    if (Array.isArray(res)) {
      for (let i = 0; i + 1 < res.length; i += 2) {
        try { const v = JSON.parse(res[i + 1]); if (v && v.at) out.push(v); } catch { /* bỏ qua bản chụp hỏng */ }
      }
    }
    return out.sort((a, b) => (a.at < b.at ? 1 : -1));
  }
  const arr = readJSONFile(SNAPSHOTS_FILE, []);
  return (Array.isArray(arr) ? arr : []).sort((a, b) => (a.at < b.at ? 1 : -1));
}
async function createSnapshot(db, label) {
  const payload = backupPayload(db, label);
  payload.reports = await loadReports();
  payload.onthiStudents = await loadOnthiStudents();
  payload.onthiAttendance = await loadOnthiAttendance();
  if (USE_REDIS) {
    await redisCmd('HSET', REDIS_SNAPSHOTS_KEY, payload.at, JSON.stringify(payload));
    const snaps = await readSnapshots();
    const drop = snaps.slice(MAX_SNAPSHOTS);
    if (drop.length) await redisHDel(REDIS_SNAPSHOTS_KEY, drop.map((s) => s.at));
  } else {
    const snaps = await readSnapshots();
    snaps.unshift(payload);
    writeJSONFile(SNAPSHOTS_FILE, snaps.slice(0, MAX_SNAPSHOTS));
  }
  return payload;
}
function snapshotInfo(s) {
  return {
    at: s.at, label: s.label || '',
    entries: Array.isArray(s.entries) ? s.entries.length : 0,
    users: s.meta && Array.isArray(s.meta.users) ? s.meta.users.length : 0,
  };
}
function validateBackup(p) {
  if (!p || p.app !== 'web-ne-nep' || !p.meta || typeof p.meta !== 'object' || Array.isArray(p.meta) || !Array.isArray(p.entries)) {
    throw new Error('File sao lưu không đúng định dạng của web nề nếp');
  }
  return p;
}
// Ghi đè toàn bộ dữ liệu bằng một bản sao lưu. LUÔN tự chụp lại trạng thái
// hiện tại trước khi ghi đè để khôi phục nhầm vẫn quay lại được.
async function applyBackup(payload) {
  validateBackup(payload);
  const current = await loadDB();
  await createSnapshot(current, 'Trước khi khôi phục');
  const meta = metaOf({ ...defaultDB(), ...payload.meta });
  const entries = payload.entries.filter((e) => e && e.id);
  if (Array.isArray(payload.reports)) {
    await replaceReports(payload.reports.filter((r) => r && r.id));
  }
  if (Array.isArray(payload.onthiStudents)) {
    await replaceOnthiStudents(payload.onthiStudents.filter((s) => s && s.id));
  }
  if (payload.onthiAttendance && typeof payload.onthiAttendance === 'object') {
    await replaceOnthiAttendance(payload.onthiAttendance);
  }
  if (USE_REDIS) {
    await redisCmd('SET', REDIS_DB_KEY, JSON.stringify(meta));
    await redisCmd('DEL', REDIS_ENTRIES_HASH_KEY);
    for (let i = 0; i < entries.length; i += 100) {
      const args = [];
      for (const e of entries.slice(i, i + 100)) args.push(e.id, JSON.stringify(e));
      if (args.length) await redisCmd('HSET', REDIS_ENTRIES_HASH_KEY, ...args);
    }
    await redisCmd('SET', REDIS_ENTRIES_MIGRATED_KEY, '1');
  } else {
    writeJSONFile(DB_FILE, meta);
    writeJSONFile(ENTRIES_FILE, entries);
  }
  return { entries: entries.length };
}

// ---------- Mật khẩu (scrypt) + phiên đăng nhập (cookie ký HMAC) ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64);
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  const actual = crypto.scryptSync(String(pw), salt, expected.length);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
const SESSION_SECRET = crypto.createHash('sha256').update('web-ne-nep:' + ADMIN_PASSWORD).digest();
function issueSession(user) {
  // Phiên GVCN chỉ 15 phút (bạn chốt 13/12/2026): hết giờ tự khóa,
  // muốn xem tiếp đăng nhập lại — tránh để máy/link lộ chi tiết vi phạm.
  const exp = null; // GVCN không giới hạn thời gian phiên (bạn chốt 13/12/2026)
  const payload = Buffer.from(JSON.stringify({ uid: user.id, username: user.username, role: user.role, lop: user.lop || null, exp }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function getCookie(req, name) {
  const raw = req.headers.cookie || '';
  const m = raw.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : null;
}
function sessionUser(req) {
  const t = getCookie(req, 'ne_nep_token');
  if (!t) return null;
  const dot = t.lastIndexOf('.');
  if (dot < 1) return null;
  const payload = t.slice(0, dot);
  const sig = Buffer.from(t.slice(dot + 1));
  const expected = Buffer.from(crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url'));
  if (sig.length !== expected.length || !crypto.timingSafeEqual(sig, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data || !data.uid || !data.role) return null;
    if (data.exp && Date.now() > data.exp) return null;
    return data;
  } catch { return null; }
}
const SUPER_ADMIN = { id: 'admin', username: 'admin', displayName: 'Nguyễn Viết Sinh', role: 'admin', lop: null, active: true };
// Quyền quản lý riêng từng tab: 'onthi' = tab Ôn thi TN, 'reports' = tab
// Phản ánh HS. Tài khoản hiệu phó tạo 10/12/2026 (role 'onthi', chưa lưu
// perms) được bạn cấp thêm quyền Phản ánh HS cùng ngày nên mặc định cả hai.
function normalizePerms(v) {
  return [...new Set((Array.isArray(v) ? v : []).map(String))].filter((x) => x === 'onthi' || x === 'reports');
}
function userPerms(u) {
  const p = normalizePerms(u.perms);
  if (p.length) return p;
  return u.role === 'onthi' || u.role === 'manager' ? ['onthi', 'reports'] : [];
}
function deviceOf(req) {
  const ua = String(req.headers['user-agent'] || '');
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iPhone/iPad' : /Windows/i.test(ua) ? 'Windows' : /Macintosh/i.test(ua) ? 'Mac' : 'Thiết bị khác';
  const br = /Edg\//i.test(ua) ? 'Edge' : /Chrome\//i.test(ua) ? 'Chrome' : /Safari\//i.test(ua) ? 'Safari' : /Firefox\//i.test(ua) ? 'Firefox' : '';
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  return { device: br ? `${os} · ${br}` : os, ip, ua: ua.slice(0, 200) };
}
function logAccess(db, req, entry) {
  db.accessLog = db.accessLog || [];
  db.accessLog.push({ ...entry, ...deviceOf(req), at: new Date().toISOString() });
  if (db.accessLog.length > 1000) db.accessLog = db.accessLog.slice(-1000);
}
function publicUser(u) {
  return {
    id: u.id, username: u.username, displayName: u.displayName, role: u.role, lop: u.lop || null,
    khoi: Array.isArray(u.khoi) ? u.khoi : [],
    nguon: Array.isArray(u.nguon) && u.nguon.length ? u.nguon : ['TNXK', 'SDB'],
    perms: userPerms(u),
    approved: u.role !== 'gvcn' || u.approved === true,
    active: u.active !== false, createdAt: u.createdAt || null,
  };
}
// Chuẩn hoá danh sách khối được gán: chỉ nhận '10' | '11' | '12'
function normalizeKhoi(input) {
  const arr = Array.isArray(input) ? input : (input == null ? [] : [input]);
  return [...new Set(arr.map((k) => String(k).trim()).filter((k) => ['10', '11', '12'].includes(k)))];
}
// Chuẩn hoá nguồn được phép nhập: chỉ nhận 'TNXK' | 'SDB'
function normalizeNguon(input) {
  const arr = Array.isArray(input) ? input : (input == null ? [] : [input]);
  return [...new Set(arr.map((s) => String(s).trim().toUpperCase()).filter((s) => ['TNXK', 'SDB'].includes(s)))];
}
// Tài khoản này có được nhập phiếu thuộc nguồn này không (admin: mọi nguồn).
// Có bạn chỉ nhập Sổ đầu bài, có bạn chỉ nhập TNXK — cấp quyền riêng từng
// nguồn để các bạn không nhập nhầm nhóm lỗi của nhau (anh Sinh chốt 01/12/2026).
function canUseSource(me, source) {
  if (!me || me.role === 'admin') return true;
  const allowed = Array.isArray(me.nguon) && me.nguon.length ? me.nguon : ['TNXK', 'SDB'];
  return allowed.includes(source);
}
// Tách khối phụ trách khỏi một dòng danh sách dán vào, vd:
// "Nguyễn Văn A – khối 10" -> { name: 'Nguyễn Văn A', khoi: ['10'] }
// "Trần B — khối 10, 11"   -> { name: 'Trần B', khoi: ['10', '11'] }
function parseBulkLine(line) {
  let khoi = [];
  let name = String(line || '');
  const m = name.match(/khối\s*([0-9][0-9,\s]*)/i);
  if (m) {
    khoi = normalizeKhoi((m[1].match(/10|11|12/g) || []));
    name = (name.slice(0, m.index) + name.slice(m.index + m[0].length)).trim();
  }
  name = name.replace(/[|\-–—,;:\s]+$/, '').replace(/^[|\-–—,;:\s]+/, '').trim();
  return { name, khoi };
}
// Khối của một lớp suy từ tiền tố tên lớp: "10A01" -> "10", "12A13" -> "12"
const classKhoi = (lop) => String(lop || '').slice(0, 2);
// Tài khoản này có được đụng vào lớp này không (admin: mọi lớp)
function canAccessClass(me, lop) {
  if (!me || me.role === 'admin') return true;
  return (me.khoi || []).includes(classKhoi(lop));
}
async function currentUser(req, db) {
  const s = sessionUser(req);
  if (!s) return null;
  if (s.uid === 'admin') return SUPER_ADMIN;
  const u = db.users.find((x) => x.id === s.uid);
  if (!u || u.active === false) return null;
  return publicUser(u);
}

// ---------- HTTP helpers ----------
function send(res, code, body, type = 'application/json; charset=utf-8') {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': buf.length });
  res.end(buf);
}
function readBody(req, maxBytes = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > maxBytes) reject(new Error('Body quá lớn')); else chunks.push(c); });
    req.on('end', () => {
      const txt = Buffer.concat(chunks).toString('utf8');
      if (!txt) return resolve({});
      try { resolve(JSON.parse(txt)); } catch { reject(new Error('JSON không hợp lệ')); }
    });
    req.on('error', reject);
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json; charset=utf-8' };
function serveFile(res, file) {
  if (!fs.existsSync(file)) return send(res, 404, 'Không tìm thấy trang', 'text/plain; charset=utf-8');
  const ext = path.extname(file);
  const buf = fs.readFileSync(file);
  if (['.html', '.css', '.js'].includes(ext)) {
    res.writeHead(200, { 'Content-Type': MIME[ext], 'Content-Length': buf.length, 'Cache-Control': 'no-cache' });
    return res.end(buf);
  }
  return send(res, 200, buf, MIME[ext] || 'application/octet-stream');
}
const newId = () => crypto.randomUUID();
const weekLocked = (db, week) => Boolean(db.weeks && db.weeks[String(week)] && db.weeks[String(week)].locked);
// Tuần khóa MỚI NHẤT trong các tuần đã khóa (null nếu chưa khóa tuần nào).
const latestLockedWeek = (db) => {
  const ws = Object.keys(db.weeks || {}).filter((w) => db.weeks[w] && db.weeks[w].locked).map(Number).filter((n) => n > 0);
  return ws.length ? Math.max(...ws) : null;
};
// Quyền sửa dữ liệu của TNXK theo tuần — bạn chốt 04/12/2026: tuần chưa
// khóa thì sửa bình thường; tuần ĐÃ khóa thì chỉ sửa được ở tuần khóa
// MỚI NHẤT, các tuần khóa cũ hơn giữ nguyên (số đã gửi GVCN các tuần đó
// không đổi nữa).
const tnxkCanEditWeek = (db, week) => !weekLocked(db, week) || Number(week) === latestLockedWeek(db);
const lockedDenyMsg = (db, week) => `Tuần ${week} đã khóa từ lâu — chỉ sửa được ở tuần khóa mới nhất (tuần ${latestLockedWeek(db)})`;
function weekAttendance(db, week) {
  const out = {};
  for (const [key, val] of Object.entries(db.attendance || {})) {
    const [w, lop] = key.split('|');
    if (Number(w) === Number(week)) out[lop] = val;
  }
  return out;
}
// Danh sách lớp DÙNG CHO MỘT TUẦN: ưu tiên SNAPSHOT đã lưu khi tuần được
// tạo; tuần chưa có snapshot thì lấy lớp đang dùng của năm học hiện tại.
// Sửa/thêm/ngừng dùng lớp về sau KHÔNG đụng vào snapshot của tuần cũ.
function weekClasses(db, week) {
  const w = db.weeks && db.weeks[String(week)];
  if (w && Array.isArray(w.classes) && w.classes.length) return w.classes;
  return (db.classes || [])
    .filter((c) => c.active !== false && c.namHoc === (db.currentNamHoc || DEFAULT_NAM_HOC))
    .map((c) => ({ lop: c.lop, gvcn: c.gvcn, siSo: c.siSo ?? null }));
}
// Tạo snapshot cho tuần (gọi khi có phiếu/ghi vắng đầu tiên của tuần, hoặc
// admin bấm tạo tuần). Trả true nếu vừa tạo mới.
function ensureWeekSnapshot(db, week) {
  db.weeks = db.weeks || {};
  const key = String(week);
  if (db.weeks[key] && Array.isArray(db.weeks[key].classes)) return false;
  db.weeks[key] = {
    ...(db.weeks[key] || {}),
    locked: Boolean(db.weeks[key] && db.weeks[key].locked),
    namHoc: db.currentNamHoc || DEFAULT_NAM_HOC,
    classes: weekClasses(db, week),
    createdAt: new Date().toISOString(),
  };
  return true;
}
function summaryFor(db, week) {
  const entries = db.entries.filter((e) => e.week === Number(week));
  return core.computeSummary({
    classes: weekClasses(db, week), entries, violations: db.violations,
    attendance: weekAttendance(db, week), locked: weekLocked(db, week),
    bonus: (db.bonus || []).filter((b) => Number(b.week) === Number(week)),
  });
}
// Các tuần đã có dữ liệu (đã mở tuần hoặc đã có phiếu), tăng dần.
function weeksWithData(db) {
  const set = new Set(Object.keys(db.weeks || {}).map(Number));
  for (const e of db.entries) set.add(Number(e.week));
  return [...set].filter((w) => w > 0).sort((a, b) => a - b);
}
// Lũy kế tổng điểm trừ + vị thứ của mọi lớp từ đầu năm đến hết tuần uptoWeek
// (cộng dồn tổng từng tuần, xếp hạng lại trên tổng lũy kế).
function cumulativeFor(db, uptoWeek) {
  const weeks = weeksWithData(db).filter((w) => w <= Number(uptoWeek));
  const byLop = new Map();
  for (const w of weeks) {
    const { rows } = summaryFor(db, w);
    for (const r of rows) {
      const cur = byLop.get(r.lop) || { lop: r.lop, gvcn: r.gvcn, tnxkPoints: 0, sdbPoints: 0, bonusPoints: 0, total: 0, weekly: {} };
      cur.gvcn = r.gvcn;
      cur.tnxkPoints += r.tnxkPoints;
      cur.sdbPoints += r.sdbPoints + (r.hasMuc8 ? (r.muc8Points || 0) : 0);
      cur.bonusPoints += r.bonusPoints || 0;
      cur.total += r.total;
      cur.weekly[w] = r.total; // tổng của riêng tuần này — tab Tổng điểm hiện thêm cột từng tuần (anh Sinh chốt 01/12/2026)
      byLop.set(r.lop, cur);
    }
  }
  const rows = [...byLop.values()];
  for (const r of rows) r.rank = 1 + rows.filter((x) => x.total > r.total).length;
  rows.sort((a, b) => a.rank - b.rank || a.lop.localeCompare(b.lop));
  return { weeks, rows };
}
// Học sinh vi phạm nhiều lần, tính đến hết tuần uptoWeek: gộp theo lớp +
// tên như TNXK đã nhập trong các phiếu tính theo học sinh. Anh Sinh dùng
// danh sách này để nhắc GVCN khi xếp hạnh kiểm (01/12/2026). Điểm của mỗi
// em = điểm của phiếu chia cho số học sinh trong phiếu đó.
// Tách tên học sinh ghi trong GHI CHÚ của một lỗi không có ô tên (vd
// Lỗi khác) để thống kê HS vi phạm đếm cả phần ghi chú (bạn dặn
// 05/12/2026). Chỉ lấy danh sách tên ở ĐẦU ghi chú: các tên cách nhau
// bằng dấu phẩy / chấm phẩy / dấu chấm, phần tên kết thúc bằng ":",
// "—", " - ", xuống dòng hoặc hết ghi chú. Chặn đoán bừa: ghi chú có
// chữ số thì bỏ; mỗi tên tối đa 5 từ và chỉ gồm chữ cái; ghi chú chỉ
// có đúng một tên không dấu tách thì tên đó tối đa 3 từ (tránh nhận
// nhầm một mẩu câu văn thành tên).
function namesFromNote(note) {
  const s = String(note || '').trim();
  if (!s) return [];
  const head = s.split(/[:—\n]|\s-\s/)[0].trim();
  if (/\d/.test(head)) return [];
  if (!head) return [];
  const parts = head.split(/[,;.]+/).map((x) => x.trim().replace(/\s+/g, ' ')).filter(Boolean);
  if (!parts.length || parts.length > 20) return [];
  if (parts.length === 1 && parts[0].split(' ').length > 3) return [];
  for (const p of parts) {
    if (p.split(' ').length > 5 || !/^\p{L}+( \p{L}+)*$/u.test(p)) return [];
  }
  return parts;
}
function frequentViolators(db, uptoWeek, minCount) {
  const upto = Number(uptoWeek) || 0;
  const min = Math.max(1, Number(minCount) || 1);
  const gvcnOf = new Map(weekClasses(db, upto).map((c) => [c.lop, c.gvcn]));
  const vname = new Map(db.violations.map((v) => [v.id, v.short || v.name]));
  const byKey = new Map();
  for (const e of db.entries) {
    if (Number(e.week) > upto) continue;
    // Tên "rác" không có chữ cái nào (vd ".", "-", "…") thì LOẠI HẲN, không
    // tổng hợp vào danh sách HS vi phạm (bạn chốt 04/12/2026). Điểm của lớp
    // vẫn tính bình thường ở bảng tổng hợp tuần — chỉ bỏ "học sinh ma" này.
    let students = (Array.isArray(e.students) ? e.students : []).map((s) => String(s || '').trim()).filter((s) => /\p{L}/u.test(s));
    // Lỗi không có tên ở ô tên mà tên ghi trong Ghi chú thì đếm cả tên
    // ở ghi chú (bạn dặn 05/12/2026) — cách tách xem namesFromNote.
    if (!students.length) students = namesFromNote(e.note);
    if (!students.length) continue;
    const pts = core.entryPoints(e, db.violations);
    const perStudent = pts == null ? 0 : pts / students.length;
    for (const name of students) {
      const key = `${e.lop}|${name.toLowerCase().replace(/\s+/g, ' ')}`;
      const cur = byKey.get(key) || { lop: e.lop, gvcn: gvcnOf.get(e.lop) || '', name, count: 0, points: 0, weeks: new Set(), weekViols: new Map(), variants: new Map() };
      // Nhớ mọi DẠNG TÊN đã ghi của em này (vd "Long", "Phi Long",
      // "Nguyễn Phi Long") để hiện kèm dưới tên chính — GVCN nhìn các
      // dạng đã ghi mới nhận ra em nào trong lớp (bạn dặn 05/12/2026).
      if (!cur.variants.has(key.split('|')[1])) cur.variants.set(key.split('|')[1], name);
      cur.count += 1;
      cur.points += perStudent;
      const wk = Number(e.week);
      cur.weeks.add(wk);
      // Cột tuần phải ghi rõ lỗi của tuần đó (anh Sinh chốt 02/12/2026, vd
      // "T4 (Đi trễ)") — gom tên lỗi theo từng tuần, mỗi tên 1 lần/tuần.
      if (!cur.weekViols.has(wk)) cur.weekViols.set(wk, new Set());
      cur.weekViols.get(wk).add(vname.get(e.violationId) || '(lỗi đã bị xóa)');
      byKey.set(key, cur);
    }
  }
  // Gộp tên ngắn vào tên dài trong CÙNG lớp khi khớp DUY NHẤT (bạn
  // chốt 05/12/2026): vd lớp chỉ có một em "Nguyễn Văn An" thì các lần
  // ghi "An" hay "Văn An" dồn hết vào em đó. Nếu tên ngắn là phần cuối
  // của 2 tên dài khác nhau (vd "Nguyễn Văn An" và "Trần Tuấn An") thì
  // không biết của ai nên giữ riêng. Xét tên nhiều từ trước, ít từ sau
  // để các nấc gộp nối tiếp nhau (Văn An -> Nguyễn Văn An, rồi An ->
  // Nguyễn Văn An); mỗi nấc đều phải khớp duy nhất mới gộp.
  const normName = (n) => n.toLowerCase().replace(/\s+/g, ' ').trim();
  let didMerge = true;
  while (didMerge) {
    didMerge = false;
    const sorted = [...byKey.values()].sort((a, b) => normName(b.name).split(' ').length - normName(a.name).split(' ').length);
    for (const s of sorted) {
      const sn = normName(s.name);
      const cands = [...byKey.values()].filter((o) => o !== s && o.lop === s.lop && normName(o.name).endsWith(' ' + sn));
      if (cands.length === 1) {
        const t = cands[0];
        t.count += s.count;
        t.points += s.points;
        s.weeks.forEach((w) => t.weeks.add(w));
        s.weekViols.forEach((set, wk) => {
          if (!t.weekViols.has(wk)) t.weekViols.set(wk, new Set());
          set.forEach((x) => t.weekViols.get(wk).add(x));
        });
        s.variants.forEach((v, k) => { if (!t.variants.has(k)) t.variants.set(k, v); });
        byKey.delete(`${s.lop}|${sn}`);
        didMerge = true;
        break;
      }
    }
  }
  return [...byKey.values()]
    .filter((r) => r.count >= min)
    .map((r) => ({
      lop: r.lop, gvcn: r.gvcn, name: r.name, count: r.count, points: Math.round(r.points * 10) / 10,
      variants: [...r.variants.values()].sort((a, b) => a.split(' ').length - b.split(' ').length || a.localeCompare(b, 'vi')),
      weeks: [...r.weeks].sort((a, b) => a - b),
      weekDetails: [...r.weekViols.entries()].sort((a, b) => a[0] - b[0]).map(([week, names]) => ({ week, names: [...names] })),
    }))
    .sort((a, b) => b.count - a.count || a.points - b.points || a.lop.localeCompare(b.lop) || a.name.localeCompare(b.name, 'vi'));
}
function entryView(db, e) {
  const v = db.violations.find((x) => x.id === e.violationId);
  return {
    ...e,
    violationName: v ? v.name : '(lỗi đã bị xóa)',
    muc: v ? v.muc : null,
    points: core.entryPoints(e, db.violations),
    segment: core.segmentFor(e, v),
  };
}

// ---------- Hàng chờ duyệt (AI tách từ Zalo, người duyệt mới tính điểm) ----------
// AI chỉ tách tin nhắn/ảnh thành các DÒNG CHỜ (draft) trong db.drafts; dòng
// chờ KHÔNG tham gia tính điểm ở bất cứ bảng nào. Khi người dùng bấm Duyệt,
// dòng chờ mới chuyển thành phiếu/điểm cộng chính thức bằng đúng các kiểm
// tra như nhập tay (khối phụ trách, quyền theo nguồn, tuần đã khóa).
function draftView(db, d) {
  if (d.kind === 'bonus') return { ...d, violationName: 'Điểm cộng phong trào', per: null, pointsView: d.points };
  if (d.kind === 'attendance') return { ...d, violationName: 'Vắng chào cờ', per: null, pointsView: null };
  const v = db.violations.find((x) => x.id === d.violationId);
  return {
    ...d,
    violationName: v ? v.name : '(AI chưa khớp được lỗi)',
    muc: v ? v.muc : null,
    per: v ? v.per : null,
    manual: Boolean(v && v.manual),
    pointsView: v ? core.entryPoints({ violationId: d.violationId, qty: d.qty, manualPoints: d.manualPoints }, db.violations) : null,
  };
}
// Chuẩn hoá mã lớp AI trả về: TNXK viết nhiều kiểu ("12a4", "12 A 4",
// "lớp 12a04") nhưng đều là MỘT lớp — luôn quy về đúng dạng trong danh
// sách (khối + "A" + số thứ tự 2 chữ số, vd "12A04"). Không đọc được thì
// giữ nguyên để bước kiểm tra danh sách xử lý như cũ.
function normalizeLop(raw) {
  const m = String(raw || '').toUpperCase().match(/(\d{2})\s*A\s*(\d{1,2})/);
  if (!m) return String(raw || '').trim().toUpperCase();
  return `${m[1]}A${m[2].padStart(2, '0')}`;
}

// Chuẩn hoá kết quả AI trả về thành dòng chờ: không tin AI ở các mã định
// danh — lớp phải có trong danh sách của tuần, lỗi phải có trong bảng lỗi;
// chỗ nào lệch thì gắn cờ "cần xem lại" (unsure) thay vì bỏ hoặc tin bừa.
function sanitizeAiItems(db, me, week, items) {
  const classSet = new Set(weekClasses(db, week).map((c) => c.lop));
  const vmap = core.violationsMap(db.violations);
  const drafts = [];
  const skipped = [];
  const now = new Date().toISOString();
  for (const it of items || []) {
    if (!it || typeof it !== 'object') continue;
    const lop = normalizeLop(it.lop);
    if (!classSet.has(lop)) { skipped.push({ lop: String(it.lop || '?'), reason: 'lớp không có trong danh sách của tuần này' }); continue; }
    if (!canAccessClass(me, lop)) { skipped.push({ lop, reason: 'lớp không thuộc khối bạn phụ trách' }); continue; }
    const base = {
      id: newId(), week: Number(week), lop,
      createdBy: me.id, createdByName: me.displayName || me.username, createdAt: now,
    };
    if (it.attendance) {
      const p = Math.round(Number(it.p));
      const kp = Math.round(Number(it.kp));
      if (!Number.isFinite(p) || !Number.isFinite(kp) || p < 0 || kp < 0 || p > 70 || kp > 70) { skipped.push({ lop, reason: 'dòng vắng chào cờ nhưng AI không đọc được số vắng' }); continue; }
      drafts.push({
        ...base, kind: 'attendance', p, kp,
        violationId: null, source: null, students: [], qty: 1, manualPoints: null, points: null,
        note: String(it.note || '').trim().slice(0, 300),
        unsure: Boolean(it.unsure), aiReason: String(it.reason || '').slice(0, 200),
      });
      continue;
    }
    if (it.bonus) {
      const points = Math.round(Number(it.points));
      if (!Number.isFinite(points) || points <= 0) { skipped.push({ lop, reason: 'dòng cộng điểm nhưng AI không đọc được số điểm' }); continue; }
      const note = String(it.note || '').trim().slice(0, 300);
      drafts.push({
        ...base, kind: 'bonus', points,
        violationId: null, source: null, students: [], qty: 1, manualPoints: null,
        note, unsure: Boolean(it.unsure) || !note,
        aiReason: String(it.reason || '').slice(0, 200) || (!note ? 'Thiếu lý do cộng điểm' : ''),
      });
      continue;
    }
    const v = vmap.get(String(it.violationId || ''));
    let unsure = Boolean(it.unsure);
    let aiReason = String(it.reason || '').slice(0, 200);
    let students = [];
    let qty = Math.max(1, Math.round(Number(it.qty)) || 1);
    let manualPoints = null;
    if (!v) {
      unsure = true;
      if (!aiReason) aiReason = `AI chưa khớp được lỗi (nó đoán: ${String(it.violationId || 'không rõ')}) — chọn lại lỗi trước khi duyệt`;
    } else if (v.per === 'student' && v.noName) {
      // Lỗi vắng học: không cần tên, chỉ giữ số lượng AI đọc được.
      students = [];
    } else if (v.per === 'student') {
      students = (Array.isArray(it.students) ? it.students : []).map((s) => String(s || '').trim()).filter(Boolean);
      if (students.length) qty = students.length;
      else { unsure = true; if (!aiReason) aiReason = 'Lỗi tính theo học sinh nhưng chưa có tên học sinh'; }
    }
    if (v && v.manual) {
      manualPoints = Number(it.manualPoints);
      if (!Number.isFinite(manualPoints) || manualPoints >= 0) { manualPoints = null; unsure = true; if (!aiReason) aiReason = 'Lỗi khác: cần tự nhập điểm trừ'; }
    }
    drafts.push({
      ...base, kind: 'entry',
      violationId: v ? v.id : null,
      source: v ? (v.source === 'BOTH' ? (['TNXK', 'SDB'].includes(it.source) ? it.source : 'TNXK') : v.source) : 'TNXK',
      students, qty, manualPoints,
      note: String(it.note || '').trim().slice(0, 300),
      points: null, unsure, aiReason,
    });
  }
  return { drafts, skipped };
}
// Kiểm tra một dòng chờ trước khi chuyển thành dữ liệu chính thức. Trả
// {entry} hoặc {bonus} nếu đạt, {error} nếu chưa — dùng chung cho duyệt lẻ
// và duyệt hàng loạt. KHÔNG tự thay đổi dữ liệu ở đây.
function draftToOfficial(db, me, d) {
  const isAdmin = me.role === 'admin';
  if (!isAdmin && !tnxkCanEditWeek(db, d.week)) return { error: lockedDenyMsg(db, d.week) };
  if (!isAdmin && !canAccessClass(me, d.lop)) return { error: `Lớp ${d.lop} không thuộc khối bạn phụ trách` };
  if (d.kind === 'attendance') {
    const p = Number(d.p);
    const kp = Number(d.kp);
    if (!Number.isInteger(p) || !Number.isInteger(kp) || p < 0 || kp < 0 || p > 70 || kp > 70) return { error: 'Số vắng chào cờ không hợp lệ' };
    return { attendance: { week: d.week, lop: d.lop, p, kp } };
  }
  if (d.kind === 'bonus') {
    const points = Number(d.points);
    const reason = String(d.note || '').trim();
    if (!Number.isInteger(points) || points <= 0 || points > 1000) return { error: 'Điểm cộng phải là số nguyên dương (tối đa 1000)' };
    if (!reason) return { error: 'Thiếu lý do cộng điểm' };
    return {
      bonus: {
        id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        week: d.week, lop: d.lop, points, reason,
        createdBy: me.id, createdByName: me.displayName || me.username, createdAt: new Date().toISOString(),
      },
    };
  }
  const v = db.violations.find((x) => x.id === d.violationId);
  if (!v) return { error: 'Chưa chọn lỗi hợp lệ cho dòng này' };
  const source = v.source === 'BOTH' ? (d.source === 'SDB' ? 'SDB' : 'TNXK') : v.source;
  const check = core.validateEntryInput({
    week: d.week, source, lop: d.lop, violationId: d.violationId,
    qty: d.qty, students: d.students, note: d.note, manualPoints: d.manualPoints,
  }, db.violations);
  if (!check.ok) return { error: check.errors.join('; ') };
  if (!isAdmin && !canUseSource(me, check.entry.source)) {
    return { error: `Bạn không được cấp quyền nhập nguồn ${check.entry.source === 'SDB' ? 'SĐB' : 'TNXK'}` };
  }
  return { entryInput: check.entry };
}

// ---------- Đánh giá và tổng hợp (tab riêng, chỉ quản trị) ----------
// Bốn mục: xu hướng toàn trường theo tuần đã khoá, lỗi hay gặp, lớp cần
// chú ý, học sinh cần hỗ trợ (+ AI phân tích, trạng thái theo dõi lưu trong
// db.evaluationSupport — nằm trong meta nên tự vào sao lưu/khôi phục).
const EVAL_STATUSES = ['chua-xu-ly', 'dang-ho-tro', 'da-on'];
const evalStudentKey = (lop, name) => `${lop}|${String(name || '').trim().toLowerCase().replace(/\s+/g, ' ')}`;
const lockedWeeksOf = (db) => Object.keys(db.weeks || {})
  .filter((w) => db.weeks[w] && db.weeks[w].locked).map(Number).filter((n) => n > 0).sort((a, b) => a - b);
const khoiOf = (lop) => String(lop || '').slice(0, 2);


// Quét ghi chú phiếu KHÔNG thuộc mã nghiêm trọng (vd "Lỗi khác", dùng điện
// thoại) để mục 5 liệt kê đủ lượt đánh nhau / hút-tàng trữ thuốc ghi trong
// ghi chú (bạn chốt 25/12/2026). Chỉ liệt kê, không cộng điểm trừ thêm.
// Tách theo từng cụm (ngăn bằng ; hoặc xuống dòng) để tên ở cụm khác
// (vd "Phát mang theo bật lửa") không bị kéo vào lượt thuốc.
function seriousHitsFromNote(e) {
  const note = String(e.note || '').trim();
  if (!note) return [];
  const students = (Array.isArray(e.students) ? e.students : [])
    .map((x) => String(x || '').trim()).filter((x) => /\p{L}/u.test(x));
  const GENERIC = new Set(['học sinh', 'hs', 'em', 'bạn', 'lớp', 'tụ tập', 'tham gia', 'hút', 'tàng trữ', 'đánh nhau', 'thuốc', 'thuốc lá']);
  const cleanTail = (t) => {
    let out = String(t || '').replace(/\([^)]*\)/g, ' ').trim();
    let prev;
    do {
      prev = out;
      out = out.replace(/[\s,;:.\-–—]+$/u, '')
        .replace(/\s+(tụ tập|tham gia|hút|tàng trữ|sử dụng|dùng|mua bán|mang theo|cầm|đánh|vụ|việc|vi phạm|lỗi|ghi nhận|phát hiện|bắt gặp|và|cùng|với|ở|tại|trong)$/iu, '')
        .trim();
    } while (out !== prev);
    return out;
  };
  const parseNames = (text) => {
    const out = [];
    for (let part of String(text || '').split(/[,/]+|\s+và\s+/iu)) {
      part = cleanTail(part)
        .replace(/^(lỗi khác|ghi chú|học sinh|hs|em)\s*[:\-]?\s*/iu, '')
        .replace(/^\d+\s*(học sinh|hs|em)?\s*/iu, '')
        .replace(/\s+(nhà vệ sinh|lúc|ở|tại|trong|ngoài|trước|sau).*$/iu, '')
        .trim();
      if (!part || GENERIC.has(part.toLowerCase())) continue;
      if (part.split(/\s+/).length > 4) continue;
      if (!/^\p{L}+( \p{L}+)*$/u.test(part)) continue;
      if (/(hút|tàng trữ|đánh nhau|thuốc|tụ tập|tham gia|vi phạm)/iu.test(part)) continue;
      if (!out.some((x) => x.toLowerCase() === part.toLowerCase())) out.push(part);
    }
    return out;
  };
  const hits = [];
  const clauses = note.split(/[;\n]+|(?<=[.!?])\s+/u).map((x) => x.trim()).filter(Boolean);
  for (const clause of clauses) {
    const low = clause.toLowerCase();
    const types = [];
    if (/đánh nhau|danh nhau/u.test(low)) types.push({ id: 'gay-go-danh-nhau', kw: /đánh nhau|danh nhau/iu });
    if (/thuốc|thuoc|vape/u.test(low)) {
      types.push(/điện tử|dien tu|vape/u.test(low)
        ? { id: 'hut-thuoc-la-dien-tu', kw: /thuốc|thuoc|vape/iu }
        : { id: 'hut-thuoc', kw: /thuốc|thuoc/iu });
    }
    for (const t of types) {
      const m = clause.match(t.kw);
      if (!m) continue;
      const beforeKw = clause.slice(0, m.index);
      if (/(không có|không phát hiện|chưa phát hiện|không ghi nhận)\s*$/iu.test(beforeKw.trim())) continue;
      let names = [];
      if (beforeKw.includes(':')) {
        names = parseNames(beforeKw.split(':')[0]);
      }
      if (!names.length) names = parseNames(beforeKw.replace(/đánh nhau|danh nhau/giu, ' '));
      if (!names.length) {
        // "Hút thuốc: An, Bình" / "Đánh nhau gồm An, Bình"
        const after = clause.slice(m.index + m[0].length).trim();
        const am = after.match(/^(?:lá\s*)?(?:điện tử\s*)?[:\-–—]\s*(.+)$/iu) || after.match(/^(?:gồm|là)\s+(.+)$/iu);
        if (am) names = parseNames(am[1]);
      }
      if (!names.length && students.length) {
        // Tên ghi ở ô tên mà ghi chú chỉ mô tả lỗi: lấy tên xuất hiện
        // trong cụm, không có tên nào xuất hiện thì lấy cả ô tên.
        const inClause = students.filter((n) => low.includes(n.toLowerCase()));
        names = inClause.length ? inClause : students;
      }
      let reps = 1;
      if (!names.length) {
        const nm = clause.match(/(\d+)\s*(học sinh|hs|em)\b/iu);
        reps = nm ? Math.min(20, Math.max(1, Number(nm[1]) || 1)) : 1;
        names = ['(chưa ghi tên)'];
      }
      for (const name of names) {
        if (hits.some((h) => h.violationId === t.id && h.name.toLowerCase() === name.toLowerCase() && h.clause === clause)) continue;
        hits.push({ violationId: t.id, name, reps: name === '(chưa ghi tên)' ? reps : 1, clause });
      }
    }
  }
  return hits;
}

function evaluationFor(db, weekSel) {
  const locked = lockedWeeksOf(db);
  const latest = locked.length ? locked[locked.length - 1] : null;
  const selected = locked.includes(Number(weekSel)) ? Number(weekSel) : latest;
  const prevOf = (w) => { const i = locked.indexOf(w); return i > 0 ? locked[i - 1] : null; };
  const entriesOf = (w) => db.entries.filter((e) => Number(e.week) === Number(w));
  const qtyOf = (list) => list.reduce((s, e) => s + (Number(e.qty) || 0), 0);
  const round1 = (n) => Math.round(n * 10) / 10;

  // 1. Xu hướng toàn trường theo tuần đã khoá
  const trend = locked.map((w, i) => {
    const classes = weekClasses(db, w);
    const siSo = classes.reduce((s, c) => s + (Number(c.siSo) || 0), 0);
    const siSoClasses = classes.filter((c) => Number(c.siSo) > 0).length;
    const qty = qtyOf(entriesOf(w));
    const { rows } = summaryFor(db, w);
    const points = rows.reduce((s, r) => s + (r.total - (r.bonusPoints || 0)), 0);
    const att = weekAttendance(db, w);
    const p = Object.values(att).reduce((s, a) => s + (Number(a.p) || 0), 0);
    const kp = Object.values(att).reduce((s, a) => s + (Number(a.kp) || 0), 0);
    const rate = siSo > 0 ? round1((qty / siSo) * 100) : null;
    return { week: w, qty, siSo, siSoClasses, totalClasses: classes.length, rate, points, p, kp, _i: i };
  });
  for (const t of trend) {
    const prev = trend[t._i - 1];
    t.qtyDelta = prev ? t.qty - prev.qty : null;
    t.rateDelta = prev && t.rate != null && prev.rate != null ? round1(t.rate - prev.rate) : null;
    t.pointsDelta = prev ? t.points - prev.points : null;
    delete t._i;
  }
  // Tách khối + nguồn cho tuần khoá mới nhất
  let breakdown = null;
  if (latest != null) {
    const list = entriesOf(latest);
    const byKhoi = {}; const bySource = { TNXK: 0, SDB: 0 };
    for (const e of list) {
      const k = khoiOf(e.lop);
      byKhoi[k] = (byKhoi[k] || 0) + (Number(e.qty) || 0);
      if (bySource[e.source] !== undefined) bySource[e.source] += Number(e.qty) || 0;
    }
    breakdown = { week: latest, total: qtyOf(list), byKhoi, bySource };
  }

  // 2. Lỗi hay gặp: tuần chọn + lũy kế đến hết tuần chọn (chỉ tuần đã khoá)
  const violName = new Map(db.violations.map((v) => [v.id, v.name]));
  const aggViol = (weeks) => {
    const byId = new Map(); let total = 0;
    for (const e of db.entries) {
      if (!weeks.includes(Number(e.week))) continue;
      const q = Number(e.qty) || 0; total += q;
      const cur = byId.get(e.violationId) || { violationId: e.violationId, name: violName.get(e.violationId) || '(lỗi đã bị xóa)', qty: 0, byKhoi: {} };
      cur.qty += q;
      const k = khoiOf(e.lop);
      cur.byKhoi[k] = (cur.byKhoi[k] || 0) + q;
      byId.set(e.violationId, cur);
    }
    return { total, rows: [...byId.values()] };
  };
  const topKhoi = (byKhoi) => {
    const ent = Object.entries(byKhoi).sort((a, b) => b[1] - a[1]);
    return ent.length ? { khoi: ent[0][0], qty: ent[0][1] } : null;
  };
  let common = { week: selected, prevWeek: selected != null ? prevOf(selected) : null, weekRows: [], cumRows: [], weekTotal: 0, cumTotal: 0 };
  if (selected != null) {
    const cur = aggViol([selected]);
    const prevW = prevOf(selected);
    const prevQty = new Map(prevW != null ? aggViol([prevW]).rows.map((r) => [r.violationId, r.qty]) : []);
    const cum = aggViol(locked.filter((w) => w <= selected));
    const shape = (agg, withDelta) => agg.rows
      .map((r) => ({
        violationId: r.violationId, name: r.name, qty: r.qty,
        share: agg.total > 0 ? round1((r.qty / agg.total) * 100) : 0,
        delta: withDelta ? (prevW != null ? r.qty - (prevQty.get(r.violationId) || 0) : null) : null,
        topKhoi: topKhoi(r.byKhoi),
      }))
      .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, 'vi'));
    common = {
      week: selected, prevWeek: prevW,
      weekTotal: cur.total, cumTotal: cum.total,
      weekRows: shape(cur, true), cumRows: shape(cum, false),
    };
  }

  // 3. Lớp cần chú ý: biến động so tuần khoá trước + lũy kế cao kéo dài
  let classesAttention = { week: selected, prevWeek: selected != null ? prevOf(selected) : null, dropped: [], improved: [], prolonged: [] };
  if (selected != null) {
    const curRows = summaryFor(db, selected).rows;
    const prevW = prevOf(selected);
    const prevMap = new Map(prevW != null ? summaryFor(db, prevW).rows.map((r) => [r.lop, r.total]) : []);
    const moved = curRows
      .filter((r) => prevMap.has(r.lop))
      .map((r) => ({ lop: r.lop, gvcn: r.gvcn, total: r.total, prevTotal: prevMap.get(r.lop), delta: r.total - prevMap.get(r.lop), rank: r.rank }));
    classesAttention.dropped = moved.filter((r) => r.delta < 0).sort((a, b) => a.delta - b.delta).slice(0, 5);
    classesAttention.improved = moved.filter((r) => r.delta > 0).sort((a, b) => b.delta - a.delta).slice(0, 5);
    // Lũy kế chỉ cộng các tuần đã khoá đến hết tuần chọn
    const cumByLop = new Map();
    for (const w of locked.filter((x) => x <= selected)) {
      for (const r of summaryFor(db, w).rows) {
        const c = cumByLop.get(r.lop) || { lop: r.lop, gvcn: r.gvcn, total: 0, weeks: 0 };
        c.gvcn = r.gvcn; c.total += r.total; c.weeks += 1;
        cumByLop.set(r.lop, c);
      }
    }
    classesAttention.prolonged = [...cumByLop.values()].filter((r) => r.total < 0)
      .sort((a, b) => a.total - b.total || a.lop.localeCompare(b.lop)).slice(0, 10);
  }

  // 4. Học sinh cần hỗ trợ: vi phạm từ 3 lần, kèm trạng thái + AI đã lưu
  const upto = selected != null ? selected : (weeksWithData(db).at(-1) || 0);
  const support = db.evaluationSupport || {};
  const students = frequentViolators(db, upto, 3).map((r) => {
    const saved = support[evalStudentKey(r.lop, r.name)] || {};
    return {
      ...r,
      lastWeek: r.weeks.length ? r.weeks[r.weeks.length - 1] : null,
      status: EVAL_STATUSES.includes(saved.status) ? saved.status : 'chua-xu-ly',
      ai: saved.ai || null,
    };
  });

  // 5. Học sinh vi phạm lỗi nghiêm trọng: liệt kê hết, lũy kế đến hết
  // tuần chọn, chỉ tuần đã khoá (để xếp hạnh kiểm).
  const SERIOUS_IDS = ['vi-pham-quy-che-thi', 'gay-go-danh-nhau', 'hut-thuoc', 'hut-thuoc-la-dien-tu', 'phao-no', 'atgt-bien-ban-cong-an'];
  const seriousSet = new Set(SERIOUS_IDS);
  const gvcnSerious = new Map(weekClasses(db, upto).map((c) => [c.lop, c.gvcn]));
  const seriousByKey = new Map(); const seriousByType = {};
  for (const id of SERIOUS_IDS) seriousByType[id] = { violationId: id, name: violName.get(id) || id, count: 0 };
  if (selected != null) {
    const addSerious = (e, wk, violationId, name, note, reps) => {
      const key = `${e.lop}|${name.toLowerCase().replace(/\s+/g, ' ')}`;
      const cur = seriousByKey.get(key) || { lop: e.lop, gvcn: gvcnSerious.get(e.lop) || '', name, count: 0, items: [] };
      for (let i = 0; i < (reps || 1); i += 1) {
        cur.count += 1;
        cur.items.push({ week: wk, violationId, name: violName.get(violationId) || violationId, note: note || '' });
        if (seriousByType[violationId]) seriousByType[violationId].count += 1;
      }
      seriousByKey.set(key, cur);
    };
    for (const e of db.entries) {
      const wk = Number(e.week);
      if (!locked.includes(wk) || wk > selected) continue;
      if (seriousSet.has(e.violationId)) {
        // Phiếu đã đúng mã nghiêm trọng: không quét ghi chú lại, tránh trùng.
        let names = (Array.isArray(e.students) ? e.students : []).map((x) => String(x || '').trim()).filter((x) => /\p{L}/u.test(x));
        if (!names.length) names = namesFromNote(e.note);
        if (!names.length) names = ['(chưa ghi tên)'];
        for (const name of names) addSerious(e, wk, e.violationId, name, e.note || '', 1);
      } else {
        // "Lỗi khác"/phiếu khác ghi đánh nhau, thuốc trong ghi chú:
        // liệt kê vào mục 5, không cộng điểm trừ thêm.
        for (const hit of seriousHitsFromNote(e)) {
          // Chi tiết chỉ hiện cụm chứa chữ đánh nhau/thuốc, không hiện
          // cả ghi chú gộp lỗi khác (vd "không hoàn thành nhiệm vụ...").
          addSerious(e, wk, hit.violationId, hit.name, hit.clause || '', hit.reps);
        }
      }
    }
  }
  const seriousRows = [...seriousByKey.values()]
    .map((r) => ({ ...r, items: r.items.sort((a, b) => a.week - b.week || a.name.localeCompare(b.name, 'vi')) }))
    .sort((a, b) => a.lop.localeCompare(b.lop) || a.name.localeCompare(b.name, 'vi'));
  const serious = { week: selected, totalStudents: seriousRows.filter((r) => r.name !== '(chưa ghi tên)').length, rows: seriousRows, byType: SERIOUS_IDS.map((id) => seriousByType[id]) };

  return { lockedWeeks: locked, latestWeek: latest, selectedWeek: selected, trend, breakdown, common, classesAttention, students, serious };
}

async function exportEvaluation(db, weekSel) {
  const ExcelJS = require('exceljs');
  const ev = evaluationFor(db, weekSel);
  const wb = new ExcelJS.Workbook();
  const font = (bold) => ({ name: 'Times New Roman', size: 12, bold: Boolean(bold) });
  const sheet = (name, widths, title, head) => {
    const ws = wb.addWorksheet(name);
    ws.columns = widths.map((width) => ({ width }));
    const t = ws.addRow([title]);
    t.font = { name: 'Times New Roman', size: 13, bold: true };
    ws.mergeCells(1, 1, 1, widths.length);
    const h = ws.addRow(head);
    h.eachCell((c) => { c.font = font(true); });
    return ws;
  };
  const addRows = (ws, rows) => rows.forEach((vals) => {
    const r = ws.addRow(vals);
    r.eachCell((c) => { c.font = font(false); c.alignment = { wrapText: true, vertical: 'top' }; });
  });
  const deltaTxt = (d) => (d == null ? '' : (d > 0 ? `+${d}` : String(d)));
  const statusTxt = { 'chua-xu-ly': 'Chưa xử lý', 'dang-ho-tro': 'Đang hỗ trợ', 'da-on': 'Đã ổn' };

  let ws = sheet('1 XU HUONG', [12, 16, 14, 20, 16, 16, 18, 14, 14],
    'ĐÁNH GIÁ VÀ TỔNG HỢP — 1. XU HƯỚNG TOÀN TRƯỜNG THEO TUẦN ĐÃ KHOÁ',
    ['Tuần', 'Lượt vi phạm', 'So tuần trước', 'Tỷ lệ/100 HS', 'So tuần trước', 'Tổng điểm trừ', 'So tuần trước', 'Vắng p chào cờ', 'Vắng kp chào cờ']);
  addRows(ws, ev.trend.map((t) => [t.week, t.qty, deltaTxt(t.qtyDelta), t.rate, deltaTxt(t.rateDelta), t.points, deltaTxt(t.pointsDelta), t.p, t.kp]));
  if (ev.breakdown) {
    addRows(ws, [[], [`Tuần ${ev.breakdown.week} tách theo khối: khối 10: ${ev.breakdown.byKhoi['10'] || 0} lượt · khối 11: ${ev.breakdown.byKhoi['11'] || 0} lượt · khối 12: ${ev.breakdown.byKhoi['12'] || 0} lượt`],
      [`Tuần ${ev.breakdown.week} tách theo nguồn: TNXK: ${ev.breakdown.bySource.TNXK} lượt · Sổ đầu bài: ${ev.breakdown.bySource.SDB} lượt`]]);
  }

  ws = sheet('2 LOI HAY GAP', [44, 14, 12, 16, 18, 14, 12, 18],
    `ĐÁNH GIÁ VÀ TỔNG HỢP — 2. LỖI HAY GẶP (TUẦN ${ev.common.week ?? ''} VÀ LŨY KẾ)`,
    ['Lỗi', `Lượt tuần ${ev.common.week ?? ''}`, 'Tỷ trọng %', 'So tuần trước', 'Khối tập trung', 'Lượt lũy kế', 'Tỷ trọng %', 'Khối tập trung']);
  const cumById = new Map(ev.common.cumRows.map((r) => [r.violationId, r]));
  const seen = new Set();
  const commonRows = [];
  for (const r of ev.common.weekRows) {
    seen.add(r.violationId);
    const c = cumById.get(r.violationId);
    commonRows.push([r.name, r.qty, r.share, deltaTxt(r.delta), r.topKhoi ? `Khối ${r.topKhoi.khoi} (${r.topKhoi.qty})` : '',
      c ? c.qty : 0, c ? c.share : 0, c && c.topKhoi ? `Khối ${c.topKhoi.khoi} (${c.topKhoi.qty})` : '']);
  }
  for (const c of ev.common.cumRows) {
    if (seen.has(c.violationId)) continue;
    commonRows.push([c.name, 0, 0, '', '', c.qty, c.share, c.topKhoi ? `Khối ${c.topKhoi.khoi} (${c.topKhoi.qty})` : '']);
  }
  addRows(ws, commonRows);

  ws = sheet('3 LOP CAN CHU Y', [30, 12, 28, 16, 16, 16],
    `ĐÁNH GIÁ VÀ TỔNG HỢP — 3. LỚP CẦN CHÚ Ý (TUẦN ${ev.classesAttention.week ?? ''})`,
    ['Nhóm', 'Lớp', 'GVCN', 'Điểm tuần này', 'Điểm tuần trước', 'Biến động']);
  addRows(ws, [
    ...ev.classesAttention.dropped.map((r) => ['Tụt nhanh nhất', r.lop, r.gvcn, r.total, r.prevTotal, deltaTxt(r.delta)]),
    ...ev.classesAttention.improved.map((r) => ['Tiến bộ nhất', r.lop, r.gvcn, r.total, r.prevTotal, deltaTxt(r.delta)]),
    ...ev.classesAttention.prolonged.map((r) => ['Điểm trừ lũy kế cao', r.lop, r.gvcn, r.total, '', `${r.weeks} tuần đã khoá`]),
  ]);

  ws = sheet('4 HS CAN HO TRO', [12, 28, 26, 12, 14, 16, 18, 52, 52],
    'ĐÁNH GIÁ VÀ TỔNG HỢP — 4. HỌC SINH CẦN HỖ TRỢ (VI PHẠM TỪ 3 LẦN)',
    ['Lớp', 'GVCN', 'Học sinh', 'Số lần', 'Tuần gần nhất', 'Trạng thái', 'AI: mức ưu tiên', 'AI: dấu hiệu chính', 'AI: hướng xử lý cho GVCN']);
  addRows(ws, ev.students.map((r) => [r.lop, r.gvcn, r.name, r.count, r.lastWeek, statusTxt[r.status] || r.status,
    r.ai ? r.ai.priority : '', r.ai ? r.ai.signs : '', r.ai ? r.ai.actions : '']));

  ws = sheet('5 LOI NGHIEM TRONG', [12, 28, 26, 16, 60],
    `ĐÁNH GIÁ VÀ TỔNG HỢP — 5. HỌC SINH VI PHẠM LỖI NGHIÊM TRỌNG (LŨY KẾ ĐẾN HẾT TUẦN ${ev.serious.week ?? ''})`,
    ['Lớp', 'GVCN', 'Học sinh', 'Số lần nghiêm trọng', 'Chi tiết lỗi (tuần — lỗi — ghi chú)']);
  addRows(ws, [
    [`Tổng số học sinh: ${ev.serious.totalStudents} · ` + ev.serious.byType.map((t) => `${t.name}: ${t.count} lượt`).join(' · ')],
    ...ev.serious.rows.map((r) => [r.lop, r.gvcn, r.name, r.count,
      r.items.map((it) => `Tuần ${it.week} — ${it.name}${it.note ? ` — ${it.note}` : ''}`).join('\n')]),
  ]);
  return wb.xlsx.writeBuffer();
}

// ---------- Xuất Excel ----------
async function exportFull(db, week) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(TEMPLATE_FILE);
  const ws = wb.getWorksheet('ĐIỂM THI ĐUA TUẦN') || wb.worksheets[0];
  const { rows } = summaryFor(db, week);
  const byLop = new Map(rows.map((r) => [r.lop, r]));
  ws.getCell('A2').value = `TỔNG HỢP THI ĐUA TUẦN ${week}`;
  for (let r = 6; r <= 47; r++) {
    const lop = ws.getCell(`B${r}`).value;
    const row = byLop.get(lop);
    if (!row) continue;
    ws.getCell(`D${r}`).value = row.vangChaoCo || null;
    ws.getCell(`E${r}`).value = row.tnxkText || null;
    ws.getCell(`F${r}`).value = row.tnxkPoints;
    ws.getCell(`G${r}`).value = row.sdbText || null;
    ws.getCell(`H${r}`).value = row.sdbPoints + (row.hasMuc8 ? (row.muc8Points ?? 0) : 0);
    ws.getCell(`I${r}`).value = { formula: row.bonusPoints ? `SUM(F${r}+H${r})+${row.bonusPoints}` : `SUM(F${r}+H${r})` };
    ws.getCell(`J${r}`).value = { formula: `RANK(I${r},$I$6:$I$47,0)` };
    ws.getCell(`K${r}`).value = { formula: `IF(J${r}<=3,"Tuyên dương","")` };
    ws.getCell(`L${r}`).value = row.warnings.length ? row.warnings.join(' ') : null;
  }
  wb.calcProperties = { ...wb.calcProperties, fullCalcOnLoad: true };
  return wb.xlsx.writeBuffer();
}
async function exportShort(db, week) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(`TUẦN ${week}`);
  ws.columns = [{ width: 12 }, { width: 16 }, { width: 12 }];
  const title = ws.addRow([`TỔNG ĐIỂM THI ĐUA TUẦN ${week}`]);
  title.font = { name: 'Times New Roman', size: 13, bold: true };
  ws.mergeCells('A1:C1');
  const head = ws.addRow(['Lớp', 'Tổng điểm', 'Vị thứ']);
  head.eachCell((c) => { c.font = { name: 'Times New Roman', bold: true }; });
  const { rows } = summaryFor(db, week);
  for (const r of rows) {
    const row = ws.addRow([r.lop, r.total, r.rank]);
    row.eachCell((c) => { c.font = { name: 'Times New Roman', size: 12 }; });
  }
  return wb.xlsx.writeBuffer();
}

async function exportCumulative(db, upto) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(`ĐẾN TUẦN ${upto}`);
  const { weeks, rows } = cumulativeFor(db, upto);
  // Cột từng tuần: liên tục từ tuần có dữ liệu đầu tiên đến tuần đang chọn
  const start = weeks.length ? weeks[0] : Number(upto);
  const wks = [];
  for (let w = start; w <= Number(upto); w++) wks.push(w);
  ws.columns = [{ width: 12 }, { width: 32 }, ...wks.map(() => ({ width: 10 })), { width: 16 }, { width: 20 }];
  const lastCol = String.fromCharCode(64 + ws.columns.length);
  const title = ws.addRow([`TỔNG ĐIỂM TRỪ VÀ VỊ THỨ TOÀN TRƯỜNG ĐẾN HẾT TUẦN ${upto}`]);
  title.font = { name: 'Times New Roman', size: 13, bold: true };
  ws.mergeCells(`A1:${lastCol}1`);
  const head = ws.addRow(['Lớp', 'GVCN', ...wks.map((w) => `Tuần ${w}`), 'Tổng điểm trừ', 'Vị thứ toàn trường']);
  head.eachCell((c) => { c.font = { name: 'Times New Roman', bold: true }; });
  for (const r of rows) {
    const row = ws.addRow([r.lop, r.gvcn, ...wks.map((w) => (r.weekly && r.weekly[w] !== undefined ? r.weekly[w] : null)), r.total, r.rank]);
    row.eachCell((c) => { c.font = { name: 'Times New Roman', size: 12 }; });
  }
  return wb.xlsx.writeBuffer();
}

async function exportViolators(db, upto, min) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('HS VI PHAM NHIEU LAN');
  ws.columns = [{ width: 10 }, { width: 30 }, { width: 26 }, { width: 15 }, { width: 64 }];
  const title = ws.addRow([`HỌC SINH VI PHẠM TỪ ${min} LẦN TRỞ LÊN — ĐẾN HẾT TUẦN ${upto}`]);
  title.font = { name: 'Times New Roman', size: 13, bold: true };
  ws.mergeCells('A1:E1');
  const head = ws.addRow(['Lớp', 'GVCN', 'Học sinh', 'Số lần vi phạm', 'Các tuần vi phạm (kèm lỗi)']);
  head.eachCell((c) => { c.font = { name: 'Times New Roman', bold: true }; });
  for (const r of frequentViolators(db, upto, min)) {
    const weeksTxt = (r.weekDetails || []).map((wd) => `T${wd.week} (${wd.names.join(', ')})`).join('; ');
    const nameTxt = (r.variants && r.variants.length > 1) ? `${r.name} (${r.variants.join(', ')})` : r.name;
    const row = ws.addRow([r.lop, r.gvcn, nameTxt, r.count, weeksTxt]);
    row.eachCell((c) => { c.font = { name: 'Times New Roman', size: 12 }; });
    row.getCell(5).alignment = { wrapText: true, vertical: 'top' };
  }
  return wb.xlsx.writeBuffer();
}

// ---------- Handler ----------
const handler = async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    // ----- API -----
    if (p.startsWith('/api/')) {
      const db = await loadDB();

      if (p === '/api/login' && req.method === 'POST') {
        const body = await readBody(req);
        const username = String(body.username || '').trim();
        const password = String(body.password || '');
        if ((username === '' || username.toLowerCase() === 'admin') && password === ADMIN_PASSWORD) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': `ne_nep_token=${issueSession(SUPER_ADMIN)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}` });
          return res.end(JSON.stringify({ ok: true, user: SUPER_ADMIN }));
        }
        const user = db.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
        if (!user || user.active === false || !verifyPassword(password, user.passwordHash)) {
          return send(res, 401, { error: 'Sai tên đăng nhập hoặc mật khẩu (hoặc tài khoản đã bị khóa)' });
        }
        if (user.role === 'gvcn' && user.approved !== true) {
          return send(res, 403, { error: 'Tài khoản GVCN đang chờ quản trị duyệt. Thầy/cô vui lòng chờ Ban nề nếp xác nhận rồi đăng nhập lại.' });
        }
        const pub = publicUser(user);
        logAccess(db, req, { type: 'login', username: user.username, displayName: user.displayName, role: user.role, lop: user.lop || null });
        await saveDB(db);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': `ne_nep_token=${issueSession(pub)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}` });
        return res.end(JSON.stringify({ ok: true, user: pub }));
      }
      if (p === '/api/logout' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': 'ne_nep_token=; HttpOnly; Path=/; Max-Age=0' });
        return res.end(JSON.stringify({ ok: true }));
      }
      // GVCN tự đổi mật khẩu sau khi được cấp (bạn chốt 13/12/2026).
      if (p === '/api/change-password' && req.method === 'POST') {
        const viewer = await currentUser(req, db);
        if (!viewer) return send(res, 401, { error: 'Chưa đăng nhập' });
        const body = await readBody(req);
        const user = db.users.find((u) => u.id === viewer.id);
        if (!user || !verifyPassword(String(body.oldPassword || ''), user.passwordHash)) {
          return send(res, 400, { error: 'Mật khẩu hiện tại không đúng' });
        }
        const np = String(body.newPassword || '');
        if (np.length < 5) return send(res, 400, { error: 'Mật khẩu mới phải có ít nhất 5 ký tự' });
        user.passwordHash = hashPassword(np);
        await saveDB(db);
        return send(res, 200, { ok: true });
      }
      // Vercel Cron gọi mỗi ngày nhưng chỉ CHỤP khi bản gần nhất đã cũ
      // hơn 3 ngày — nhịp tự động là 3 ngày 1 bản (bạn chốt 05/12/2026).
      // Lượt gọi này giữ cho kho Upstash luôn có hoạt động, không đọc/ghi
      // dữ liệu nghiệp vụ.
      if (p === '/api/cron-snapshot' && req.method === 'GET') {
        const snaps = await readSnapshots();
        const last = snaps[0];
        if (!last || Date.now() - Date.parse(last.at) > 3 * 24 * 3600 * 1000) {
          await createSnapshot(db, 'Tự động 3 ngày');
        }
        return send(res, 200, { ok: true });
      }

      // ----- Tra cứu CÔNG KHAI cho GVCN (không cần đăng nhập) -----
      // Chỉ trả dữ liệu của ĐÚNG lớp được chọn; không kèm lớp khác.
      // GVCN tự đăng kí tài khoản trên trang tra cứu (bạn chốt 13/12/2026):
      // họ tên + lớp chủ nhiệm + tên đăng nhập/mật khẩu tự đặt, không email.
      // Tài khoản ở trạng thái CHỜ DUYỆT; quản trị đối chiếu phân công chủ
      // nhiệm rồi duyệt và gắn cứng với lớp — chỉ xem được lớp mình.
      if (p === '/api/public/classes' && req.method === 'GET') {
        return send(res, 200, { classes: (db.classes || []).map((c) => c.lop) });
      }
      if (p === '/api/public/gvcn-register' && req.method === 'POST') {
        // Đã bỏ tự đăng kí (bạn chốt 13/12/2026: học sinh mạo danh được);
        // quản trị cấp tài khoản GVCN trong tab Tài khoản.
        return send(res, 403, { error: 'Tài khoản GVCN do Ban nề nếp cấp, thầy/cô liên hệ Ban nề nếp giúp em.' });
      }
      if (p === '/api/public/weeks' && req.method === 'GET') {
        const weekNums = new Set([
          ...Object.keys(db.weeks || {}),
          ...db.entries.map((e) => String(e.week)),
        ]);
        const weeks = [...weekNums].map(Number).filter((n) => Number.isInteger(n) && n > 0)
          .sort((a, b) => a - b)
          .map((week) => ({
            week, locked: weekLocked(db, week),
            classes: weekClasses(db, week).map((c) => c.lop),
          }))
          // Trang GVCN chỉ hiện tuần ĐÃ KHOÁ (anh Sinh chốt 01/12/2026):
          // số liệu chưa khoá còn thay đổi, GVCN chưa xem được.
          .filter((x) => x.locked);
        return send(res, 200, { weeks });
      }
      if (p === '/api/public/class-detail' && req.method === 'GET') {
        const week = Number(url.searchParams.get('week')) || 0;
        const lop = String(url.searchParams.get('lop') || '');
        // Hai tab tra cứu giữ NGUYÊN như mọi khi (bạn chốt lại 13/12/2026):
        // chi tiết vi phạm của lớp xem công khai như trước. Chỉ thẻ Vi phạm
        // theo từng học sinh mới cần tài khoản GVCN của đúng lớp.
        const viewer = await currentUser(req, db);
        const canSeeStudents = !!viewer && viewer.role === 'gvcn' && viewer.lop === lop; // quản trị cũng không xem lũy kế nếu không có TK GVCN (bạn chốt 13/12/2026)
        if (viewer && viewer.role === 'gvcn') {
          logAccess(db, req, { type: 'view', username: viewer.username, displayName: viewer.displayName, role: 'gvcn', lop, week });
          await saveDB(db);
        }
        const classes = weekClasses(db, week);
        const cls = classes.find((c) => c.lop === lop);
        if (!week || !cls) return send(res, 404, { error: 'Không thấy tuần/lớp này' });
        if (!weekLocked(db, week)) return send(res, 403, { error: 'Tuần này chưa khoá nên chưa xem được' });
        const { rows } = summaryFor(db, week);
        const row = rows.find((r) => r.lop === lop);
        const entries = db.entries.filter((e) => e.week === week && e.lop === lop)
          .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
          .map((e) => {
            // Trang GVCN KHÔNG hiện người nhập (anh Sinh chốt 30/11/2026)
            const v = entryView(db, e);
            delete v.createdByName; delete v.createdBy;
            return v;
          });
        // Lũy kế cho GVCN xem: chỉ tính đến tuần ĐÃ KHOÁ mới nhất
        const latestWeek = weeksWithData(db).filter((w) => weekLocked(db, w)).at(-1) || week;
        const cumRow = cumulativeFor(db, latestWeek).rows.find((r) => r.lop === lop);
        const cumulative = cumRow ? { upto: latestWeek, total: cumRow.total, rank: cumRow.rank } : null;
        const bonus = (db.bonus || [])
          .filter((b) => Number(b.week) === week && b.lop === lop)
          .map((b) => ({ points: b.points, reason: b.reason }));
        // Lỗi đẩy về đúng học sinh theo danh sách toàn trường (bạn chốt
        // 13/12/2026) để GVCN xếp hạnh kiểm: khớp tên trong phiếu với danh
        // sách lớp, lũy kế các tuần đã khoá. Dữ liệu tối thiểu: họ tên, lớp,
        // lỗi, tuần — không căn cước/điện thoại/gia đình.
        const roster = (db.students || []).filter((s) => s.lop === lop);
        const normName = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
        const lockedWeeks = new Set(weeksWithData(db).filter((w) => weekLocked(db, w)));
        const classEntries = db.entries.filter((e) => e.lop === lop && lockedWeeks.has(Number(e.week)));
        const students = roster.map((s) => {
          const items = [];
          for (const e of classEntries) {
            const names = [...(e.students || []), ...namesFromNote(e.note || '')];
            const hit = names.some((n) => {
              const nn = normName(n); const sn = normName(s.name);
              return nn === sn || sn.endsWith(' ' + nn);
            });
            if (!hit) continue;
            const v = (db.violations || []).find((x) => x.id === e.violationId);
            const perStudent = names.length ? Math.round((core.entryPoints(e, db.violations) || 0) / names.length * 10) / 10 : 0;
            items.push({ week: Number(e.week), violation: v ? v.name : (e.note || 'Lỗi khác'), points: perStudent });
          }
          items.sort((a, b) => a.week - b.week);
          return { name: s.name, count: items.length, points: items.reduce((t, i) => t + i.points, 0), items };
        }).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'vi'));
        // Chưa có danh sách toàn trường (chờ BGH đồng ý) thì hiện tên +
        // số lần vi phạm tổng hợp từ phiếu như mục HS vi phạm nhiều lần
        // (bạn chốt 13/12/2026) — GVCN đăng kí tài khoản mới xem được.
        const studentsOut = roster.length ? students
          : frequentViolators(db, latestWeek, 1)
            .filter((r) => r.lop === lop)
            .map((r) => ({
              name: r.name, count: r.count, points: Math.round(r.points * 10) / 10,
              items: (r.weekDetails || []).map((d) => ({ week: d.week, violation: d.names.join(', '), points: null })),
            }));
        return send(res, 200, { week, gvcn: cls.gvcn, row, entries, cumulative, bonus, students: canSeeStudents ? studentsOut : [] });
      }
      if (p === '/api/public/school-week' && req.method === 'GET') {
        // Kết quả TOÀN TRƯỜNG của tuần mới nhất có phiếu — cho GVCN đối chiếu
        // giữa các lớp (anh Sinh chốt 01/12/2026). Chỉ trả lớp + tổng điểm
        // trừ + vị thứ, không kèm chi tiết phiếu hay người nhập.
        const weeksWithEntries = [...new Set(db.entries.map((e) => Number(e.week)))]
          .filter((w) => Number.isInteger(w) && w > 0 && weekLocked(db, w)).sort((a, b) => a - b);
        const week = weeksWithEntries.at(-1) || 0;
        if (!week) return send(res, 200, { week: 0, locked: false, rows: [] });
        const { rows } = summaryFor(db, week);
        const out = rows.map((r) => ({ lop: r.lop, total: r.total, rank: r.rank }))
          .sort((a, b) => a.rank - b.rank || a.lop.localeCompare(b.lop));
        return send(res, 200, { week, locked: weekLocked(db, week), rows: out });
      }

      // ----- Phản ánh ẩn danh của học sinh (công khai, không đăng nhập) -----
      // Gửi qua trang /phan-anh (quét QR). Chỉ quản trị xem được ở tab
      // Phản ánh HS; học sinh tra lại bằng MÃ TRA CỨU nhận khi gửi xong.
      if (p === '/api/public/report' && req.method === 'POST') {
        const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || (req.socket && req.socket.remoteAddress) || '';
        const now = Date.now();
        const hits = (reportHits.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
        if (hits.length >= 5) return send(res, 429, { error: 'Em gửi hơi nhanh, đợi ít phút rồi gửi lại nhé.' });
        const body = await readBody(req, 9 * 1024 * 1024);
        if (body.hp) return send(res, 400, { error: 'Gửi không thành công' }); // ô bẫy spam — HS thật không nhìn thấy
        const content = String(body.content || '').trim();
        if (content.length < 5) return send(res, 400, { error: 'Em chưa ghi sự việc cần phản ánh' });
        if (content.length > 3000) return send(res, 400, { error: 'Nội dung hơi dài, em tóm tắt lại giúp thầy' });
        const truong = ['chinh', 'phan-hieu'].includes(body.truong) ? body.truong : '';
        const CATS = ['Bạo lực học đường', 'Hút thuốc', 'Trốn học, cúp tiết', 'Phá hoại tài sản', 'Quay lén, chụp lén', 'Việc khác'];
        const category = CATS.includes(body.category) ? body.category : '';
        const name = String(body.name || '').trim().slice(0, 60);
        const lop = String(body.lop || '').trim().slice(0, 20);
        const videoLink = String(body.videoLink || '').trim().slice(0, 500);
        if (videoLink && !/^https?:\/\//i.test(videoLink)) return send(res, 400, { error: 'Link video chưa đúng (phải bắt đầu bằng http)' });
        // Đính kèm: file nhỏ gửi thẳng, lưu ngay trong kho dữ liệu (tối đa
        // 3 ảnh <= 1MB + 1 video <= 4,3MB); ảnh lớn hơn đi qua kho
        // Cloudinary, web chỉ lưu link — tổng tối đa 10 ảnh.
        const media = [];
        let total = 0, nImgData = 0, nImgLink = 0, nVid = 0;
        for (const m of Array.isArray(body.media) ? body.media : []) {
          if (!m) continue;
          if (typeof m.link === 'string' && m.link) {
            if (m.kind === 'image' && /^https:\/\/res\.cloudinary\.com\//i.test(m.link)) { nImgLink++; media.push({ kind: 'image', link: m.link.slice(0, 500) }); }
            continue;
          }
          if (typeof m.data !== 'string') continue;
          const size = Math.floor(m.data.length * 3 / 4);
          if (m.kind === 'image' && ['image/jpeg', 'image/png', 'image/webp'].includes(m.mime)) {
            if (size > 1000000) return send(res, 400, { error: 'Có ảnh nặng quá 1MB, em chọn ảnh nhẹ hơn nhé' });
            nImgData++;
          } else if (m.kind === 'video' && ['video/mp4', 'video/webm', 'video/quicktime'].includes(m.mime)) {
            if (size > 4300000) return send(res, 400, { error: 'Video nặng quá 4MB — em dán link video vào ô link giúp thầy' });
            nVid++;
          } else continue;
          total += size;
          media.push({ kind: m.kind, mime: m.mime, data: m.data });
        }
        if (nImgData > 3 || nImgLink > 7 || nImgData + nImgLink > 10 || nVid > 1 || total > 6500000) return send(res, 400, { error: 'Đính kèm quá nhiều hoặc quá nặng — tối đa 10 ảnh và 1 video' });
        const reports = await loadReports();
        let code = '';
        do { code = 'PA' + String(Math.floor(100000 + Math.random() * 900000)); } while (reports.some((r) => r.code === code));
        const report = { id: crypto.randomUUID(), code, at: new Date().toISOString(), truong, name, lop, category, content, videoLink, media, status: 'new', reply: '', replyAt: null };
        await upsertReport(report);
        hits.push(now); reportHits.set(ip, hits);
        return send(res, 200, { ok: true, code });
      }
      if (p === '/api/public/report-status' && req.method === 'GET') {
        // Mã ghi liền không gạch (PA123456) cho dễ nhập; khi tra vẫn chấp
        // nhận cả cách gõ có gạch/khoảng trắng để mã cũ còn dùng được.
        const norm = (s) => String(s || '').replace(/[\s-]/g, '').toUpperCase();
        const code = norm(url.searchParams.get('code'));
        const r = (await loadReports()).find((x) => norm(x.code) === code);
        if (!r) return send(res, 200, { found: false });
        return send(res, 200, { found: true, at: r.at, category: r.category, truong: r.truong, content: r.content, status: r.status, reply: r.reply, replyAt: r.replyAt });
      }

      // ----- Điểm danh ngoại khóa (18/12/2026): quản trị tạo tên hoạt
      // động + chọn tuần lưu lỗi; ai vào trang tra cứu cũng điểm danh
      // được, vắng p -2 / kp -5 như bình thường, lưu tuần nào trừ tuần đó.
      if (p === '/api/public/activities' && req.method === 'GET') {
        return send(res, 200, { activities: (db.activities || []).slice().reverse(), classes: (db.classes || []).map((c) => c.lop), siSo: Object.fromEntries((db.classes || []).map((c) => [c.lop, c.siSo || null])) });
      }
      if (p === '/api/public/activities/attendance' && req.method === 'POST') {
        const body = await readBody(req);
        const act = (db.activities || []).find((a) => a.id === body.activityId);
        if (!act) return send(res, 400, { error: 'Chưa chọn hoạt động' });
        if (act.closed) return send(res, 400, { error: 'Hoạt động này đã khoá điểm danh' });
        const lop = String(body.lop || '');
        if (!weekClasses(db, act.week).some((c) => c.lop === lop)) return send(res, 400, { error: 'Lớp không có trong danh sách' });
        const pCount = Math.max(0, Math.min(60, parseInt(body.p, 10) || 0));
        const kpCount = Math.max(0, Math.min(60, parseInt(body.kp, 10) || 0));
        if (latestLockedWeek(db) > act.week) return send(res, 400, { error: `Hoạt động này đã đóng điểm danh vì đã qua tuần ${act.week}` });
        const namesP = String(body.namesP || '').slice(0, 500).trim();
        const namesKp = String(body.namesKp || '').slice(0, 500).trim();
        act.doneClasses = act.doneClasses || [];
        act.records = act.records || {};
        ensureWeekSnapshot(db, act.week);
        const oldIds = db.entries.filter((e) => e.activityId === act.id && e.lop === lop).map((e) => e.id);
        db.entries = db.entries.filter((e) => !oldIds.includes(e.id));
        const made = [];
        for (const [vid, qty, names] of [['vang-co-phep', pCount, namesP], ['vang-khong-phep', kpCount, namesKp]]) {
          if (!qty) continue;
          const check = core.validateEntryInput({ week: act.week, lop, violationId: vid, source: 'TNXK', qty, students: [], note: names ? `${names}: ${act.name}` : act.name }, db.violations);
          if (!check.ok) return send(res, 400, { error: check.errors.join('; ') });
          const entry = { ...check.entry, students: names.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean), id: newId(), activityId: act.id, createdBy: 'ngoai-khoa', createdByName: 'Điểm danh ngoại khóa', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
          db.entries.push(entry); made.push(entry);
        }
        if (!act.doneClasses.includes(lop)) act.doneClasses.push(lop);
        act.records[lop] = { p: pCount, kp: kpCount, namesP, namesKp, at: new Date().toISOString() };
        await saveDB(db);
        for (const id of oldIds) await deleteEntryById(id);
        for (const e of made) await addEntry(e);
        return send(res, 200, { ok: true, week: act.week, lop });
      }
      if (p === '/api/admin/activities' && req.method === 'POST') {
        const meAct = await currentUser(req, db);
        if (!meAct || meAct.role !== 'admin') return send(res, 403, { error: 'Chỉ quản trị' });
        const body = await readBody(req);
        const name = String(body.name || '').trim().slice(0, 120);
        const week = parseInt(body.week, 10);
        if (!name || !(week >= 1 && week <= 60)) return send(res, 400, { error: 'Nhập tên hoạt động và tuần lưu lỗi' });
        db.activities = db.activities || [];
        const act = { id: newId(), name, week, at: new Date().toISOString() };
        db.activities.push(act);
        await saveDB(db);
        return send(res, 200, { ok: true, activity: act });
      }
      const actRecMatch = p.match(/^\/api\/admin\/activities\/([0-9a-f-]+)\/records\/([0-9A-Za-z]+)$/i);
      if (actRecMatch && req.method === 'DELETE') {
        const meAct3 = await currentUser(req, db);
        if (!meAct3 || meAct3.role !== 'admin') return send(res, 403, { error: 'Chỉ quản trị' });
        const act = (db.activities || []).find((a) => a.id === actRecMatch[1]);
        if (!act) return send(res, 404, { error: 'Không tìm thấy hoạt động' });
        const lop = actRecMatch[2];
        const oldIds = db.entries.filter((e) => e.activityId === act.id && e.lop === lop).map((e) => e.id);
        db.entries = db.entries.filter((e) => !oldIds.includes(e.id));
        act.doneClasses = (act.doneClasses || []).filter((c) => c !== lop);
        if (act.records) delete act.records[lop];
        await saveDB(db);
        for (const id of oldIds) await deleteEntryById(id);
        return send(res, 200, { ok: true });
      }
      const actLockMatch = p.match(/^\/api\/admin\/activities\/([0-9a-f-]+)\/lock$/i);
      if (actLockMatch && req.method === 'POST') {
        const meAct4 = await currentUser(req, db);
        if (!meAct4 || meAct4.role !== 'admin') return send(res, 403, { error: 'Chỉ quản trị' });
        const act = (db.activities || []).find((a) => a.id === actLockMatch[1]);
        if (!act) return send(res, 404, { error: 'Không tìm thấy hoạt động' });
        const body = await readBody(req);
        act.closed = !!(body && body.closed);
        await saveDB(db);
        return send(res, 200, { ok: true, closed: act.closed });
      }
      const actMatch = p.match(/^\/api\/admin\/activities\/([0-9a-f-]+)$/i);
      if (actMatch && req.method === 'DELETE') {
        const meAct2 = await currentUser(req, db);
        if (!meAct2 || meAct2.role !== 'admin') return send(res, 403, { error: 'Chỉ quản trị' });
        db.activities = (db.activities || []).filter((a) => a.id !== actMatch[1]);
        await saveDB(db);
        return send(res, 200, { ok: true });
      }

      // ----- Ôn thi TN: điểm danh CÔNG KHAI cho GV dạy (không mật khẩu,
      // như trang tra cứu GVCN — bạn chốt 10/12/2026) -----
      if (p === '/api/public/onthi/subjects' && req.method === 'GET') {
        const students = await loadOnthiStudents();
        const bySubject = {};
        for (const s of students) for (const x of s.subjects || []) {
          if (!x || !x.subject) continue;
          const e = bySubject[x.subject] || (bySubject[x.subject] = { count: 0, groups: {} });
          e.count++;
          e.groups[x.group || x.subject] = (e.groups[x.group || x.subject] || 0) + 1;
        }
        return send(res, 200, {
          subjects: ONTHI_SUBJECTS.filter((m) => bySubject[m]).map((m) => ({
            subject: m, count: bySubject[m].count,
            groups: Object.entries(bySubject[m].groups).sort((a, b) => a[0].localeCompare(b[0], 'vi'))
              .map(([group, count]) => ({ group, count })),
          })),
        });
      }
      if (p === '/api/public/onthi/roster' && req.method === 'GET') {
        const subject = String(url.searchParams.get('subject') || '');
        const group = String(url.searchParams.get('group') || '');
        if (!ONTHI_SUBJECTS.includes(subject)) return send(res, 400, { error: 'Môn không hợp lệ' });
        const students = (await loadOnthiStudents())
          .filter((s) => onthiHasSubject(s, subject, group))
          .map((s) => ({ id: s.id, name: s.name, lop: s.lop, flagged: !!s.flagQuit }));
        return send(res, 200, { students });
      }
      if (p === '/api/public/onthi/attendance' && req.method === 'GET') {
        const date = String(url.searchParams.get('date') || '');
        const subject = String(url.searchParams.get('subject') || '');
        const group = String(url.searchParams.get('group') || '') || subject;
        const buoi = String(url.searchParams.get('buoi') || '');
        const att = await loadOnthiAttendance();
        const rec = att[`${date}|${subject}|${group}|${buoi}`];
        return send(res, 200, { absent: onthiAbsentList(rec), savedAt: rec ? rec.at : null });
      }
      if (p === '/api/public/onthi/attendance' && req.method === 'POST') {
        const body = await readBody(req, 1024 * 1024);
        const date = String(body.date || '');
        const subject = String(body.subject || '');
        const group = String(body.group || '').trim() || subject;
        const buoi = String(body.buoi || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return send(res, 400, { error: 'Ngày chưa đúng' });
        if (!ONTHI_SUBJECTS.includes(subject)) return send(res, 400, { error: 'Môn không hợp lệ' });
        if (!ONTHI_BUOI.includes(buoi)) return send(res, 400, { error: 'Buổi chưa đúng (Sáng hoặc Chiều)' });
        const rosterIds = new Set((await loadOnthiStudents())
          .filter((s) => onthiHasSubject(s, subject, group)).map((s) => s.id));
        const raw = Array.isArray(body.absent) ? body.absent
          : (Array.isArray(body.absentIds) ? body.absentIds.map((id) => ({ id, loai: 'KP', lyDo: '' })) : []);
        const seenIds = new Set();
        const absent = [];
        for (const a of raw) {
          const id = String((a && a.id) || '');
          if (!rosterIds.has(id) || seenIds.has(id)) continue;
          seenIds.add(id);
          absent.push({
            id,
            loai: a.loai === 'P' ? 'P' : 'KP',
            lyDo: String(a.lyDo || '').trim().slice(0, 200),
          });
        }
        await saveOnthiSession({ date, subject, group, buoi, absent, at: new Date().toISOString() });
        return send(res, 200, { ok: true, count: absent.length });
      }
      if (p === '/api/public/onthi/flag-quit' && req.method === 'POST') {
        // GV báo một HS đã nghỉ học: chỉ GẮN CỜ, quản trị xem cờ rồi tự
        // xoá khỏi danh sách (bạn chốt 10/12/2026) — GV không xoá trực tiếp.
        const body = await readBody(req, 64 * 1024);
        const students = await loadOnthiStudents();
        const s = students.find((x) => x.id === String(body.studentId || ''));
        if (!s) return send(res, 404, { error: 'Không thấy học sinh này' });
        const subject = String(body.subject || '');
        if (subject && !(s.subjects || []).some((x) => x.subject === subject)) {
          return send(res, 400, { error: 'Học sinh này không ôn môn đó' });
        }
        s.flagQuit = { at: new Date().toISOString(), subject: subject || null };
        await upsertOnthiStudent(s);
        return send(res, 200, { ok: true });
      }
      if (p === '/api/public/onthi/class-absences' && req.method === 'GET') {
        // Cho GVCN xem ở /tra-cuu: HS của lớp mình vắng buổi ôn nào trong
        // ĐÚNG TUẦN đang xem (bạn chốt 10/12/2026 — không phải 30 ngày).
        const lop = String(url.searchParams.get('lop') || '');
        let week = parseInt(url.searchParams.get('week'), 10);
        if (!Number.isInteger(week) || week < 1 || week > 60) {
          const today = new Date().toISOString().slice(0, 10);
          week = Math.max(1, Math.floor((Date.parse(today) - Date.parse(ONTHI_WEEK1_MONDAY)) / (7 * 24 * 3600 * 1000)) + 1);
        }
        const { from, to } = onthiWeekRange(week);
        const students = await loadOnthiStudents();
        const byId = new Map(students.map((s) => [s.id, s]));
        const att = await loadOnthiAttendance();
        const out = [];
        for (const rec of Object.values(att)) {
          if (!rec || rec.date < from || rec.date > to) continue;
          const items = onthiAbsentList(rec)
            .map((a) => ({ s: byId.get(a.id), loai: a.loai, lyDo: a.lyDo }))
            .filter((x) => x.s && x.s.lop === lop)
            .map((x) => ({ name: x.s.name, loai: x.loai, lyDo: x.lyDo }));
          if (items.length) out.push({ date: rec.date, buoi: rec.buoi, subject: rec.subject, group: rec.group || rec.subject, items });
        }
        out.sort((a, b) => a.date.localeCompare(b.date) || String(a.buoi).localeCompare(String(b.buoi)));
        return send(res, 200, { week, from, to, absences: out });
      }

      const me = await currentUser(req, db);
      if (!me) return send(res, 401, { error: 'Chưa đăng nhập' });
      const isAdmin = me.role === 'admin';
      // Tài khoản quản lý riêng từng tab (hiệu phó: Ôn thi TN + Phản ánh HS;
      // bí thư: Phản ánh HS — bạn chốt 10–11/12/2026): đủ quyền như quản trị
      // NHƯNG chỉ trong tab được cấp — mọi endpoint khác chặn ở máy chủ.
      const myPerms = me.perms || [];
      const isManager = me.role === 'onthi' || me.role === 'manager';
      if (isManager
        && p !== '/api/me' && p !== '/api/bootstrap' && p !== '/api/logout'
        && !(myPerms.includes('onthi') && p.startsWith('/api/admin/onthi/'))
        && !(myPerms.includes('reports') && (p === '/api/admin/reports' || p.startsWith('/api/admin/reports/')))) {
        return send(res, 403, { error: 'Tài khoản này chỉ quản lý tab được cấp quyền' });
      }

      // GVCN chỉ dùng trang tra cứu: chặn mọi endpoint quản trị/nhập liệu.
      if (me.role === 'gvcn' && p !== '/api/me' && p !== '/api/bootstrap' && p !== '/api/logout' && p !== '/api/change-password') {
        return send(res, 403, { error: 'Tài khoản GVCN chỉ xem tra cứu lớp mình' });
      }
      if (p === '/api/me' && req.method === 'GET') return send(res, 200, { user: me });
      if (p === '/api/bootstrap' && req.method === 'GET') {
        if (me.role === 'gvcn') {
          return send(res, 200, { user: me, classes: [], violations: [], weeks: {}, currentNamHoc: db.currentNamHoc || DEFAULT_NAM_HOC });
        }
        if (isManager) {
          return send(res, 200, {
            user: me,
            classes: myPerms.includes('onthi')
              ? (db.classes || []).filter((c) => String(c.lop).startsWith('12')).map((c) => ({ lop: c.lop })) : [],
            violations: [], weeks: {}, currentNamHoc: db.currentNamHoc || DEFAULT_NAM_HOC,
            onthiFlags: myPerms.includes('onthi') ? (await loadOnthiStudents()).filter((s) => s.flagQuit && !s.deleted).length : undefined,
            reportNew: myPerms.includes('reports') ? (await loadReports()).filter((r) => r.status === 'new').length : undefined,
          });
        }
        // Người dùng thường chỉ nhận lớp đang dùng của năm học hiện tại (để
        // nhập phiếu); TNXK chỉ nhận lớp thuộc KHỐI được gán; admin nhận
        // thêm toàn bộ danh sách lớp để quản lý.
        const entryClasses = (db.classes || [])
          .filter((c) => c.active !== false && c.namHoc === (db.currentNamHoc || DEFAULT_NAM_HOC))
          .filter((c) => isAdmin || canAccessClass(me, c.lop))
          .map((c) => ({ lop: c.lop, gvcn: c.gvcn, siSo: c.siSo ?? null, namHoc: c.namHoc }));
        return send(res, 200, {
          user: me, classes: entryClasses, violations: db.violations,
          weeks: db.weeks || {}, currentNamHoc: db.currentNamHoc || DEFAULT_NAM_HOC,
          allClasses: isAdmin ? db.classes : undefined,
          reportNew: isAdmin ? (await loadReports()).filter((r) => r.status === 'new').length : undefined,
          onthiFlags: isAdmin ? (await loadOnthiStudents()).filter((s) => s.flagQuit && !s.deleted).length : undefined,
          gvcnPending: isAdmin ? db.users.filter((u) => u.role === 'gvcn' && u.approved !== true).length : undefined,
          // Danh sách HS để form nhập lỗi kiểm tra trùng tên trong lớp
          // (bạn chốt 13/12/2026): TNXK chỉ nhận lớp thuộc khối mình.
          students: (db.students || [])
            .filter((s) => isAdmin || canAccessClass(me, s.lop))
            .map((s) => ({ name: s.name, lop: s.lop })),
        });
      }

      // ----- Phiếu nhập -----
      if (p === '/api/entries' && req.method === 'GET') {
        const week = Number(url.searchParams.get('week'));
        let list = db.entries.filter((e) => !week || e.week === week);
        // TNXK thấy TOÀN BỘ lỗi của các lớp thuộc khối mình phụ trách
        // (ai nhập cũng thấy) để rà soát và sửa — bạn chốt 04/12/2026;
        // trước đây mỗi TNXK chỉ thấy lỗi do chính mình nhập.
        if (me.role === 'tnxk') list = list.filter((e) => canAccessClass(me, e.lop));
        // Thứ tự hiện lỗi: THEO LỚP (10A01, 10A02, …) để dễ dò lại,
        // trong cùng lớp thì theo thời gian nhập — bạn dặn 04/12/2026
        // (trước đây sắp mới nhất lên đầu theo thời gian nhập).
        list = list.slice().sort((a, b) => String(a.lop).localeCompare(String(b.lop))
          || String(a.createdAt).localeCompare(String(b.createdAt)));
        return send(res, 200, { entries: list.map((e) => entryView(db, e)) });
      }
      // Xem lại theo lớp (bạn yêu cầu 04/12/2026): chọn một lớp là thấy
      // TOÀN BỘ lỗi của lớp đó trong tuần — ai nhập cũng thấy — kèm vắng
      // chào cờ, điểm cộng và tổng điểm trừ, để TNXK rà soát lớp mình đã
      // nhập đủ chưa. Chỉ XEM: sửa/xoá vẫn theo quyền từng dòng như cũ.
      // TNXK chỉ xem được lớp thuộc khối mình phụ trách (canAccessClass).
      if (p === '/api/class-review' && req.method === 'GET') {
        const wk = Number(url.searchParams.get('week')) || 0;
        const lop = String(url.searchParams.get('lop') || '');
        if (!db.classes.some((c) => c.lop === lop)) return send(res, 404, { error: 'Không thấy lớp này.' });
        if (!canAccessClass(me, lop)) return send(res, 403, { error: 'Lớp này không thuộc khối bạn phụ trách.' });
        const entries = db.entries.filter((e) => e.week === wk && e.lop === lop)
          .slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
          .map((e) => entryView(db, e));
        const bonus = (db.bonus || []).filter((b) => Number(b.week) === wk && b.lop === lop)
          .slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
        const attendance = (db.attendance || {})[`${wk}|${lop}`] || null;
        const row = summaryFor(db, wk).rows.find((r) => r.lop === lop) || null;
        return send(res, 200, {
          week: wk, lop, locked: weekLocked(db, wk), entries, bonus, attendance,
          vangChaoCo: row ? row.vangChaoCo : '', total: row ? row.total : 0,
          bonusPoints: row ? (row.bonusPoints || 0) : 0,
        });
      }
      if (p === '/api/entries' && req.method === 'POST') {
        if (!['tnxk', 'admin'].includes(me.role)) return send(res, 403, { error: 'Vai trò của bạn không được nhập phiếu' });
        const body = await readBody(req);
        // TNXK nhập được cả hai nguồn TNXK và SĐB, nhưng chỉ trong khối được gán
        if (!isAdmin && !canAccessClass(me, body.lop)) {
          return send(res, 403, { error: `Lớp ${body.lop || '?'} không thuộc khối bạn phụ trách (${(me.khoi || []).join(', ') || 'chưa được gán khối'})` });
        }
        if (!isAdmin && !tnxkCanEditWeek(db, body.week)) return send(res, 403, { error: lockedDenyMsg(db, body.week) });
        if (!weekClasses(db, body.week).some((c) => c.lop === body.lop)) return send(res, 400, { error: 'Lớp không có trong danh sách của tuần này' });
        const check = core.validateEntryInput(body, db.violations);
        if (!check.ok) return send(res, 400, { error: check.errors.join('; ') });
        if (!isAdmin && !canUseSource(me, check.entry.source)) {
          return send(res, 403, { error: `Bạn không được cấp quyền nhập nguồn ${check.entry.source === 'SDB' ? 'SĐB' : 'TNXK'}` });
        }
        ensureWeekSnapshot(db, body.week); // phiếu đầu tiên của tuần -> chốt snapshot lớp cho tuần
        const entry = {
          ...check.entry, id: newId(),
          createdBy: me.id, createdByName: me.displayName || me.username,
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        };
        db.entries.push(entry);
        await saveDB(db); // ghi phần kho chính (snapshot tuần vừa tạo nếu có)
        await addEntry(entry); // ghi đúng MỘT phiếu vào kho phiếu (HSET 1 field / ghi riêng file phiếu)
        return send(res, 200, { ok: true, entry: entryView(db, entry) });
      }
      const entryMatch = p.match(/^\/api\/entries\/([0-9a-f-]+)$/i);
      if (entryMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
        const idx = db.entries.findIndex((e) => e.id === entryMatch[1]);
        if (idx < 0) return send(res, 404, { error: 'Không tìm thấy phiếu' });
        const entry = db.entries[idx];
        // TNXK sửa/xoá được MỌI phiếu của lớp thuộc khối mình (ai nhập
        // cũng sửa được) — bạn chốt 04/12/2026; vẫn giữ chặn nguồn
        // không được cấp và chặn tuần khóa cũ (tnxkCanEditWeek).
        if (!isAdmin && !canUseSource(me, entry.source)) return send(res, 403, { error: 'Bạn không được cấp quyền với nguồn của phiếu này' });
        if (!isAdmin && !canAccessClass(me, entry.lop)) return send(res, 403, { error: 'Lớp này không thuộc khối bạn phụ trách' });
        if (!isAdmin && !tnxkCanEditWeek(db, entry.week)) return send(res, 403, { error: lockedDenyMsg(db, entry.week) });
        if (req.method === 'DELETE') {
          db.entries.splice(idx, 1);
          await deleteEntryById(entry.id); // xóa đúng field/phần tử của phiếu này ở kho phiếu
          return send(res, 200, { ok: true });
        }
        const body = await readBody(req);
        const merged = { ...entry, ...body, week: entry.week, source: entry.source };
        if (!isAdmin && !canAccessClass(me, merged.lop)) return send(res, 403, { error: 'Không được chuyển phiếu sang lớp ngoài khối phụ trách' });
        const check = core.validateEntryInput(merged, db.violations);
        if (!check.ok) return send(res, 400, { error: check.errors.join('; ') });
        Object.assign(entry, check.entry, { updatedAt: new Date().toISOString() });
        await updateEntry(entry); // ghi lại đúng phiếu này ở kho phiếu
        return send(res, 200, { ok: true, entry: entryView(db, entry) });
      }

      // ----- Vắng chào cờ (cột D) -----
      if (p === '/api/attendance' && req.method === 'PUT') {
        if (!['admin', 'tnxk'].includes(me.role)) return send(res, 403, { error: 'Chỉ TNXK hoặc quản trị nhập vắng chào cờ' });
        const body = await readBody(req);
        if (!isAdmin && !canAccessClass(me, body.lop)) return send(res, 403, { error: 'Lớp không thuộc khối bạn phụ trách' });
        const week = Number(body.week);
        if (!isAdmin && !tnxkCanEditWeek(db, week)) return send(res, 403, { error: lockedDenyMsg(db, week) });
        const pCount = Math.max(0, Number(body.p) || 0);
        const kpCount = Math.max(0, Number(body.kp) || 0);
        ensureWeekSnapshot(db, week);
        db.attendance = db.attendance || {};
        db.attendance[`${week}|${body.lop}`] = { p: pCount, kp: kpCount, by: me.id, at: new Date().toISOString() };
        await saveDB(db);
        return send(res, 200, { ok: true });
      }
      if (p === '/api/attendance' && req.method === 'GET') {
        const week = Number(url.searchParams.get('week'));
        const all = weekAttendance(db, week);
        const attendance = isAdmin ? all
          : Object.fromEntries(Object.entries(all).filter(([lop]) => canAccessClass(me, lop)));
        return send(res, 200, { attendance });
      }

      // ----- Tổng hợp + chi tiết theo lớp -----
      if (p === '/api/summary' && req.method === 'GET') {
        if (!isAdmin) return send(res, 403, { error: 'Chỉ quản trị xem được bảng tổng hợp toàn trường' });
        const week = Number(url.searchParams.get('week')) || 0;
        const { rows, muc8Points } = summaryFor(db, week);
        return send(res, 200, { week, locked: weekLocked(db, week), muc8Points, rows });
      }
      if (p === '/api/cumulative' && req.method === 'GET') {
        if (!isAdmin) return send(res, 403, { error: 'Chỉ quản trị xem được bảng tổng điểm toàn trường' });
        const all = weeksWithData(db);
        const upto = Number(url.searchParams.get('upto')) || all.at(-1) || 0;
        const { weeks, rows } = cumulativeFor(db, upto);
        return send(res, 200, { upto, weeks: all, rows });
      }
      if (p === '/api/frequent-violators' && req.method === 'GET') {
        if (!isAdmin) return send(res, 403, { error: 'Chỉ quản trị xem được danh sách học sinh vi phạm thường xuyên' });
        const upto = Number(url.searchParams.get('upto')) || weeksWithData(db).at(-1) || 0;
        const min = Math.max(1, Number(url.searchParams.get('min')) || 3);
        return send(res, 200, { upto, min, rows: frequentViolators(db, upto, min) });
      }

      // ----- Điểm cộng phong trào: nhập ngay trong form Nhập lỗi, TNXK
      // nhập cho lớp thuộc khối mình (tuần chưa khóa), admin nhập tự do. -----
      if (p === '/api/bonus' && req.method === 'GET') {
        const week = Number(url.searchParams.get('week')) || 0;
        const items = (db.bonus || []).filter((b) => Number(b.week) === week)
          .filter((b) => isAdmin || canAccessClass(me, b.lop))
          .slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
        return send(res, 200, { week, items });
      }
      if (p === '/api/bonus' && req.method === 'POST') {
        const body = await readBody(req);
        const week = Number(body.week) || 0;
        const lop = String(body.lop || '').trim();
        const points = Number(body.points);
        const reason = String(body.reason || '').trim();
        if (!week) return send(res, 400, { error: 'Chưa chọn tuần' });
        if (!(db.classes || []).some((c) => c.lop === lop)) return send(res, 400, { error: 'Lớp không hợp lệ' });
        if (!Number.isInteger(points) || points <= 0 || points > 1000) return send(res, 400, { error: 'Điểm cộng phải là số nguyên dương (tối đa 1000)' });
        if (!reason || reason.length > 200) return send(res, 400, { error: 'Cần ghi phong trào / lý do cộng điểm' });
        if (!isAdmin && !canAccessClass(me, lop)) return send(res, 403, { error: 'Lớp không thuộc khối bạn phụ trách' });
        if (!isAdmin && !tnxkCanEditWeek(db, week)) return send(res, 403, { error: lockedDenyMsg(db, week) });
        const item = {
          id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
          week, lop, points, reason,
          createdBy: me.id, createdByName: me.displayName || me.username, createdAt: new Date().toISOString(),
        };
        db.bonus.push(item);
        await saveDB(db);
        return send(res, 201, { ok: true, item });
      }
      if (p.startsWith('/api/bonus/') && req.method === 'DELETE') {
        const id = decodeURIComponent(p.slice('/api/bonus/'.length));
        const item = (db.bonus || []).find((b) => b.id === id);
        if (!item) return send(res, 404, { error: 'Không thấy mục điểm cộng này' });
        if (!isAdmin && !canAccessClass(me, item.lop)) return send(res, 403, { error: 'Lớp không thuộc khối bạn phụ trách' });
        if (!isAdmin && !tnxkCanEditWeek(db, item.week)) return send(res, 403, { error: lockedDenyMsg(db, item.week) });
        db.bonus = db.bonus.filter((b) => b.id !== id);
        await saveDB(db);
        return send(res, 200, { ok: true });
      }
      // ----- Nhập từ Zalo: AI tách tin nhắn/ảnh vào HÀNG CHỜ DUYỆT -----
      // Dán lúc nào cũng được; duyệt ngay hoặc để cuối tuần duyệt một lượt.
      // Dòng chờ chưa tính điểm — chỉ khi bấm Duyệt mới thành phiếu chính thức.
      if (p === '/api/ai/parse' && req.method === 'POST') {
        if (!['tnxk', 'admin'].includes(me.role)) return send(res, 403, { error: 'Vai trò của bạn không được nhập lỗi' });
        const body = await readBody(req, 15 * 1024 * 1024);
        const week = Number(body.week) || 0;
        if (!week) return send(res, 400, { error: 'Chưa chọn tuần' });
        if (!isAdmin && !tnxkCanEditWeek(db, week)) return send(res, 403, { error: lockedDenyMsg(db, week) });
        const text = String(body.text || '');
        const images = [];
        for (const s of (Array.isArray(body.images) ? body.images.slice(0, 6) : [])) {
          const m = String(s).match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/s);
          if (m) images.push({ mime: m[1], data: m[2] });
        }
        if (!text.trim() && !images.length) return send(res, 400, { error: 'Chưa dán tin nhắn và chưa chọn ảnh nào' });
        if (!aiParse.configured) {
          return send(res, 501, { error: 'Tính năng AI chưa được bật: cần thêm khóa GEMINI_API_KEY vào biến môi trường của web nề nếp trên Vercel (dùng chung khóa với web thi thử).', code: 'AI_NOT_CONFIGURED' });
        }
        let result;
        try {
          result = await aiParse.callGeminiParse({ classes: weekClasses(db, week), violations: db.violations, week, text, images });
        } catch (e) { return send(res, 502, { error: e.message }); }
        const { drafts, skipped } = sanitizeAiItems(db, me, week, result.items);
        if (drafts.length) { db.drafts.push(...drafts); await saveDB(db); }
        return send(res, 200, { ok: true, created: drafts.map((d) => draftView(db, d)), skipped, ignored: result.ignored });
      }
      if (p === '/api/drafts' && req.method === 'GET') {
        const week = Number(url.searchParams.get('week')) || 0;
        let list = (db.drafts || []).filter((d) => !week || d.week === week);
        if (!isAdmin) list = list.filter((d) => canAccessClass(me, d.lop));
        list = list.slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
        return send(res, 200, { drafts: list.map((d) => draftView(db, d)) });
      }
      if (p === '/api/drafts/approve-bulk' && req.method === 'POST') {
        const body = await readBody(req);
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
        const approved = [];
        const failed = [];
        const newEntries = [];
        for (const id of ids) {
          const d = (db.drafts || []).find((x) => x.id === id);
          if (!d) { failed.push({ id, error: 'Dòng chờ không còn tồn tại' }); continue; }
          const conv = draftToOfficial(db, me, d);
          if (conv.error) { failed.push({ id, error: conv.error }); continue; }
          if (conv.bonus) db.bonus.push(conv.bonus);
          if (conv.attendance) {
            db.attendance = db.attendance || {};
            db.attendance[`${conv.attendance.week}|${conv.attendance.lop}`] = { p: conv.attendance.p, kp: conv.attendance.kp, by: me.id, at: new Date().toISOString() };
          }
          if (conv.entryInput) {
            ensureWeekSnapshot(db, d.week);
            newEntries.push({
              ...conv.entryInput, id: newId(),
              createdBy: me.id, createdByName: me.displayName || me.username,
              createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
            });
          }
          db.drafts = db.drafts.filter((x) => x.id !== id);
          approved.push(id);
        }
        if (approved.length) {
          for (const e of newEntries) db.entries.push(e);
          await saveDB(db);
          for (const e of newEntries) await addEntry(e);
        }
        return send(res, 200, { ok: true, approved, failed });
      }
      const draftMatch = p.match(/^\/api\/drafts\/([0-9a-f-]+)(\/approve)?$/i);
      if (draftMatch && (req.method === 'PATCH' || req.method === 'DELETE' || (req.method === 'POST' && draftMatch[2]))) {
        const d = (db.drafts || []).find((x) => x.id === draftMatch[1]);
        if (!d) return send(res, 404, { error: 'Không tìm thấy dòng chờ này' });
        if (!isAdmin && !canAccessClass(me, d.lop)) return send(res, 403, { error: 'Lớp này không thuộc khối bạn phụ trách' });
        if (req.method === 'DELETE') {
          db.drafts = db.drafts.filter((x) => x.id !== d.id);
          await saveDB(db);
          return send(res, 200, { ok: true });
        }
        if (req.method === 'POST') { // duyệt 1 dòng -> chuyển thành chính thức
          const conv = draftToOfficial(db, me, d);
          if (conv.error) return send(res, 400, { error: conv.error });
          db.drafts = db.drafts.filter((x) => x.id !== d.id);
          if (conv.bonus) {
            db.bonus.push(conv.bonus);
            await saveDB(db);
            return send(res, 200, { ok: true, bonus: conv.bonus });
          }
          if (conv.attendance) {
            db.attendance = db.attendance || {};
            db.attendance[`${conv.attendance.week}|${conv.attendance.lop}`] = { p: conv.attendance.p, kp: conv.attendance.kp, by: me.id, at: new Date().toISOString() };
            await saveDB(db);
            return send(res, 200, { ok: true, attendance: conv.attendance });
          }
          ensureWeekSnapshot(db, d.week);
          const entry = {
            ...conv.entryInput, id: newId(),
            createdBy: me.id, createdByName: me.displayName || me.username,
            createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
          };
          db.entries.push(entry);
          await saveDB(db);
          await addEntry(entry);
          return send(res, 200, { ok: true, entry: entryView(db, entry) });
        }
        // PATCH: sửa dòng chờ trước khi duyệt
        const body = await readBody(req);
        if (body.lop !== undefined) {
          const lop = String(body.lop || '').trim();
          if (!weekClasses(db, d.week).some((c) => c.lop === lop)) return send(res, 400, { error: 'Lớp không có trong danh sách của tuần này' });
          if (!isAdmin && !canAccessClass(me, lop)) return send(res, 403, { error: 'Không được chuyển sang lớp ngoài khối phụ trách' });
          d.lop = lop;
        }
        if (d.kind === 'bonus') {
          if (body.points !== undefined) d.points = Math.round(Number(body.points)) || d.points;
          if (body.note !== undefined) d.note = String(body.note || '').trim().slice(0, 300);
        } else if (d.kind === 'attendance') {
          if (body.p !== undefined) d.p = Math.max(0, Math.min(70, Math.round(Number(body.p)) || 0));
          if (body.kp !== undefined) d.kp = Math.max(0, Math.min(70, Math.round(Number(body.kp)) || 0));
          if (body.note !== undefined) d.note = String(body.note || '').trim().slice(0, 300);
        } else {
          if (body.violationId !== undefined) {
            const v = db.violations.find((x) => x.id === body.violationId);
            if (!v) return send(res, 400, { error: 'Lỗi không hợp lệ' });
            d.violationId = v.id;
            if (v.source !== 'BOTH') d.source = v.source;
          }
          if (body.source !== undefined && ['TNXK', 'SDB'].includes(body.source)) d.source = body.source;
          if (body.students !== undefined) {
            d.students = (Array.isArray(body.students) ? body.students : []).map((s) => String(s || '').trim()).filter(Boolean);
          }
          if (body.qty !== undefined) d.qty = Math.max(1, Math.round(Number(body.qty)) || 1);
          if (body.manualPoints !== undefined) d.manualPoints = body.manualPoints === '' || body.manualPoints == null ? null : Number(body.manualPoints);
          if (body.note !== undefined) d.note = String(body.note || '').trim().slice(0, 300);
          const v = db.violations.find((x) => x.id === d.violationId);
          if (v && v.per === 'student' && d.students.length) d.qty = d.students.length;
        }
        if (body.unsure !== undefined) d.unsure = Boolean(body.unsure);
        await saveDB(db);
        return send(res, 200, { ok: true, draft: draftView(db, d) });
      }

      if (p === '/api/class-detail' && req.method === 'GET') {
        // Chi tiết theo lớp trong trang quản trị: chỉ admin. GVCN dùng
        // trang tra cứu công khai /tra-cuu.
        if (!isAdmin) return send(res, 403, { error: 'Chỉ quản trị xem được chi tiết lớp ở trang này' });
        const week = Number(url.searchParams.get('week')) || 0;
        const lop = String(url.searchParams.get('lop') || '');
        const { rows } = summaryFor(db, week);
        const row = rows.find((r) => r.lop === lop);
        if (!row) return send(res, 404, { error: 'Không thấy lớp' });
        const entries = db.entries.filter((e) => e.week === week && e.lop === lop)
          .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
          .map((e) => entryView(db, e));
        return send(res, 200, { week, row, entries });
      }

      // ----- Xuất Excel (admin) -----
      if (p === '/api/export' && req.method === 'GET') {
        if (!isAdmin) return send(res, 403, { error: 'Chỉ quản trị xuất được Excel' });
        const week = Number(url.searchParams.get('week')) || 0;
        const buf = await exportFull(db, week);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="TONG_HOP_THI_DUA_TUAN_${week}.xlsx"`,
          'Content-Length': buf.length,
        });
        return res.end(buf);
      }
      if (p === '/api/export-cumulative' && req.method === 'GET') {
        if (!isAdmin) return send(res, 403, { error: 'Chỉ quản trị xuất được Excel' });
        const week = Number(url.searchParams.get('week')) || 0;
        const buf = await exportCumulative(db, week);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="TONG_DIEM_DEN_TUAN_${week}.xlsx"`,
          'Content-Length': buf.length,
        });
        return res.end(buf);
      }
      if (p === '/api/export-violators' && req.method === 'GET') {
        if (!isAdmin) return send(res, 403, { error: 'Chỉ quản trị xuất được Excel' });
        const week = Number(url.searchParams.get('week')) || weeksWithData(db).at(-1) || 0;
        const min = Math.max(1, Number(url.searchParams.get('min')) || 3);
        const buf = await exportViolators(db, week, min);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="HS_VI_PHAM_NHIEU_LAN_DEN_TUAN_${week}.xlsx"`,
          'Content-Length': buf.length,
        });
        return res.end(buf);
      }
      if (p === '/api/export-short' && req.method === 'GET') {
        if (!isAdmin) return send(res, 403, { error: 'Chỉ quản trị xuất được Excel' });
        const week = Number(url.searchParams.get('week')) || 0;
        const buf = await exportShort(db, week);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="TONG_DIEM_TUAN_${week}.xlsx"`,
          'Content-Length': buf.length,
        });
        return res.end(buf);
      }

      // ----- Quản trị -----
      if (p.startsWith('/api/admin/')) {
        if (!isAdmin && !isManager) {
          return send(res, 403, { error: 'Chỉ quản trị' });
        }

        // ----- Đánh giá và tổng hợp: CHỈ quản trị (manager đã bị chặn ở
        // cổng perms phía trên, TNXK/GVCN cũng không vào được) -----
        if (p.startsWith('/api/admin/evaluation')) {
          if (!isAdmin) return send(res, 403, { error: 'Chỉ quản trị xem được tab Đánh giá và tổng hợp' });
          if (p === '/api/admin/evaluation' && req.method === 'GET') {
            return send(res, 200, evaluationFor(db, Number(url.searchParams.get('week')) || null));
          }
          if (p === '/api/admin/evaluation/export' && req.method === 'GET') {
            const week = Number(url.searchParams.get('week')) || null;
            const buf = await exportEvaluation(db, week);
            const evWeek = evaluationFor(db, week).selectedWeek;
            res.writeHead(200, {
              'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              'Content-Disposition': `attachment; filename="DANH_GIA_TONG_HOP_TUAN_${evWeek ?? ''}.xlsx"`,
              'Content-Length': buf.length,
            });
            return res.end(buf);
          }
          if (p === '/api/admin/evaluation/status' && req.method === 'POST') {
            const body = await readBody(req);
            const lop = String(body.lop || '').trim();
            const name = String(body.name || '').trim();
            const status = String(body.status || '');
            if (!lop || !name) return send(res, 400, { error: 'Thiếu lớp hoặc tên học sinh' });
            if (!EVAL_STATUSES.includes(status)) return send(res, 400, { error: 'Trạng thái không hợp lệ' });
            db.evaluationSupport = db.evaluationSupport || {};
            const key = evalStudentKey(lop, name);
            db.evaluationSupport[key] = { ...(db.evaluationSupport[key] || {}), status, updatedAt: new Date().toISOString() };
            await saveDB(db);
            return send(res, 200, { ok: true, status });
          }
          if (p === '/api/admin/evaluation/ai' && req.method === 'POST') {
            const body = await readBody(req);
            const lop = String(body.lop || '').trim();
            const name = String(body.name || '').trim();
            if (!lop || !name) return send(res, 400, { error: 'Thiếu lớp hoặc tên học sinh' });
            if (!aiParse.configured) return send(res, 501, { error: 'AI chưa được cấu hình (thiếu GEMINI_API_KEY)' });
            const ev = evaluationFor(db, Number(body.week) || null);
            const student = ev.students.find((r) => r.lop === lop
              && r.name.trim().toLowerCase().replace(/\s+/g, ' ') === name.toLowerCase().replace(/\s+/g, ' '));
            if (!student) return send(res, 404, { error: 'Không thấy học sinh này trong danh sách cần hỗ trợ' });
            try {
              const ai = await aiParse.callGeminiStudentAnalysis({ student });
              const saved = { ...ai, at: new Date().toISOString(), uptoWeek: ev.selectedWeek };
              db.evaluationSupport = db.evaluationSupport || {};
              const key = evalStudentKey(student.lop, student.name);
              db.evaluationSupport[key] = { ...(db.evaluationSupport[key] || {}), ai: saved, updatedAt: saved.at };
              await saveDB(db);
              return send(res, 200, { ok: true, ai: saved });
            } catch (e) {
              return send(res, 502, { error: e.message || 'AI phân tích không thành công' });
            }
          }
          return send(res, 404, { error: 'Không thấy endpoint đánh giá này' });
        }

        if (p === '/api/admin/users' && req.method === 'GET') {
          return send(res, 200, { users: db.users.map(publicUser) });
        }
        // Danh sách học sinh toàn trường (tối thiểu: họ tên + lớp) để lỗi
        // gắn đúng học sinh cho GVCN xếp hạnh kiểm (bạn chốt 13/12/2026).
        if (p === '/api/admin/students' && req.method === 'GET') {
          const byClass = {};
          for (const s of db.students || []) byClass[s.lop] = (byClass[s.lop] || 0) + 1;
          return send(res, 200, { total: (db.students || []).length, byClass });
        }
        if (p === '/api/admin/students/bulk' && req.method === 'POST') {
          const body = await readBody(req);
          const lines = String(body.text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          if (!lines.length) return send(res, 400, { error: 'Chưa dán danh sách' });
          db.students = db.students || [];
          const seen = new Set(db.students.map((s) => `${s.lop}|${s.name.toLowerCase()}`));
          let added = 0; let skipped = 0; let errors = 0;
          for (const line of lines) {
            const parts = line.split(/[;\t]/).map((s) => s.trim()).filter(Boolean);
            if (parts.length < 2) { errors++; continue; }
            const name = parts[0];
            const lopRaw = parts[1].toUpperCase().replace(/\s+/g, '');
            const m = lopRaw.match(/^(10|11|12)A(\d{1,2})$/);
            const lop = m ? `${m[1]}A${m[2].padStart(2, '0')}` : lopRaw;
            if (!(db.classes || []).some((c) => c.lop === lop)) { errors++; continue; }
            const key = `${lop}|${name.toLowerCase()}`;
            if (seen.has(key)) { skipped++; continue; }
            seen.add(key);
            db.students.push({ id: newId(), name, lop });
            added++;
          }
          await saveDB(db);
          return send(res, 200, { ok: true, added, skipped, errors, total: db.students.length });
        }
        if (p === '/api/admin/students' && req.method === 'DELETE') {
          db.students = [];
          await saveDB(db);
          return send(res, 200, { ok: true });
        }
        if (p === '/api/admin/access-log' && req.method === 'GET') {
          return send(res, 200, { log: (db.accessLog || []).slice(-300).reverse() });
        }
        if (p === '/api/admin/users' && req.method === 'POST') {
          const body = await readBody(req);
          const displayName = String(body.displayName || '').trim();
          const role = String(body.role || 'tnxk');
          if (!displayName) return send(res, 400, { error: 'Thiếu họ tên' });
          const perms = normalizePerms(body.perms !== undefined ? body.perms : (role === 'onthi' ? ['onthi'] : []));
          const finalRole = perms.length ? 'manager' : 'tnxk';
          if (role !== 'tnxk' && role !== 'onthi' && role !== 'manager' && role !== 'gvcn') return send(res, 400, { error: 'Vai trò không hợp lệ' });
          // Quản trị CẤP tài khoản GVCN theo tên + mật khẩu (bạn chốt
          // 13/12/2026) để học sinh không mạo danh đăng kí được.
          const gvcnLop = role === 'gvcn' ? String(body.lop || '').trim().toUpperCase() : null;
          if (role === 'gvcn') {
            if (!(db.classes || []).some((c) => c.lop === gvcnLop)) return send(res, 400, { error: 'Lớp chủ nhiệm không hợp lệ' });
            const dup = db.users.find((u) => u.role === 'gvcn' && u.approved === true && u.active !== false && u.lop === gvcnLop);
            if (dup) return send(res, 400, { error: `Lớp ${gvcnLop} đã có tài khoản GVCN đang hoạt động (${dup.username})` });
          }
          const khoi = finalRole === 'manager' || role === 'gvcn' ? [] : normalizeKhoi(body.khoi);
          const nguon = finalRole === 'manager' || role === 'gvcn' ? [] : (body.nguon === undefined ? ['TNXK', 'SDB'] : normalizeNguon(body.nguon));
          if (finalRole === 'tnxk' && role !== 'gvcn' && !nguon.length) return send(res, 400, { error: 'Phải chọn ít nhất một nguồn được nhập (TNXK hoặc SĐB)' });
          const password = String(body.password || '');
          if (password.length < 6) return send(res, 400, { error: 'Mật khẩu phải có ít nhất 6 ký tự' });
          let username = String(body.username || '').trim().toLowerCase() || core.slugifyName(displayName);
          const base = username;
          let n = 2;
          while (db.users.some((u) => u.username.toLowerCase() === username)) username = `${base}${n++}`;
          const user = {
            id: newId(), username, displayName, role: role === 'gvcn' ? 'gvcn' : finalRole, perms,
            lop: gvcnLop, khoi, nguon, approved: role === 'gvcn' ? true : undefined,
            passwordHash: hashPassword(password), active: true, createdAt: new Date().toISOString(),
          };
          db.users.push(user);
          await saveDB(db);
          return send(res, 200, { ok: true, user: publicUser(user) });
        }
        // Cấp hàng loạt tài khoản GVCN: mỗi dòng "Họ tên; Lớp; tên đăng
        // nhập; mật khẩu" (bạn chốt 13/12/2026 — cấp đủ 42 lớp trường chính).
        if (p === '/api/admin/gvcn-bulk' && req.method === 'POST') {
          const body = await readBody(req, 512 * 1024);
          const lines = String(body.text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          let added = 0; const skipped = [];
          for (const line of lines) {
            const parts = line.split(/[;\t]/).map((s) => s.trim());
            const [displayName, lopRaw, usernameRaw, password] = parts;
            const lop = String(lopRaw || '').toUpperCase();
            const username = String(usernameRaw || '').toLowerCase();
            if (!displayName || !username || !password || password.length < 5) { skipped.push(line); continue; }
            if (!(db.classes || []).some((c) => c.lop === lop)) { skipped.push(line); continue; }
            if (db.users.some((u) => u.username.toLowerCase() === username)) { skipped.push(line); continue; }
            if (db.users.some((u) => u.role === 'gvcn' && u.approved === true && u.active !== false && u.lop === lop)) { skipped.push(line); continue; }
            db.users.push({
              id: newId(), username, displayName, role: 'gvcn', perms: [], lop, khoi: [], nguon: [],
              approved: true, passwordHash: hashPassword(password), active: true, createdAt: new Date().toISOString(),
            });
            added++;
          }
          await saveDB(db);
          return send(res, 200, { ok: true, added, skipped });
        }
        if (p === '/api/admin/users/bulk' && req.method === 'POST') {
          const body = await readBody(req);
          const role = String(body.role || 'tnxk');
          if (role !== 'tnxk') return send(res, 400, { error: 'Chỉ còn vai trò tnxk (không còn vai sdb/gvcn riêng)' });
          const lines = String(body.text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          if (!lines.length) return send(res, 400, { error: 'Chưa dán danh sách' });
          const defaultKhoi = normalizeKhoi(body.khoi);
          const nguon = body.nguon === undefined ? ['TNXK', 'SDB'] : normalizeNguon(body.nguon);
          if (!nguon.length) return send(res, 400, { error: 'Phải chọn ít nhất một nguồn được nhập (TNXK hoặc SĐB)' });
          const created = [];
          const skipped = [];
          for (const line of lines) {
            // Mỗi dòng: "Họ tên – khối 10" (khối lấy ngay trong dòng; dòng
            // không ghi khối thì dùng khối mặc định của cả danh sách nếu có)
            const { name: displayName, khoi: lineKhoi } = parseBulkLine(line);
            if (!displayName) { skipped.push(line); continue; }
            const khoi = lineKhoi.length ? lineKhoi : defaultKhoi;
            let username = core.slugifyName(displayName);
            const base = username; let n = 2;
            while (db.users.some((u) => u.username.toLowerCase() === username)) username = `${base}${n++}`;
            const password = 'nn' + crypto.randomInt(100000, 999999);
            const user = {
              id: newId(), username, displayName, role, lop: null, khoi, nguon,
              passwordHash: hashPassword(password), active: true, createdAt: new Date().toISOString(),
            };
            db.users.push(user);
            created.push({ username, password, displayName, role, khoi, nguon });
          }
          await saveDB(db);
          return send(res, 200, { ok: true, created, skipped });
        }
        const userMatch = p.match(/^\/api\/admin\/users\/([0-9a-f-]+)$/i);
        if (userMatch && req.method === 'PATCH') {
          const body = await readBody(req);
          const user = db.users.find((u) => u.id === userMatch[1]);
          if (!user) return send(res, 404, { error: 'Không tìm thấy tài khoản' });
          if (typeof body.active === 'boolean') user.active = body.active;
          if (body.perms !== undefined) {
            user.perms = normalizePerms(body.perms);
            if (user.perms.length) user.role = 'manager';
          }
          if (body.approved !== undefined && user.role === 'gvcn') {
            if (body.approved === true) {
              const other = db.users.find((u) => u.id !== user.id && u.role === 'gvcn' && u.approved === true && u.active !== false && u.lop === user.lop);
              if (other) return send(res, 400, { error: `Lớp ${user.lop} đã có tài khoản GVCN đang hoạt động (${other.displayName} · ${other.username}). Thu hồi tài khoản cũ trước khi duyệt tài khoản này.` });
            }
            user.approved = body.approved === true;
          }
          if (body.displayName) user.displayName = String(body.displayName).trim();
          if (body.lop !== undefined) user.lop = body.lop ? String(body.lop) : null;
          if (body.khoi !== undefined) user.khoi = normalizeKhoi(body.khoi);
          if (body.nguon !== undefined) {
            const ng = normalizeNguon(body.nguon);
            if (!ng.length) return send(res, 400, { error: 'Phải chọn ít nhất một nguồn được nhập (TNXK hoặc SĐB)' });
            user.nguon = ng;
          }
          if (body.password !== undefined) {
            const password = String(body.password || '');
            if (password.length < 6) return send(res, 400, { error: 'Mật khẩu phải có ít nhất 6 ký tự' });
            user.passwordHash = hashPassword(password);
          }
          await saveDB(db);
          return send(res, 200, { ok: true, user: publicUser(user) });
        }
        if (userMatch && req.method === 'DELETE') {
          const idx = db.users.findIndex((u) => u.id === userMatch[1]);
          if (idx < 0) return send(res, 404, { error: 'Không tìm thấy tài khoản' });
          db.users.splice(idx, 1);
          await saveDB(db);
          return send(res, 200, { ok: true });
        }
        const weekMatch = p.match(/^\/api\/admin\/weeks\/(\d+)\/(lock|unlock)$/);
        if (weekMatch && req.method === 'POST') {
          db.weeks = db.weeks || {};
          db.weeks[weekMatch[1]] = { ...(db.weeks[weekMatch[1]] || {}), locked: weekMatch[2] === 'lock' };
          await saveDB(db);
          // Khoá tuần = số liệu thành chính thức: tự chụp một bản sao lưu.
          // Chụp hỏng cũng không được làm hỏng thao tác khoá.
          if (weekMatch[2] === 'lock') { try { await createSnapshot(db, `Khoá tuần ${weekMatch[1]}`); } catch { /* bỏ qua */ } }
          return send(res, 200, { ok: true, locked: weekMatch[2] === 'lock' });
        }
        if (p === '/api/admin/backup' && req.method === 'GET') {
          const payload = backupPayload(db, 'Tải về thủ công');
          payload.reports = await loadReports();
          payload.onthiStudents = await loadOnthiStudents();
          payload.onthiAttendance = await loadOnthiAttendance();
          const txt = JSON.stringify(payload, null, 2);
          const d = new Date();
          const pad = (n) => String(n).padStart(2, '0');
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': `attachment; filename="SAO_LUU_NE_NEP_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.json"`,
            'Content-Length': Buffer.byteLength(txt),
          });
          return res.end(txt);
        }
        if (p === '/api/admin/restore' && req.method === 'POST') {
          const body = await readBody(req, 25 * 1024 * 1024);
          let payload;
          try { payload = JSON.parse(Buffer.from(String(body.fileBase64 || ''), 'base64').toString('utf8')); }
          catch { return send(res, 400, { error: 'File sao lưu không đọc được (không phải JSON hợp lệ)' }); }
          try {
            const r = await applyBackup(payload);
            return send(res, 200, { ok: true, ...r });
          } catch (e) { return send(res, 400, { error: e.message }); }
        }
        if (p === '/api/admin/snapshots' && req.method === 'GET') {
          return send(res, 200, { snapshots: (await readSnapshots()).map(snapshotInfo) });
        }
        if (p === '/api/admin/snapshots' && req.method === 'POST') {
          const snap = await createSnapshot(db, 'Chụp thủ công');
          return send(res, 200, { ok: true, snapshot: snapshotInfo(snap), snapshots: (await readSnapshots()).map(snapshotInfo) });
        }
        const snapRestoreMatch = p.match(/^\/api\/admin\/snapshots\/(.+)\/restore$/);
        if (snapRestoreMatch && req.method === 'POST') {
          const at = decodeURIComponent(snapRestoreMatch[1]);
          const snap = (await readSnapshots()).find((s) => s.at === at);
          if (!snap) return send(res, 404, { error: 'Không tìm thấy bản chụp này' });
          try {
            const r = await applyBackup(snap);
            return send(res, 200, { ok: true, ...r });
          } catch (e) { return send(res, 400, { error: e.message }); }
        }
        // ----- Phản ánh ẩn danh của học sinh (khối /api/admin/* đã chặn
        // TNXK ở đầu khối — chỉ quản trị xem/xử lý được) -----
        if (p === '/api/admin/reports' && req.method === 'GET') {
          const list = (await loadReports()).map((r) => ({
            ...r,
            media: (r.media || []).map((m) => (m.link ? { kind: m.kind, link: m.link } : { kind: m.kind, mime: m.mime, size: Math.floor((m.data || '').length * 3 / 4) })),
          }));
          return send(res, 200, { reports: list });
        }
        const reportMediaMatch = p.match(/^\/api\/admin\/reports\/([0-9a-f-]+)\/media\/(\d+)$/i);
        if (reportMediaMatch && req.method === 'GET') {
          const r = (await loadReports()).find((x) => x.id === reportMediaMatch[1]);
          const m = r && (r.media || [])[Number(reportMediaMatch[2])];
          if (!m) return send(res, 404, { error: 'Không tìm thấy tệp đính kèm' });
          const buf = Buffer.from(m.data, 'base64');
          res.writeHead(200, { 'Content-Type': m.mime, 'Content-Length': buf.length, 'Cache-Control': 'private, no-store' });
          return res.end(buf);
        }
        const reportMatch = p.match(/^\/api\/admin\/reports\/([0-9a-f-]+)$/i);
        if (reportMatch && req.method === 'PATCH') {
          const body = await readBody(req);
          const r = (await loadReports()).find((x) => x.id === reportMatch[1]);
          if (!r) return send(res, 404, { error: 'Không tìm thấy phản ánh' });
          if (['new', 'processing', 'done'].includes(body.status)) r.status = body.status;
          if (typeof body.reply === 'string') { r.reply = body.reply.trim().slice(0, 2000); r.replyAt = r.reply ? new Date().toISOString() : null; }
          await upsertReport(r);
          return send(res, 200, { ok: true });
        }
        if (reportMatch && req.method === 'DELETE') {
          await deleteReportById(reportMatch[1]);
          return send(res, 200, { ok: true });
        }
        // ----- Ôn thi TN (chỉ quản trị: thêm/bớt HS, xử lý cờ báo nghỉ
        // học, xem tổng hợp vắng theo ngày) -----
        if (p === '/api/admin/onthi/subjects' && req.method === 'GET') {
          return send(res, 200, { subjects: ONTHI_SUBJECTS });
        }
        if (p === '/api/admin/onthi/students' && req.method === 'GET') {
          return send(res, 200, { students: await loadOnthiStudents() });
        }
        if (p === '/api/admin/onthi/students' && req.method === 'POST') {
          const body = await readBody(req);
          const v = sanitizeOnthiStudent(db, body);
          if (v.error) return send(res, 400, { error: v.error });
          const s = { id: crypto.randomUUID(), ...v, flagQuit: null };
          await upsertOnthiStudent(s);
          return send(res, 200, { ok: true, student: s });
        }
        if (p === '/api/admin/onthi/students/bulk' && req.method === 'POST') {
          // Nạp nhanh cả danh sách (dán từ file DS): bỏ qua dòng trùng
          // (cùng tên + lớp) và dòng lỗi, báo số lượng từng loại.
          const body = await readBody(req, 4 * 1024 * 1024);
          const rows = Array.isArray(body.students) ? body.students : [];
          const existing = await loadOnthiStudents();
          const seen = new Set(existing.map((s) => `${s.name.toLowerCase()}|${s.lop}`));
          let added = 0, skipped = 0, errors = 0;
          for (const row of rows) {
            const v = sanitizeOnthiStudent(db, row);
            if (v.error) { errors++; continue; }
            const key = `${v.name.toLowerCase()}|${v.lop}`;
            if (seen.has(key)) { skipped++; continue; }
            seen.add(key);
            await upsertOnthiStudent({ id: crypto.randomUUID(), ...v, flagQuit: null });
            added++;
          }
          return send(res, 200, { ok: true, added, skipped, errors });
        }
        if (p === '/api/admin/onthi/dedupe' && req.method === 'POST') {
          // Khử trùng danh sách ôn thi: cùng tên + lớp chỉ giữ 1 bản ghi
          // (gộp môn của các bản trùng, giữ cờ báo nghỉ học nếu có).
          const all = await loadOnthiStudents();
          const keep = new Map();
          let removed = 0;
          for (const s of all) {
            const key = `${String(s.name || '').trim().toLowerCase()}|${s.lop}`;
            const k = keep.get(key);
            if (!k) { keep.set(key, s); continue; }
            const have = new Set((k.subjects || []).map((x) => `${x.subject}|${x.group}`));
            for (const x of s.subjects || []) {
              if (!have.has(`${x.subject}|${x.group}`)) k.subjects.push(x);
            }
            if (!k.flagQuit && s.flagQuit) k.flagQuit = s.flagQuit;
            await deleteOnthiStudentById(s.id);
            removed++;
          }
          for (const k of keep.values()) await upsertOnthiStudent(k);
          return send(res, 200, { ok: true, before: all.length, after: keep.size, removed });
        }
        const onthiStudentMatch = p.match(/^\/api\/admin\/onthi\/students\/([0-9a-f-]+)$/i);
        if (onthiStudentMatch && req.method === 'PATCH') {
          const body = await readBody(req);
          const s = (await loadOnthiStudents()).find((x) => x.id === onthiStudentMatch[1]);
          if (!s) return send(res, 404, { error: 'Không thấy học sinh này' });
          if (body.clearFlag) s.flagQuit = null;
          if (body.lop) {
            const v = sanitizeOnthiStudent(db, { name: s.name, lop: body.lop, subjects: s.subjects && s.subjects.length ? s.subjects : [{ subject: ONTHI_SUBJECTS[0], group: ONTHI_SUBJECTS[0] }] });
            if (v.error) return send(res, 400, { error: v.error });
            s.lop = v.lop;
          }
          if (body.deleted) { s.deleted = true; s.deletedAt = new Date().toISOString(); }
          if (Array.isArray(body.subjects)) {
            if (!body.subjects.length) s.subjects = [];
            else {
              const v = sanitizeOnthiStudent(db, { name: s.name, lop: s.lop, subjects: body.subjects });
              if (v.error) return send(res, 400, { error: v.error });
              s.subjects = v.subjects;
            }
          }
          await upsertOnthiStudent(s);
          return send(res, 200, { ok: true, student: s });
        }
        if (onthiStudentMatch && req.method === 'DELETE') {
          await deleteOnthiStudentById(onthiStudentMatch[1]);
          return send(res, 200, { ok: true });
        }
        if (p === '/api/admin/onthi/day' && req.method === 'GET') {
          const date = String(url.searchParams.get('date') || '');
          const students = await loadOnthiStudents();
          const byId = new Map(students.map((s) => [s.id, s]));
          const att = await loadOnthiAttendance();
          const sessions = Object.values(att).filter((r) => r && r.date === date)
            .sort((a, b) => String(a.subject).localeCompare(String(b.subject)) || String(a.buoi).localeCompare(String(b.buoi)))
            .map((r) => ({
              subject: r.subject, group: r.group || r.subject, buoi: r.buoi, at: r.at,
              absent: onthiAbsentList(r)
                .map((a) => ({ s: byId.get(a.id), loai: a.loai, lyDo: a.lyDo }))
                .filter((x) => x.s)
                .map((x) => ({ name: x.s.name, lop: x.s.lop, loai: x.loai, lyDo: x.lyDo })),
            }));
          return send(res, 200, { sessions });
        }
        if (p === '/api/admin/onthi/export-students' && req.method === 'GET') {
          const buf = await exportOnthiStudents();
          res.writeHead(200, {
            'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'Content-Disposition': 'attachment; filename="DANH_SACH_HS_ON_THI_TN.xlsx"',
            'Content-Length': buf.length,
          });
          return res.end(buf);
        }
        if (p === '/api/admin/onthi/export-week' && req.method === 'GET') {
          const week = Math.max(1, Math.min(60, Number(url.searchParams.get('week')) || 0));
          if (!week) return send(res, 400, { error: 'Chưa chọn tuần' });
          const buf = await exportOnthiWeek(week);
          res.writeHead(200, {
            'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'Content-Disposition': `attachment; filename="VANG_ON_THI_TN_TUAN_${week}.xlsx"`,
            'Content-Length': buf.length,
          });
          return res.end(buf);
        }
        if (p === '/api/admin/violations' && req.method === 'PUT') {
          const body = await readBody(req);
          if (!Array.isArray(body.violations) || !body.violations.length) return send(res, 400, { error: 'Bảng lỗi không hợp lệ' });
          for (const v of body.violations) {
            if (!v.id || !v.name || !['TNXK', 'SDB', 'BOTH'].includes(v.source)) return send(res, 400, { error: `Dòng lỗi không hợp lệ: ${v.id || '?'}` });
          }
          db.violations = body.violations;
          await saveDB(db);
          return send(res, 200, { ok: true });
        }
        // ----- Nhập dữ liệu tuần từ file Excel tổng hợp (định dạng cũ) -----
        // File được tách thành phiếu bằng lib/import.js; tổng điểm từng lớp
        // lấy theo file. Tuần đã có phiếu thì từ chối để tránh nhập trùng.
        if (p === '/api/admin/import-excel' && req.method === 'POST') {
          const body = await readBody(req);
          const week = Number(body.week);
          if (!Number.isInteger(week) || week < 1 || week > 60) return send(res, 400, { error: 'Số tuần không hợp lệ' });
          if (!body.fileBase64) return send(res, 400, { error: 'Chưa chọn file Excel' });
          if (db.entries.some((e) => e.week === week)) {
            return send(res, 400, { error: `Tuần ${week} đã có phiếu trên web — muốn nhập lại phải xóa hết phiếu của tuần trước` });
          }
          const ExcelJS = require('exceljs');
          const wb = new ExcelJS.Workbook();
          try {
            await wb.xlsx.load(Buffer.from(String(body.fileBase64), 'base64'));
          } catch { return send(res, 400, { error: 'Không đọc được file Excel này' }); }
          const { rows, warnings } = await weekImport.parseWeekWorkbook(wb, { week, violations: db.violations });
          const validLops = new Set(weekClasses(db, week).map((c) => c.lop));
          ensureWeekSnapshot(db, week);
          let created = 0;
          const now = new Date().toISOString();
          for (const row of rows) {
            if (!validLops.has(row.lop)) { warnings.push(`${row.lop}: lớp không có trong danh sách tuần ${week} — bỏ qua`); continue; }
            for (const src of ['TNXK', 'SDB']) {
              for (const input of row.sources[src].entries) {
                const check = core.validateEntryInput(input, db.violations);
                if (!check.ok) { warnings.push(`${row.lop} (${src}): bỏ 1 phiếu không hợp lệ — ${check.errors.join('; ')}`); continue; }
                const entry = {
                  ...check.entry, id: newId(),
                  createdBy: me.id, createdByName: `${me.displayName || me.username} (nhập từ Excel)`,
                  createdAt: now, updatedAt: now,
                };
                db.entries.push(entry);
                await addEntry(entry);
                created++;
              }
            }
            if (row.attendance) {
              db.attendance = db.attendance || {};
              db.attendance[`${week}|${row.lop}`] = { p: row.attendance.p, kp: row.attendance.kp, by: me.id, at: now };
            }
          }
          await saveDB(db);
          const { rows: sumRows } = summaryFor(db, week);
          return send(res, 200, {
            ok: true, created, warnings,
            rows: sumRows.map((r) => ({ lop: r.lop, tnxkPoints: r.tnxkPoints, sdbPoints: r.sdbPoints, total: r.total, rank: r.rank })),
          });
        }
        // ----- Quản lý danh sách lớp (CHỈ admin — khối /api/admin/* đã
        // chặn role ở trên; tnxk/sdb gọi vào đây đều nhận 403) -----
        if (p === '/api/admin/classes' && req.method === 'POST') {
          const body = await readBody(req);
          const lop = String(body.lop || '').trim().toUpperCase();
          const namHoc = String(body.namHoc || db.currentNamHoc || DEFAULT_NAM_HOC).trim();
          if (!lop) return send(res, 400, { error: 'Thiếu tên lớp' });
          if (db.classes.some((c) => c.lop === lop && c.namHoc === namHoc)) {
            return send(res, 400, { error: `Lớp ${lop} đã có trong năm học ${namHoc}` });
          }
          const cls = {
            lop, gvcn: String(body.gvcn || '').trim(),
            siSo: body.siSo === '' || body.siSo == null ? null : Number(body.siSo),
            namHoc, active: true,
          };
          db.classes.push(cls);
          await saveDB(db);
          return send(res, 200, { ok: true, class: cls });
        }
        const classMatch = p.match(/^\/api\/admin\/classes\/(.+)$/);
        if (classMatch && req.method === 'PATCH') {
          const body = await readBody(req);
          const lopParam = decodeURIComponent(classMatch[1]);
          const namHocParam = url.searchParams.get('namHoc');
          const cls = db.classes.find((c) => c.lop === lopParam && (!namHocParam || c.namHoc === namHocParam));
          if (!cls) return send(res, 404, { error: 'Không thấy lớp' });
          if (body.gvcn !== undefined) cls.gvcn = String(body.gvcn || '').trim();
          if (body.siSo !== undefined) cls.siSo = body.siSo === '' || body.siSo === null ? null : Number(body.siSo);
          if (typeof body.active === 'boolean') cls.active = body.active; // ngừng dùng = soft-delete, không xóa cứng
          if (body.namHoc !== undefined) cls.namHoc = String(body.namHoc || '').trim() || cls.namHoc;
          if (body.newLop !== undefined) {
            // Đổi tên lớp chỉ đổi ở danh sách gốc; snapshot các tuần đã tạo
            // giữ nguyên tên cũ nên số liệu cũ không bị thay đổi.
            const newLop = String(body.newLop || '').trim().toUpperCase();
            if (!newLop) return send(res, 400, { error: 'Tên lớp mới không được trống' });
            if (db.classes.some((c) => c !== cls && c.lop === newLop && c.namHoc === cls.namHoc)) {
              return send(res, 400, { error: `Đã có lớp ${newLop} trong năm học ${cls.namHoc}` });
            }
            cls.lop = newLop;
          }
          await saveDB(db);
          return send(res, 200, { ok: true, class: cls });
        }
        if (p === '/api/admin/nam-hoc/copy' && req.method === 'POST') {
          // Tạo bộ lớp cho năm học mới bằng cách sao chép một năm học cũ
          // (dữ liệu năm cũ giữ nguyên, không bị đụng tới).
          const body = await readBody(req);
          const from = String(body.from || '').trim();
          const to = String(body.to || '').trim();
          if (!from || !to || from === to) return send(res, 400, { error: 'Cần năm học nguồn và năm học mới khác nhau' });
          if (db.classes.some((c) => c.namHoc === to)) return send(res, 400, { error: `Năm học ${to} đã có danh sách lớp` });
          const src = db.classes.filter((c) => c.namHoc === from);
          if (!src.length) return send(res, 400, { error: `Không có lớp nào của năm học ${from}` });
          for (const c of src) db.classes.push({ lop: c.lop, gvcn: c.gvcn, siSo: c.siSo ?? null, namHoc: to, active: true });
          await saveDB(db);
          return send(res, 200, { ok: true, copied: src.length });
        }
        if (p === '/api/admin/nam-hoc/current' && req.method === 'POST') {
          const body = await readBody(req);
          const namHoc = String(body.namHoc || '').trim();
          if (!namHoc) return send(res, 400, { error: 'Thiếu năm học' });
          db.currentNamHoc = namHoc;
          await saveDB(db);
          return send(res, 200, { ok: true, currentNamHoc: namHoc });
        }
        const weekCreateMatch = p.match(/^\/api\/admin\/weeks\/(\d+)\/create$/);
        if (weekCreateMatch && req.method === 'POST') {
          ensureWeekSnapshot(db, Number(weekCreateMatch[1]));
          await saveDB(db);
          return send(res, 200, { ok: true, week: db.weeks[weekCreateMatch[1]] });
        }
        return send(res, 404, { error: 'API không tồn tại' });
      }

      return send(res, 404, { error: 'API không tồn tại' });
    }

    // ----- Trang tĩnh -----
    if (p === '/' || p === '/index.html') return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
    if (p === '/tra-cuu') return serveFile(res, path.join(PUBLIC_DIR, 'tra-cuu.html'));
    if (p === '/phan-anh') return serveFile(res, path.join(PUBLIC_DIR, 'phan-anh.html'));
    if (p === '/on-thi') return serveFile(res, path.join(PUBLIC_DIR, 'on-thi.html'));
    if (p === '/ap-phich') return serveFile(res, path.join(PUBLIC_DIR, 'ap-phich.html'));
    const file = path.join(PUBLIC_DIR, path.normalize(p).replace(/^([/\\])+/, ''));
    if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, 'Forbidden', 'text/plain; charset=utf-8');
    return serveFile(res, file);
  } catch (err) {
    return send(res, 500, { error: String((err && err.message) || err) });
  }
};

module.exports = handler;
module.exports.handler = handler;
if (require.main === module) {
  http.createServer(handler).listen(PORT, () => console.log(`Web nề nếp đang chạy tại http://localhost:${PORT}`));
}
