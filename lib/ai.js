'use strict';
/*
 * AI tách lỗi từ tin nhắn Zalo / ảnh chụp (Gemini, gói miễn phí — cùng khóa
 * GEMINI_API_KEY như tính năng duyệt đề của web thi thử, nhưng đặt trong
 * biến môi trường của RIÊNG project này).
 *
 * Nguyên tắc (anh Sinh chốt ở web thi, áp dụng y hệt ở đây): AI CHỈ tách và
 * gợi ý, kết quả luôn vào HÀNG CHỜ để người duyệt mới thành phiếu chính
 * thức. AI không bao giờ tự lưu điểm.
 *
 * Chưa có GEMINI_API_KEY -> configured=false, server trả lỗi rõ ràng để
 * giao diện báo cho quản trị, các tính năng khác không bị ảnh hưởng.
 */
const GEMINI_API_KEY = String(process.env['GEMINI_API_KEY'] || '');
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const GEMINI_FALLBACK_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.6-flash'];
const GEMINI_API_BASE = (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');

const configured = Boolean(GEMINI_API_KEY);

const SYSTEM_PROMPT = `Bạn là trợ lý tách dữ liệu nề nếp học sinh Việt Nam từ tin nhắn trong nhóm Zalo của đội Thanh niên xung kích (TNXK) và/hoặc ảnh chụp (sổ ghi lỗi viết tay, ảnh chụp màn hình tin nhắn). Nhiệm vụ: đọc nội dung được gửi, tách thành từng lỗi vi phạm cụ thể để người trực duyệt lại.

QUY TẮC:
- TIÊU CHÍ TÊN LỚP (rất quan trọng): tên lớp được viết nhiều kiểu nhưng đều là MỘT lớp — "12a4", "12A4", "12a04", "12 A 4", "lớp 12a4" đều là lớp "12A04". Số thứ tự lớp luôn có 2 chữ số: "10a1" là "10A01", "11a7" là "11A07". Luôn trả về mã lớp ĐÚNG DẠNG trong DANH SÁCH LỚP, không trả về dạng viết tắt/viết thường.
- Chỉ dùng ĐÚNG mã lớp trong DANH SÁCH LỚP và ĐÚNG id lỗi trong BẢNG LỖI được cung cấp. Ghép lỗi theo Ý NGHĨA, không cần khớp chữ: tin nhắn hay viết tắt/không dấu/tiếng lóng, ví dụ "di tre", "đi muộn" -> lỗi đi trễ; "vệ sinh bẩn/dơ" -> Vệ sinh không đạt; "ko đội mũ", "mũ bảo hiểm" -> lỗi không đội mũ bảo hiểm; "cúp tiết/trốn tiết" -> cúp tiết; "đt", "điện thoại trong giờ" -> dùng điện thoại; "ko bảng tên" -> không bảng tên.
- Một tin nhắn có thể chứa NHIỀU lỗi và NHIỀU lớp: tách thành nhiều mục.
- Lỗi tính theo học sinh (per = "student"): "students" là mảng tên học sinh như trong tin (giữ nguyên cách viết, có dấu nếu tin có dấu), "qty" = số học sinh. Lỗi không theo học sinh: "students" = [], "qty" = số lần/số lượng nêu trong tin (không nêu thì 1).
- Dòng cộng điểm phong trào (có chữ "cộng", "+5 điểm", "cộng 5 cho lớp X vì ...") -> mục riêng với "bonus": true, "points" = số điểm cộng (số dương), "note" = lý do/phong trào.
- Dòng VẮNG CHÀO CỜ / sĩ số của một lớp (vd "12a4 vắng chào cờ: 2p", "10A02 vắng 2p 1kp", "11A05: 43/45, vắng 1kp", "12A01 sĩ số đủ") -> mục riêng với "attendance": true, "p" = số học sinh vắng CÓ PHÉP (chữ "p" sau số), "kp" = số học sinh vắng KHÔNG PHÉP (chữ "kp" sau số). "đủ" / "không vắng" -> p = 0, kp = 0. Nếu tin chỉ cho TỔNG số vắng mà không tách p/kp (vd "vắng 2") thì để p = tổng số đó, kp = 0, đặt "unsure": true và "reason" ghi "Tin không tách rõ vắng có phép / không phép".
- BỎ QUA (không tạo mục, chỉ đếm vào "ignored"): tin trò chuyện, hỏi đáp, nhắc lịch.
- Chỗ nào KHÔNG CHẮC (thiếu tên lớp, lỗi có thể hiểu 2 cách, tên học sinh mờ/khó đọc trong ảnh, chữ viết tay đoán mò): vẫn tạo mục với dự đoán tốt nhất nhưng đặt "unsure": true và "reason" giải thích ngắn gọn chỗ chưa chắc.
- "note": ghi thêm bối cảnh nếu tin có (vd lỗi giao thông: "không đội mũ"; vệ sinh: "khu vực cầu thang"; lỗi khác: mô tả lỗi). Không có thì để "".
- Ảnh viết tay: đọc kỹ từng dòng; tên học sinh đọc không rõ thì ghi theo phỏng đoán gần nhất và đặt unsure=true.

ĐỊNH DẠNG TRẢ VỀ — chỉ một JSON object, không kèm chữ nào khác:
{"items":[{"lop":"10A02","violationId":"di-tre","students":["Nguyễn Văn An"],"qty":1,"note":"","unsure":false,"reason":""},{"lop":"11A05","bonus":true,"points":5,"note":"Trực nhật tốt","unsure":false,"reason":""},{"lop":"12A04","attendance":true,"p":2,"kp":0,"unsure":false,"reason":""}],"ignored":0}
Mục lỗi thường KHÔNG có trường "bonus"/"points". Mục cộng điểm KHÔNG có "violationId"/"students"/"qty". Mục vắng chào cờ KHÔNG có "violationId"/"students"/"qty"/"bonus", chỉ có "attendance"/"p"/"kp".`;

function buildUserPrompt({ classes, violations, week }) {
  const classList = classes.map((c) => c.lop).join(', ');
  const violList = violations
    .map((v) => `- id "${v.id}": ${v.name} (nguồn ${v.source === 'BOTH' ? 'TNXK+SĐB' : v.source}, ${v.per === 'student' ? 'theo học sinh' : 'theo ' + v.per}, ${v.points == null ? 'điểm đặc biệt' : v.points + ' điểm'})`)
    .join('\n');
  return `TUẦN ${week}\nDANH SÁCH LỚP: ${classList}\nBẢNG LỖI:\n${violList}`;
}

async function callGeminiParse({ classes, violations, week, text, images }) {
  const parts = [{ text: buildUserPrompt({ classes, violations, week }) }];
  if (text && text.trim()) parts.push({ text: `TIN NHẮN ZALO:\n${text}` });
  for (const img of images || []) {
    parts.push({ inline_data: { mime_type: img.mime, data: img.data } });
  }
  if (parts.length < 2) throw new Error('Chưa có tin nhắn hoặc ảnh để tách');
  const candidates = [...new Set([GEMINI_MODEL, ...GEMINI_FALLBACK_MODELS])];
  let lastStatus = 0;
  let lastDetail = '';
  let lastWasFormat = false;
  // Đọc thân lỗi của Google để lấy lý do THẬT (vd "API key not valid") —
  // thân lỗi không chứa khóa, đưa vào thông báo để quản trị biết đường xử lý
  // thay vì chỉ thấy mã số chung chung (anh Sinh cần chẩn đoán tối 01/12).
  async function errDetail(res) {
    try {
      const t = await res.text();
      try { const j = JSON.parse(t); if (j && j.error && j.error.message) return String(j.error.message).slice(0, 220); } catch { /* không phải JSON */ }
      return t.slice(0, 220);
    } catch { return ''; }
  }
  for (const model of candidates) {
    let res = null;
    try {
      res = await fetch(`${GEMINI_API_BASE}/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': GEMINI_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [{ role: 'user', parts }],
          generationConfig: { maxOutputTokens: 16384, responseMimeType: 'application/json' },
        }),
        signal: AbortSignal.timeout(50000),
      });
    } catch { res = null; }
    if (!res) break; // lỗi kết nối/timeout: chuyển model kế tiếp
    if (res.status === 404) { lastStatus = 404; lastDetail = await errDetail(res); continue; }
    if ([429, 500, 503].includes(res.status)) { lastStatus = res.status; lastDetail = await errDetail(res); continue; }
    if (!res.ok) { const d = await errDetail(res); throw new Error(`AI báo lỗi (mã ${res.status})${d ? `: ${d}` : ''}`); }
    const data = await res.json().catch(() => null);
    const cand = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
    const out = cand && cand.content && Array.isArray(cand.content.parts)
      ? cand.content.parts.filter((x) => !x.thought).map((x) => x.text || '').join('') : '';
    let parsed = null;
    try { parsed = JSON.parse(out); } catch { /* thử bóc JSON trong văn bản */ 
      const m = out.match(/\{[\s\S]*\}/);
      if (m) { try { parsed = JSON.parse(m[0]); } catch { parsed = null; } }
    }
    if (!parsed || !Array.isArray(parsed.items)) { lastWasFormat = true; continue; }
    return { items: parsed.items, ignored: Number(parsed.ignored) || 0, model };
  }
  if (lastWasFormat && !lastStatus) throw new Error('AI trả về định dạng không đọc được — hãy bấm tách lại.');
  throw new Error(`AI đang bận hoặc lỗi (mã ${lastStatus || 'kết nối'})${lastDetail ? `: ${lastDetail}` : ''} — thử lại sau ít phút.`);
}



// ---------- AI phân tích học sinh hay vi phạm (tab Đánh giá và tổng hợp) ----------
// Chỉ nhận định TỪ DỮ LIỆU LỖI đã ghi: không suy đoán hoàn cảnh gia đình,
// tâm lí hay nguyên nhân ngoài dữ liệu; kết quả là gợi ý cho GVCN quyết định.
const STUDENT_SYSTEM_PROMPT = `Bạn là trợ lý nề nếp của một trường THPT Việt Nam. Bạn nhận lịch sử vi phạm đã ghi của MỘT học sinh theo tuần và đưa nhận định ngắn để giáo viên chủ nhiệm có hướng xử lý, can thiệp hỗ trợ.

QUY TẮC BẮT BUỘC:
- Chỉ nhận định từ dữ liệu lỗi được cung cấp: loại lỗi lặp lại, tuần bắt đầu, tần suất, xu hướng tăng/giảm, mức độ nặng nhẹ của lỗi.
- TUYỆT ĐỐI không suy đoán hoàn cảnh gia đình, tâm lí, sức khỏe, tính cách hay nguyên nhân ngoài dữ liệu. Không chẩn đoán. Không dùng nhãn tiêu cực về con người học sinh.
- Hướng xử lý phải cụ thể, khả thi trong trường học, theo mức độ: nhắc nhở và theo dõi; gặp riêng trao đổi; phối hợp phụ huynh; Ban nề nếp cùng can thiệp. Ưu tiên hỗ trợ, không chỉ kỷ luật.
- Viết tiếng Việt, ngắn gọn, rõ ràng cho giáo viên chủ nhiệm.

ĐỊNH DẠNG TRẢ VỀ — chỉ một JSON object, không kèm chữ nào khác:
{"priority":"theo dõi thường|cần quan tâm|cần can thiệp sớm","signs":"Dấu hiệu chính rút từ dữ liệu lỗi, 2-4 câu","actions":"Hướng xử lý gợi ý cho GVCN, 2-4 câu, nêu rõ bước đầu tiên và thời gian theo dõi lại"}`;

async function callGeminiStudentAnalysis({ student }) {
  const history = (student.weekDetails || [])
    .map((wd) => `- Tuần ${wd.week}: ${wd.names.join(', ')}`).join('\n');
  const userText = `HỌC SINH: ${student.name} — lớp ${student.lop} (GVCN: ${student.gvcn || 'chưa rõ'})\n`
    + `Tổng số lần vi phạm đã ghi: ${student.count} lần, trong các tuần: ${(student.weeks || []).join(', ')}\n`
    + `LỊCH SỬ LỖI THEO TUẦN:\n${history || '(không có chi tiết)'}`;
  const candidates = [...new Set([GEMINI_MODEL, ...GEMINI_FALLBACK_MODELS])];
  let lastStatus = 0; let lastDetail = ''; let lastWasFormat = false;
  async function errDetail(res) {
    try {
      const t = await res.text();
      try { const j = JSON.parse(t); if (j && j.error && j.error.message) return String(j.error.message).slice(0, 220); } catch { /* không phải JSON */ }
      return t.slice(0, 220);
    } catch { return ''; }
  }
  for (const model of candidates) {
    let res = null;
    try {
      res = await fetch(`${GEMINI_API_BASE}/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': GEMINI_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: STUDENT_SYSTEM_PROMPT }] },
          contents: [{ role: 'user', parts: [{ text: userText }] }],
          generationConfig: { maxOutputTokens: 2048, responseMimeType: 'application/json' },
        }),
        signal: AbortSignal.timeout(50000),
      });
    } catch { res = null; }
    if (!res) continue;
    if (res.status === 404 || [429, 500, 503].includes(res.status)) { lastStatus = res.status; lastDetail = await errDetail(res); continue; }
    if (!res.ok) { const d = await errDetail(res); throw new Error(`AI báo lỗi (mã ${res.status})${d ? `: ${d}` : ''}`); }
    const data = await res.json().catch(() => null);
    const cand = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
    const out = cand && cand.content && Array.isArray(cand.content.parts)
      ? cand.content.parts.filter((x) => !x.thought).map((x) => x.text || '').join('') : '';
    let parsed = null;
    try { parsed = JSON.parse(out); } catch {
      const m = out.match(/\{[\s\S]*\}/);
      if (m) { try { parsed = JSON.parse(m[0]); } catch { parsed = null; } }
    }
    if (!parsed || !parsed.signs || !parsed.actions) { lastWasFormat = true; continue; }
    const okPriorities = ['theo dõi thường', 'cần quan tâm', 'cần can thiệp sớm'];
    return {
      priority: okPriorities.includes(String(parsed.priority || '').trim().toLowerCase())
        ? String(parsed.priority).trim().toLowerCase() : 'cần quan tâm',
      signs: String(parsed.signs).slice(0, 2000),
      actions: String(parsed.actions).slice(0, 2000),
      model,
    };
  }
  if (lastWasFormat && !lastStatus) throw new Error('AI trả về định dạng không đọc được — hãy bấm phân tích lại.');
  throw new Error(`AI đang bận hoặc lỗi (mã ${lastStatus || 'kết nối'})${lastDetail ? `: ${lastDetail}` : ''} — thử lại sau ít phút.`);
}

module.exports = { configured, callGeminiParse, callGeminiStudentAnalysis };
