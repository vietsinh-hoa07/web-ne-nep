# Web tổng kết nề nếp — THPT Cư M'gar

Web tự host (cùng phong cách/công nghệ với web thi thử `web-thi-thu-host-rieng`):
TNXK nhập phiếu vi phạm ngay trên điện thoại, hệ thống tự tính điểm theo
**Bảng trừ điểm thi đua 2026–2027**, tự tổng hợp thi đua tuần, xếp vị thứ và
xuất file Excel đúng mẫu file tổng hợp tuần của trường.

> Trạng thái: **bản dựng local, CHƯA triển khai (chưa deploy, chưa push)**.

## Chạy local

```bash
cd ~/workspace/web-ne-nep
npm install        # chỉ cần exceljs (đã cài sẵn nếu có node_modules)
ADMIN_PASSWORD='mat-khau-admin-cua-anh' npm start
# mở http://localhost:3000  — đăng nhập quản trị: để trống tên đăng nhập + mật khẩu admin
# GVCN tra cứu (không đăng nhập): http://localhost:3000/tra-cuu
```

Không đặt `ADMIN_PASSWORD` thì mật khẩu admin mặc định là `admin-ne-nep`
(chỉ dùng thử local — khi triển khai phải đặt biến môi trường riêng).

Kiểm thử:

```bash
npm test     # test module tính điểm, đối chiếu 5 trường hợp thật của tuần 12
npm run smoke  # test khói: chạy server thật, 33 mục (đăng nhập, phân khối,
               # snapshot tuần, tra cứu công khai, khóa/xóa tài khoản, xuất Excel,
               # và 2 TNXK ghi 6 phiếu đồng thời không mất phiếu nào)
```

## Vai trò & phân quyền (kiểm tra ở server, không chỉ ẩn giao diện)

| Vai | Quyền |
|---|---|
| **admin** (anh Sinh) | Toàn quyền, không giới hạn khối: tạo/khóa/đặt lại mật khẩu/xóa tài khoản TNXK, quản lý danh sách lớp, sửa bảng điểm trừ, chốt khóa tuần, xem tổng hợp + chi tiết theo lớp, xuất Excel |
| **tnxk** | Nhập phiếu **cả hai nguồn TNXK và SĐB**; chỉ sửa/xóa phiếu của mình khi tuần chưa khóa; chỉ thấy/nhập lớp thuộc **khối được gán** (10/11/12, gán được nhiều khối) — server trả 403 nếu cố gửi phiếu cho lớp ngoài khối |
| GVCN | **Không có tài khoản.** Tra cứu công khai ở `/tra-cuu`: chọn tuần + lớp, xem chi tiết đúng lớp đó (từng lỗi, tên học sinh, điểm từng lỗi, tổng TNXK/SĐB, tổng điểm, vị thứ, GVCN theo snapshot tuần) |

- Admin tự tạo từng tài khoản TNXK trong tab **Tài khoản** (Họ tên, Tên đăng
  nhập, Mật khẩu, Khối được gán) — giống mục Tài khoản giáo viên bên web thi
  thử. Vẫn còn chức năng tạo hàng loạt từ danh sách dán vào
  (`Họ tên – khối 10`) để dùng khi cần, không bắt buộc.
- Tài khoản bị khóa: đăng nhập bị chặn và **phiên đang mở cũng bị chặn ngay**
  (server kiểm tra trạng thái tài khoản ở mọi request).
- Xóa tài khoản **không** xóa phiếu đã nhập: phiếu lưu sẵn tên người nhập
  dạng text (`createdByName`) nên vẫn hiển thị nguyên.
- Mật khẩu lưu dạng băm scrypt + salt; phiên đăng nhập là cookie ký HMAC
  (giống web thi thử).

## Cách nhập nhanh (ý tưởng chính: nhập theo vụ việc, không gõ lại bảng)

1. Chọn tuần → chọn lớp trên lưới lớp (chỉ hiện lớp trong khối của mình).
2. Chọn nguồn TNXK/SĐB → bấm chip lỗi (gom theo Mục 1–8, điểm hiện sẵn).
3. **Lỗi tính theo học sinh:** đặt số lượng bao nhiêu thì form hiện đúng bấy
   nhiêu ô nhập tên học sinh; số lượng tự bằng số tên đã nhập — lệch là form
   chặn và server cũng chặn (400). Tên lưu dạng mảng riêng từng em.
   **Lỗi tính theo lớp/lần/tiết/giờ/số đếm (p, kp, giờ B/C/D, tập trung
   muộn, vệ sinh…):** không có ô tên, chỉ nhập số lượng.
4. Điểm phiếu = điểm lỗi × số lượng, tính ở server. Chuỗi mô tả xuất Excel
   được tự sinh từ các phiếu, đúng văn phong file cũ, vd:
   `Phúc, Lợi, An k logo; H Henwi đi trễ; phòng học bẩn; Linh đi trễ; Linh k bten;`
   và phiếu SĐB dạng số sinh tiền tố `3p; 2kp; 2 giờ B;` ở đầu mô tả.
5. Vắng chào cờ (cột D): sĩ số có sẵn trong dữ liệu nền, chỉ nhập số vắng
   phép/không phép → web tự sinh `38/39 (1kp)`, `45/45`…

## Quy tắc tính điểm đặc biệt

- **Mục 4:** giờ B −10, giờ C −20, giờ D −30 (nhập số giờ từng loại).
- **Mục 8 (không nộp SĐB):** điểm trừ = điểm trừ lớn nhất của một lớp trong
  tuần đó (tổng âm nhất, chưa tính Mục 8); chưa có lớp nào bị trừ thì hiện
  "chờ chốt". Điểm này mới là **tạm tính** cho tới khi khóa tuần.
- **Vị thứ** kiểu `RANK` của Excel: tổng cao hơn (ít âm hơn) xếp trên, đồng
  điểm đồng hạng, hạng kế tiếp nhảy số. Vị thứ ≤ 3 → "Tuyên dương".
- Cảnh báo bất thường ở trang tổng hợp: lớp có mô tả vi phạm nhưng điểm 0,
  phiếu có số tên ≠ số lượng, lớp bị đánh dấu Mục 8 trước khi chốt…

## Danh sách lớp, snapshot tuần, năm học

- Lớp gắn **năm học** (mặc định `2026–2027`) và trạng thái đang dùng /
  ngừng dùng (soft-delete, không xóa cứng). Admin thêm lớp, sửa tên
  lớp/GVCN/sĩ số, ngừng dùng lớp, sao chép bộ lớp sang năm học mới và đặt
  năm học hiện hành — tất cả ở tab **Danh sách lớp**, chỉ admin (endpoint
  `/api/admin/*` chặn role ở server).
- **Mỗi tuần khi được tạo** (phiếu đầu tiên, lần ghi vắng đầu tiên, hoặc
  admin bấm tạo tuần) sẽ lưu **snapshot** danh sách lớp + GVCN + sĩ số của
  tuần đó. Tổng hợp, tra cứu và Excel xuất lại của tuần cũ luôn dùng
  snapshot — sửa lớp về sau không làm đổi số liệu cũ. (Đã có test khói
  kiểm chứng: sửa GVCN ở danh sách gốc, tuần cũ vẫn hiện GVCN cũ.)
- Dữ liệu nền ban đầu: 42 lớp + GVCN + sĩ số trích từ file tuần 12
  (`seed/classes.json`). Lớp **10A12 chưa rõ sĩ số** (cột D file gốc chỉ ghi
  `(2p)`) nên để trống, admin bổ sung sau.

## Xuất Excel

- **Đầy đủ** (`/api/export?week=N`): dùng chính file tuần 12 làm template
  (`template/tong-hop-tuan-mau.xlsx`, qua exceljs) — giữ định dạng, merges,
  font Times New Roman, cột A–L; thay tiêu đề tuần, điền dữ liệu, cột I/J/K
  ghi bằng **công thức** `=SUM(F+H)`, `=RANK(...)`, `=IF(J<=3,"Tuyên dương","")`
  và bật `fullCalcOnLoad` để Excel tính lại khi mở.
  ⚠ Template có **cố định 42 dòng lớp** của cơ cấu hiện tại: lớp mới ngoài
  danh sách template (vd thêm 10A17) có trong tổng hợp web nhưng chưa hiện
  ở file xuất đầy đủ — cần nới template khi cơ cấu lớp thay đổi thật.
- **Gọn** (`/api/export-short?week=N`): file mới chỉ gồm Lớp – Tổng điểm –
  Vị thứ, đủ mọi lớp của tuần (kể cả lớp mới).

## Lưu trữ & triển khai (để sau, chưa làm)

Dữ liệu tách **hai kho** (đúng cách web thi thử đã tách bài nộp):

- **Kho chính** (tài khoản, lớp, tuần/snapshot, bảng lỗi, vắng chào cờ —
  ít ghi, hầu như không ghi đồng thời): một document JSON ở Redis key
  `web-ne-nep:db`, hoặc file `data/db.json` khi chạy local/VPS. Document
  này **không chứa phiếu nhập**.
- **Kho phiếu**: mỗi phiếu nhập là **một ô riêng** — trên Redis là một
  field của hash `web-ne-nep:entries` (field = id phiếu; thêm = `HSET`
  một field nguyên tử, sửa = `HSET` lại field đó, xóa = `HDEL`, liệt kê =
  `HGETALL` sắp lại theo thời gian tạo); bản file là `data/entries.json`,
  mỗi lần ghi phiếu đều đọc lại file ngay trong cùng khối đồng bộ rồi ghi
  nguyên tử (file tạm + đổi tên). Nhờ vậy nhiều TNXK nộp phiếu cùng một
  tích tắc **không ghi đè được phiếu của nhau** (đã có mục kiểm tra trong
  test khói: 2 TNXK ghi 6 phiếu đồng thời, còn đủ cả 6).
- **Di trú tự động:** lần chạy đầu tiên theo cơ chế mới, nếu document cũ
  còn mảng `entries` thì từng phiếu được nhập sang kho phiếu, đánh dấu đã
  di trú (Redis: key `web-ne-nep:entries-migrated`) để không nhập lại và
  không "hồi sinh" phiếu đã xóa; bản cũ được **giữ nguyên làm sao lưu**
  (Redis: copy sang key `web-ne-nep:db-backup-legacy`; file: copy sang
  `data/db.json.legacy-backup`) trước khi kho chính bị ghi đè.
- `api/index.js` + `vercel.json` đã sẵn theo mẫu web thi thử để khi nào anh
  chốt thì đưa lên Vercel của cùng tài khoản (đặt thêm biến môi trường
  `ADMIN_PASSWORD` và Upstash).

## Cấu trúc thư mục

```
server.js            Toàn bộ API + phục vụ trang tĩnh (Node thuần + exceljs)
api/index.js         Điểm vào Vercel (xuất lại handler của server.js)
vercel.json          Cấu hình Vercel (include public/seed/lib/template)
lib/core.js          Logic thuần: bảng lỗi, kiểm tra phiếu, tính điểm,
                     sinh mô tả, tổng hợp + vị thứ + cảnh báo (có test riêng)
seed/classes.json    42 lớp + GVCN + sĩ số (từ file tuần 12)
seed/violations.json Bảng lỗi mặc định (bản sao của DEFAULT_VIOLATIONS)
template/            File Excel mẫu gốc (tuần 12) để xuất file đầy đủ
public/              index.html + app.js + style.css (trang chính),
                     tra-cuu.html + tra-cuu.js (tra cứu công khai cho GVCN)
test/test-core.js    Test tính điểm đối chiếu tuần 12 (11 nhóm)
test/smoke.js        Test khói end-to-end (33 mục)
data/                Khi chạy local (tự sinh, đã gitignore): db.json = kho
                     chính (không còn phiếu), entries.json = kho phiếu,
                     db.json.legacy-backup = bản sao lưu định dạng cũ
```
