// ============================================================
// حاسِب AI — Mobile Scan
// مسح الفاتورة بكاميرا الجوال (أو رفع صورة/PDF) ← Claude Vision عبر /api/claude
// ← استخراج الحقول ← تحقق VAT 15% ← قيد يومية مقترح ← اعتماد وحفظ في السجل
// ============================================================
(function () {
  'use strict';

  var VAT_RATE = 0.15;
  var MAX_SIDE = 1600;          // أقصى بُعد للصورة بعد الضغط (px)
  var JPEG_QUALITY = 0.8;
  var STORAGE_KEY = 'hasib_scanned_invoices';

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    scanBtn: $('scanBtn'), cameraFile: $('cameraFile'), dropzone: $('dropzone'),
    invoiceFile: $('invoiceFile'), preview: $('preview'), previewImg: $('previewImg'),
    previewName: $('previewName'), processBtn: $('processBtn'), statusMsg: $('statusMsg'),
    resultCard: $('resultCard'), fields: $('fields'), jeBody: $('jeBody'), vatBadge: $('vatBadge'),
    approveBtn: $('approveBtn'), discardBtn: $('discardBtn'), historyBody: $('historyBody'),
    statCount: $('statCount'), statTotal: $('statTotal')
  };

  var current = null;   // { mediaType, data(base64), name }
  var extracted = null; // آخر نتيجة مستخرجة

  // ---------- أدوات ----------
  function status(msg, isError) {
    els.statusMsg.textContent = msg || '';
    els.statusMsg.className = 'text-xs min-h-[1rem] ' + (isError ? 'text-red-400' : 'text-gray-400');
  }
  function num(v) { var n = parseFloat(String(v == null ? '' : v).replace(/[^\d.\-]/g, '')); return isFinite(n) ? n : 0; }
  function fmt(n) { return num(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function esc(s) { var d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML; }

  function readAsDataURL(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(new Error('تعذّرت قراءة الملف')); };
      r.readAsDataURL(file);
    });
  }

  // ضغط الصورة لتقليل حجم الرفع من الجوال (صور الكاميرا قد تتجاوز 5MB)
  function compressImage(dataUrl) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        var scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
        var c = document.createElement('canvas');
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        var ctx = c.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', JPEG_QUALITY));
      };
      img.onerror = function () { reject(new Error('صيغة الصورة غير مدعومة — جرّب JPG أو PNG')); };
      img.src = dataUrl;
    });
  }

  // ---------- اختيار الملف ----------
  function handleFile(file) {
    if (!file) return;
    var isPdf = file.type === 'application/pdf';
    var isImg = /^image\//.test(file.type);
    if (!isPdf && !isImg) { status('الصيغة غير مدعومة — PDF أو صورة فقط', true); return; }

    status('جارٍ تجهيز الملف…');
    readAsDataURL(file)
      .then(function (url) { return isImg ? compressImage(url) : url; })
      .then(function (url) {
        current = {
          mediaType: isPdf ? 'application/pdf' : 'image/jpeg',
          data: url.split(',')[1],
          name: file.name || 'scan.jpg'
        };
        els.preview.classList.remove('hidden');
        if (isImg) { els.previewImg.src = url; els.previewImg.classList.remove('hidden'); }
        else { els.previewImg.classList.add('hidden'); }
        els.previewName.textContent = '📎 ' + current.name;
        els.processBtn.disabled = false;
        status('جاهز — اضغط «معالجة الفاتورة»');
      })
      .catch(function (e) { status(e.message, true); });
  }

  // ---------- الاستخراج عبر Claude Vision ----------
  var PROMPT =
    'أنت محاسب سعودي. استخرج بيانات هذه الفاتورة الضريبية وأعد JSON فقط بدون أي نص آخر، بهذه المفاتيح:\n' +
    '{"supplier_name":"","supplier_vat_number":"","invoice_number":"","invoice_date":"YYYY-MM-DD",' +
    '"subtotal":0,"vat_amount":0,"total":0,"currency":"SAR","description":"",' +
    '"expense_account":"اسم حساب المصروف/المخزون الأنسب","confidence":0.0}\n' +
    'المبالغ أرقام بدون فواصل. إن لم يظهر حقل اتركه فارغاً أو 0.';

  function extract() {
    if (!current) return;
    els.processBtn.disabled = true;
    status('🔎 جارٍ قراءة الفاتورة بـ Claude Vision…');

    var block = current.mediaType === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: current.data } }
      : { type: 'image', source: { type: 'base64', media_type: current.mediaType, data: current.data } };

    fetch('/api/claude', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 1200,
        messages: [{ role: 'user', content: [block, { type: 'text', text: PROMPT }] }]
      })
    })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) throw new Error((j.error && j.error.message) || ('خطأ من الخادم (' + r.status + ')'));
          return j;
        });
      })
      .then(function (j) {
        var text = (j.content || []).map(function (b) { return b.text || ''; }).join('');
        var m = text.match(/\{[\s\S]*\}/);
        if (!m) throw new Error('لم يُرجع النموذج بيانات قابلة للقراءة');
        extracted = JSON.parse(m[0]);
        render(extracted);
        status('✅ تم الاستخراج — راجع القيد ثم اعتمده');
      })
      .catch(function (e) { status('❌ ' + e.message, true); })
      .then(function () { els.processBtn.disabled = !current; });
  }

  // ---------- التحقق والقيد ----------
  function checkVat(d) {
    var sub = num(d.subtotal), vat = num(d.vat_amount), tot = num(d.total);
    var issues = [];
    if (sub && Math.abs(sub * VAT_RATE - vat) > 0.05) issues.push('VAT لا يساوي 15% من الصافي');
    if (tot && Math.abs(sub + vat - tot) > 0.05) issues.push('الصافي + الضريبة ≠ الإجمالي');
    var vn = String(d.supplier_vat_number || '').replace(/\D/g, '');
    if (vn && !/^3\d{13}3$/.test(vn)) issues.push('الرقم الضريبي غير مطابق لصيغة ZATCA (15 رقماً يبدأ وينتهي بـ 3)');
    if (!vn) issues.push('الرقم الضريبي للمورد غير ظاهر');
    return issues;
  }

  function journal(d) {
    var sub = num(d.subtotal), vat = num(d.vat_amount);
    var tot = num(d.total) || sub + vat;
    if (!sub && tot) sub = tot - vat;
    return [
      { account: d.expense_account || 'مصروفات عامة', dr: sub, cr: 0 },
      { account: 'ضريبة القيمة المضافة — مدخلات (Input VAT)', dr: vat, cr: 0 },
      { account: 'الذمم الدائنة — ' + (d.supplier_name || 'مورد'), dr: 0, cr: tot }
    ];
  }

  function render(d) {
    var rows = [
      ['المورد', d.supplier_name], ['الرقم الضريبي', d.supplier_vat_number],
      ['رقم الفاتورة', d.invoice_number], ['التاريخ', d.invoice_date],
      ['الصافي', fmt(d.subtotal) + ' ' + (d.currency || 'SAR')],
      ['VAT 15%', fmt(d.vat_amount)], ['الإجمالي', fmt(d.total)],
      ['البيان', d.description], ['درجة الثقة', Math.round(num(d.confidence) * 100) + '%']
    ];
    els.fields.innerHTML = rows.map(function (r) {
      return '<div class="bg-gray-900/50 p-2 rounded"><p class="text-xs text-gray-400">' + esc(r[0]) +
        '</p><p class="font-medium break-words">' + esc(r[1] || '—') + '</p></div>';
    }).join('');

    var lines = journal(d);
    var tDr = 0, tCr = 0;
    els.jeBody.innerHTML = lines.map(function (l) {
      tDr += l.dr; tCr += l.cr;
      return '<tr><td class="p-3">' + esc(l.account) + '</td><td class="p-3">' + (l.dr ? fmt(l.dr) : '') +
        '</td><td class="p-3">' + (l.cr ? fmt(l.cr) : '') + '</td></tr>';
    }).join('') +
      '<tr class="font-bold bg-gray-900/40"><td class="p-3">الإجمالي</td><td class="p-3">' + fmt(tDr) +
      '</td><td class="p-3">' + fmt(tCr) + '</td></tr>';

    var issues = checkVat(d);
    if (Math.abs(tDr - tCr) > 0.01) issues.push('القيد غير متوازن');
    els.vatBadge.textContent = issues.length ? '⚠️ ' + issues.join(' · ') : '✅ ZATCA / VAT سليم';
    els.vatBadge.className = 'text-xs px-2 py-1 rounded-full border ' + (issues.length
      ? 'bg-yellow-500/10 text-yellow-400 border-yellow-500/20'
      : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20');

    els.resultCard.classList.remove('hidden');
    els.resultCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---------- السجل ----------
  function loadSaved() { try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || []; } catch (e) { return []; } }

  function addHistoryRow(d, ok) {
    var tr = document.createElement('tr');
    tr.className = 'hover:bg-gray-750';
    tr.innerHTML = '<td class="p-3 font-medium">' + esc(d.supplier_name || '—') + '</td>' +
      '<td class="p-3 font-semibold">' + fmt(d.total) + ' ' + esc(d.currency || 'SAR') + '</td>' +
      '<td class="p-3 text-gray-400">' + esc(d.invoice_date || '') + '</td>' +
      '<td class="p-3"><span class="' + (ok
        ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
        : 'bg-yellow-500/10 text-yellow-400 border border-yellow-500/20') +
      ' px-2 py-1 rounded-full text-xs">' + (ok ? 'مُعتمد — مسح بالجوال' : 'يحتاج مراجعة') + '</span></td>';
    els.historyBody.insertBefore(tr, els.historyBody.firstChild);
  }

  function bumpStats(total) {
    els.statCount.textContent = String(num(els.statCount.textContent) + 1);
    els.statTotal.textContent = Math.round(num(els.statTotal.textContent) + num(total)).toLocaleString('en-US');
  }

  function approve() {
    if (!extracted) return;
    var ok = checkVat(extracted).length === 0;
    var saved = loadSaved();
    saved.push({ data: extracted, ok: ok, at: new Date().toISOString() });
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(saved)); } catch (e) { /* التخزين ممتلئ */ }
    addHistoryRow(extracted, ok);
    bumpStats(extracted.total);
    reset();
    status('✅ تمت إضافة الفاتورة إلى السجل');
  }

  function reset() {
    current = null; extracted = null;
    els.resultCard.classList.add('hidden');
    els.preview.classList.add('hidden');
    els.previewImg.removeAttribute('src');
    els.processBtn.disabled = true;
    els.cameraFile.value = ''; els.invoiceFile.value = '';
  }

  // ---------- الأحداث ----------
  els.scanBtn.addEventListener('click', function () { els.cameraFile.click(); });
  els.cameraFile.addEventListener('change', function () { handleFile(this.files[0]); });
  els.dropzone.addEventListener('click', function () { els.invoiceFile.click(); });
  els.invoiceFile.addEventListener('change', function () { handleFile(this.files[0]); });
  ['dragover', 'dragenter'].forEach(function (ev) {
    els.dropzone.addEventListener(ev, function (e) { e.preventDefault(); els.dropzone.classList.add('border-emerald-500'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    els.dropzone.addEventListener(ev, function (e) { e.preventDefault(); els.dropzone.classList.remove('border-emerald-500'); });
  });
  els.dropzone.addEventListener('drop', function (e) { handleFile(e.dataTransfer.files[0]); });
  els.processBtn.addEventListener('click', extract);
  els.approveBtn.addEventListener('click', approve);
  els.discardBtn.addEventListener('click', function () { reset(); status(''); });

  // استرجاع الفواتير الممسوحة سابقاً على هذا الجهاز
  loadSaved().forEach(function (x) { addHistoryRow(x.data, x.ok); bumpStats(x.data.total); });
})();
