'use strict';
// Trang phản ánh ẩn danh cho học sinh (công khai, không đăng nhập).
const $ = (id) => document.getElementById(id);
let category = '';

// Kho video Cloudinary (tài khoản của quản trị): video lớn tải thẳng từ
// điện thoại HS lên kho, web chỉ lưu link — HS không phải tự đăng link.
// Hai giá trị này công khai an toàn (mẫu tải lên không ký của Cloudinary).
const CLD_CLOUD = 'lgolv5j5';
const CLD_PRESET = 'phan-anh';
const VIDEO_DIRECT_MAX = 4300000;            // <= ~4MB: gửi thẳng qua web như cũ
const VIDEO_CLOUD_MAX = 100 * 1024 * 1024;   // kho nhận video tới 100MB

// Gửi một phần (hoặc cả file) lên Cloudinary; trả JSON của máy chủ.
// File lớn PHẢI cắt khúc 6MB (Cloudinary quy định mỗi khúc, trừ khúc
// cuối, phải lớn hơn 5MB) — cắt khúc cũng giúp mạng yếu/đứt quãng ở
// điện thoại HS không làm hỏng cả file: khúc nào lỗi chỉ gửi lại khúc đó.
function cloudSend(blob, name, type, headers, onLoaded) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('file', blob, name || 'file');
    fd.append('upload_preset', CLD_PRESET);
    fd.append('folder', 'phan-anh');
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `https://api.cloudinary.com/v1_1/${CLD_CLOUD}/${type}/upload`);
    for (const [k, v] of Object.entries(headers || {})) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onLoaded(e.loaded); };
    xhr.onload = () => {
      try {
        const d = JSON.parse(xhr.responseText || '{}');
        if (xhr.status < 300) resolve(d);
        else reject(new Error('server'));
      } catch { reject(new Error('server')); }
    };
    xhr.onerror = () => reject(new Error('network'));
    xhr.send(fd);
  });
}
const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
async function uploadToCloud(file, type, onProgress) {
  const CHUNK = 6 * 1024 * 1024;
  const total = file.size;
  const name = file.name || (type === 'video' ? 'video.mp4' : 'anh.jpg');
  if (total <= CHUNK) {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const d = await cloudSend(file, name, type, {}, (loaded) => onProgress(Math.round((loaded / total) * 100)));
        if (d.secure_url) return d.secure_url;
        throw new Error('server');
      } catch (e) { lastErr = e; await waitMs(1200); }
    }
    throw friendlyUploadError(lastErr);
  }
  const uid = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  let start = 0;
  let last = null;
  while (start < total) {
    const end = Math.min(start + CHUNK, total);
    const blob = file.slice(start, end);
    const headers = { 'X-Unique-Upload-Id': uid, 'Content-Range': `bytes ${start}-${end - 1}/${total}` };
    let done = false;
    let lastErr;
    for (let attempt = 0; attempt < 4 && !done; attempt++) {
      try {
        last = await cloudSend(blob, name, type, headers, (loaded) => onProgress(Math.round(((start + loaded) / total) * 100)));
        done = true;
      } catch (e) { lastErr = e; await waitMs(1500); }
    }
    if (!done) throw friendlyUploadError(lastErr);
    start = end;
  }
  if (!last || !last.secure_url) throw friendlyUploadError(new Error('server'));
  return last.secure_url;
}
function friendlyUploadError(e) {
  if (e && e.message === 'network') return new Error('Tải lên bị đứt mạng giữa chừng — em bắt wifi (hoặc mở trang bằng Chrome nếu đang mở trong Zalo) rồi gửi lại nhé.');
  return new Error('Tải lên không thành công — em thử lại giúp thầy.');
}

document.querySelectorAll('#catChips .catchip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const was = chip.classList.contains('sel');
    document.querySelectorAll('#catChips .catchip').forEach((c) => c.classList.remove('sel'));
    category = was ? '' : chip.textContent.trim();
    if (!was) chip.classList.add('sel');
  });
});

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

// Nén ảnh về tối đa 1280px, JPEG chất lượng 0.82 (đủ nét, nhẹ hơn nhiều)
function compressImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      let dataUrl = canvas.toDataURL('image/jpeg', 0.82);
      if (dataUrl.length > 1400000) dataUrl = canvas.toDataURL('image/jpeg', 0.6);
      resolve({ kind: 'image', mime: 'image/jpeg', data: dataUrl.split(',')[1] || '' });
    };
    img.onerror = reject;
    img.src = url;
  });
}

$('btnSend').addEventListener('click', async () => {
  const err = $('formErr');
  err.textContent = '';
  const content = $('fContent').value.trim();
  if (content.length < 5) { err.textContent = 'Em chưa ghi sự việc cần phản ánh.'; return; }
  const btn = $('btnSend');
  btn.disabled = true;
  btn.textContent = 'Đang gửi...';
  try {
    const media = [];
    const cloudReady = !!(CLD_CLOUD && CLD_PRESET);
    const imgFiles = [...$('fImages').files].slice(0, cloudReady ? 10 : 3);
    let imgIdx = 0;
    for (const f of imgFiles) {
      imgIdx++;
      if (imgIdx <= 3 || !cloudReady) { media.push(await compressImage(f)); continue; }
      // Ảnh thứ 4 trở đi: tải nguyên bản lên kho, web chỉ lưu link
      btn.textContent = `Đang tải ảnh ${imgIdx}/${imgFiles.length} lên...`;
      const url = await uploadToCloud(f, 'image', () => {});
      media.push({ kind: 'image', link: url });
    }
    if (imgFiles.length) btn.textContent = 'Đang gửi...';
    const vid = $('fVideo').files[0];
    let videoLink = $('fVideoLink').value.trim();
    if (vid) {
      if (vid.size <= VIDEO_DIRECT_MAX) {
        media.push({ kind: 'video', mime: vid.type || 'video/mp4', data: await fileToBase64(vid) });
      } else if (cloudReady) {
        if (vid.size > VIDEO_CLOUD_MAX) throw new Error('Video nặng quá 100MB — em quay video ngắn hơn giúp thầy.');
        if (videoLink) throw new Error('Em chọn một trong hai thôi: đính kèm video hoặc dán link video.');
        btn.textContent = 'Đang tải video lên... 0%';
        videoLink = await uploadToCloud(vid, 'video', (pc) => { btn.textContent = `Đang tải video lên... ${pc}% — đừng đóng trang`; });
        btn.textContent = 'Đang gửi...';
      } else {
        throw new Error('Video nặng quá 4MB — em xoá video và dán link vào ô link video giúp thầy.');
      }
    }
    const truongEl = document.querySelector('input[name="truong"]:checked');
    const res = await fetch('/api/public/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        truong: truongEl ? truongEl.value : '',
        name: $('fName').value,
        lop: $('fLop').value,
        category,
        content,
        videoLink,
        media,
        hp: $('fHp').value,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Gửi không thành công, em thử lại nhé.');
    $('theCode').textContent = data.code;
    $('formCard').hidden = true;
    $('successCard').hidden = false;
    $('successCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    err.textContent = e.message || 'Gửi không thành công, em thử lại nhé.';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Gửi phản ánh';
  }
});

$('btnAgain').addEventListener('click', () => {
  $('fContent').value = '';
  $('fName').value = '';
  $('fLop').value = '';
  $('fImages').value = '';
  $('fVideo').value = '';
  $('fVideoLink').value = '';
  category = '';
  document.querySelectorAll('#catChips .catchip').forEach((c) => c.classList.remove('sel'));
  $('successCard').hidden = true;
  $('formCard').hidden = false;
  $('formCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

const STATUS_TEXT = {
  new: 'Đã tiếp nhận — chờ thầy xử lý',
  processing: 'Thầy đang xử lý',
  seen: 'Thầy đang xử lý',
  done: 'Đã xử lý xong',
};
const TRUONG_TEXT = { chinh: 'Trường chính', 'phan-hieu': 'Phân hiệu', '': 'Không ghi' };

$('btnLookup').addEventListener('click', async () => {
  const err = $('lookupErr');
  const box = $('lookupResult');
  err.textContent = '';
  box.innerHTML = '';
  const code = $('lookupCode').value.trim().toUpperCase();
  if (!code) { err.textContent = 'Em chưa nhập mã tra cứu.'; return; }
  const res = await fetch('/api/public/report-status?code=' + encodeURIComponent(code));
  const data = await res.json().catch(() => ({}));
  if (!data.found) { err.textContent = 'Không tìm thấy phản ánh với mã này. Em kiểm tra lại mã nhé.'; return; }
  const when = new Date(data.at).toLocaleString('vi-VN');
  box.innerHTML = '<div class="statusbox">'
    + `<p style="margin:2px 0"><strong>Trạng thái:</strong> ${STATUS_TEXT[data.status] || ''}</p>`
    + `<p style="margin:2px 0"><strong>Gửi lúc:</strong> ${when}${data.category ? ' · <strong>Loại:</strong> ' + data.category : ''} · ${TRUONG_TEXT[data.truong] || ''}</p>`
    + `<p style="margin:6px 0; white-space:pre-wrap">${data.content.replace(/</g, '&lt;')}</p>`
    + (data.reply ? `<p style="margin:6px 0"><strong>Thầy trả lời:</strong> ${data.reply.replace(/</g, '&lt;')}</p>` : '<p style="margin:6px 0" class="muted">Thầy chưa trả lời. Em quay lại sau nhé.</p>')
    + '</div>';
});
