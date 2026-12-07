'use strict';
// Trang phản ánh ẩn danh cho học sinh (công khai, không đăng nhập).
const $ = (id) => document.getElementById(id);
let category = '';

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
    const imgFiles = [...$('fImages').files].slice(0, 3);
    for (const f of imgFiles) media.push(await compressImage(f));
    const vid = $('fVideo').files[0];
    if (vid) {
      if (vid.size > 4300000) throw new Error('Video nặng quá 4MB — em xoá video và dán link vào ô link video giúp thầy.');
      media.push({ kind: 'video', mime: vid.type || 'video/mp4', data: await fileToBase64(vid) });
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
        videoLink: $('fVideoLink').value,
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
