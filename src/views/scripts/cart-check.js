// ==================== TAB CHECK GIỎ (AFFILIATE & QUYỀN ĐĂNG VIDEO) ====================
let _cartTabPollTimer = null;
let _cartTabNextIdx = 0;
let _cartTabResults = [];
let _cartTabFilter = 'all';

function _ctEsc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function _ctFmtNum(n) {
  const num = Number(n || 0);
  return Number.isFinite(num) ? num.toLocaleString('vi-VN') : '0';
}

function _updateCartCheckLineCount() {
  const ta = document.getElementById('cartCheckInput');
  const badge = document.getElementById('cartCheckLineCount');
  if (!ta || !badge) return;
  const lines = ta.value.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
  badge.textContent = `${lines.length} mục`;
}

function clearCartCheckInput() {
  const ta = document.getElementById('cartCheckInput');
  if (ta) {
    ta.value = '';
    _updateCartCheckLineCount();
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const ta = document.getElementById('cartCheckInput');
  if (ta) {
    ta.addEventListener('input', _updateCartCheckLineCount);
    _updateCartCheckLineCount();
  }
});

function setCartTabFilter(filterKey, el) {
  _cartTabFilter = filterKey || 'all';
  document.querySelectorAll('#cartCheckFilterBar .cart-stat-pill').forEach((b) => {
    b.classList.toggle('active-filter', b.dataset.filter === _cartTabFilter);
  });
  if (el) el.classList.add('active-filter');
  renderCartTabTable();
}

function _getFilteredCartTabResults() {
  const q = (document.getElementById('cartCheckSearchInput')?.value || '').trim().toLowerCase();
  return _cartTabResults.filter((r) => {
    if (_cartTabFilter === 'OPEN_OK' && r.status !== 'OPEN_OK') return false;
    if (_cartTabFilter === 'OPEN_BANNED' && r.status !== 'OPEN_BANNED') return false;
    if (_cartTabFilter === 'CLOSED' && r.status !== 'CLOSED') return false;
    if (_cartTabFilter === 'OTHER' && r.status !== 'NOT_FOUND' && r.status !== 'ERROR') return false;
    if (q) {
      const hay = `${r.input || ''} ${r.localName || ''} ${r.username || ''} ${r.nickname || ''} ${r.userId || ''} ${r.statusText || ''} ${r.detail || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function _updateCartTabCounters() {
  let openOk = 0, openBanned = 0, closed = 0, other = 0;
  for (const r of _cartTabResults) {
    if (r.status === 'OPEN_OK') openOk++;
    else if (r.status === 'OPEN_BANNED') openBanned++;
    else if (r.status === 'CLOSED') closed++;
    else other++;
  }
  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  setTxt('ctStatAll', _cartTabResults.length);
  setTxt('ctStatOpenOk', openOk);
  setTxt('ctStatOpenBanned', openBanned);
  setTxt('ctStatClosed', closed);
  setTxt('ctStatOther', other);

  const hasAny = _cartTabResults.length > 0;
  const copyBtn = document.getElementById('btnCopyCartTabResults');
  const csvBtn = document.getElementById('btnExportCartTabCsv');
  if (copyBtn) copyBtn.disabled = !hasAny;
  if (csvBtn) csvBtn.disabled = !hasAny;
}

function _renderCartStatusBadge(r) {
  if (r.status === 'OPEN_OK') {
    return '<span class="badge bg-success px-2 py-1"><i class="bi bi-check-circle-fill me-1"></i>Đã mở</span>';
  }
  if (r.status === 'OPEN_BANNED') {
    return '<span class="badge bg-warning text-dark px-2 py-1"><i class="bi bi-exclamation-triangle-fill me-1"></i>⚠️ Còn giỏ nhưng bị cấm đăng</span>';
  }
  if (r.status === 'CLOSED') {
    return `<span class="badge bg-danger px-2 py-1"><i class="bi bi-x-circle-fill me-1"></i>${_ctEsc(r.statusText || 'Chưa mở')}</span>`;
  }
  if (r.status === 'NOT_FOUND') {
    return '<span class="badge bg-secondary px-2 py-1"><i class="bi bi-question-circle me-1"></i>Không tìm thấy</span>';
  }
  return `<span class="badge bg-dark px-2 py-1"><i class="bi bi-wifi-off me-1"></i>${_ctEsc(r.statusText || 'Lỗi')}</span>`;
}

function renderCartTabTable() {
  const tbody = document.getElementById('cartCheckTableBody');
  if (!tbody) return;
  const list = _getFilteredCartTabResults();
  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" class="text-center text-muted py-4">Không có kết quả nào khớp bộ lọc.</td></tr>';
    return;
  }
  tbody.innerHTML = list.map((r, idx) => {
    const uname = r.username || r.input || '-';
    const subParts = [];
    if (r.localName && r.localName !== uname) subParts.push(`QL: ${r.localName}`);
    if (r.nickname && r.nickname !== uname) subParts.push(r.nickname);
    const subHtml = subParts.length ? `<div class="text-muted" style="font-size:0.74rem;">${_ctEsc(subParts.join(' · '))}</div>` : '';
    const rowCls = r.status === 'OPEN_BANNED' ? 'table-warning' : (r.status === 'CLOSED' ? 'table-danger' : '');
    return `
      <tr class="${rowCls}">
        <td class="text-muted">${idx + 1}</td>
        <td>
          <div class="fw-semibold text-break">${_ctEsc(uname)}</div>
          ${subHtml}
        </td>
        <td class="font-monospace small text-muted">${_ctEsc(r.userId || '-')}</td>
        <td><span class="badge bg-light text-dark border text-uppercase">${_ctEsc(r.country || '')}</span></td>
        <td class="text-end fw-semibold">${_ctFmtNum(r.followers)}</td>
        <td class="text-end">${_ctFmtNum(r.following)}</td>
        <td class="text-end">${_ctFmtNum(r.likes)}</td>
        <td>${_renderCartStatusBadge(r)}</td>
        <td class="small text-muted text-break">${_ctEsc(r.detail || '')}</td>
      </tr>
    `;
  }).join('');
}

function _setCartTabRunningUI(running) {
  const startBtn = document.getElementById('btnStartCartTabCheck');
  const stopBtn = document.getElementById('btnStopCartTabCheck');
  if (startBtn) {
    startBtn.disabled = running;
    startBtn.innerHTML = running
      ? '<span class="spinner-border spinner-border-sm me-1"></span>Đang kiểm tra...'
      : '<i class="bi bi-search me-1"></i>Kiểm tra Giỏ / Affiliate';
  }
  if (stopBtn) {
    stopBtn.classList.toggle('d-none', !running);
  }
}

async function startCartTabCheck(overrideOpts = null) {
  const countryEl = document.getElementById('cartCheckCountry');
  const ta = document.getElementById('cartCheckInput');
  const country = (overrideOpts && overrideOpts.country) || (countryEl ? countryEl.value : 'vn');
  const useToolUsers = Boolean(overrideOpts && overrideOpts.useToolUsers);
  const activeFilter = (overrideOpts && overrideOpts.activeFilter) || 'all';

  let inputs = [];
  if (!useToolUsers) {
    inputs = (ta ? ta.value : '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('#'));
    if (inputs.length === 0) {
      showToast('Vui lòng nhập ít nhất 1 link profile hoặc username Shopee', 'warning');
      if (ta) ta.focus();
      return;
    }
  }

  if (_cartTabPollTimer) {
    clearTimeout(_cartTabPollTimer);
    _cartTabPollTimer = null;
  }

  _cartTabResults = [];
  _cartTabNextIdx = 0;
  _cartTabFilter = 'all';
  document.querySelectorAll('#cartCheckFilterBar .cart-stat-pill').forEach((b) => {
    b.classList.toggle('active-filter', b.dataset.filter === 'all');
  });
  _updateCartTabCounters();

  const tbody = document.getElementById('cartCheckTableBody');
  if (tbody) {
    tbody.innerHTML = '<tr><td colspan="9" class="text-center text-muted py-4"><span class="spinner-border spinner-border-sm me-2"></span>Đang kiểm tra tài khoản Shopee...</td></tr>';
  }

  const progWrap = document.getElementById('cartCheckProgressWrap');
  const progBar = document.getElementById('cartCheckProgressBar');
  const progLabel = document.getElementById('cartCheckProgressLabel');
  const progPct = document.getElementById('cartCheckProgressPct');
  if (progWrap) progWrap.classList.remove('d-none');
  if (progBar) progBar.style.width = '5%';
  if (progLabel) progLabel.textContent = 'Đang khởi chạy kiểm tra...';
  if (progPct) progPct.textContent = '0%';
  _setCartTabRunningUI(true);

  try {
    const res = await fetch('/api/cart-check/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ country, inputs, useToolUsers, activeFilter })
    });
    const json = await res.json();
    if (!json.success) {
      showToast(json.error || 'Không thể khởi chạy kiểm tra giỏ', 'error');
      _setCartTabRunningUI(false);
      return;
    }
    if (json.total === 0) {
      _setCartTabRunningUI(false);
      if (progLabel) progLabel.textContent = 'Không có tài khoản nào để kiểm tra.';
      if (progBar) progBar.style.width = '100%';
      if (progPct) progPct.textContent = '100%';
      renderCartTabTable();
      showToast('Không có tài khoản nào khớp bộ lọc để kiểm tra', 'warning');
      return;
    }
    _pollCartTabStatus();
  } catch (err) {
    showToast('Lỗi kết nối server khi kiểm tra giỏ', 'error');
    _setCartTabRunningUI(false);
  }
}

function loadToolUsersIntoCartCheck(activeFilter = 'all') {
  const country = document.getElementById('cartCheckCountry')?.value || 'vn';
  startCartTabCheck({ country, useToolUsers: true, activeFilter });
}

async function stopCartTabCheck() {
  try {
    await fetch('/api/cart-check/stop', { method: 'POST' });
    showToast('Đã gửi yêu cầu dừng kiểm tra giỏ', 'warning');
  } catch (e) {}
}

async function _pollCartTabStatus() {
  try {
    const res = await fetch(`/api/cart-check/status?since=${_cartTabNextIdx}`);
    const data = await res.json();
    if (!data.success) {
      _setCartTabRunningUI(false);
      return;
    }

    const updates = Array.isArray(data.updates) ? data.updates : [];
    if (updates.length > 0) {
      for (const u of updates) {
        _cartTabResults.push(u);
        // Nếu phát hiện shopee_username mới cho TK trong DB -> đồng bộ luôn lên bảng Quản Lý Người Dùng
        if (u.dbUserId && u.username && typeof updateShopeeUsernameCellUI === 'function') {
          updateShopeeUsernameCellUI(u.dbUserId, u.username);
        }
      }
      _cartTabNextIdx = data.nextIndex || (_cartTabNextIdx + updates.length);
      _updateCartTabCounters();
      renderCartTabTable();
    }

    const total = Number(data.total || 0);
    const done = Number(data.done || 0);
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 100;
    const progBar = document.getElementById('cartCheckProgressBar');
    const progLabel = document.getElementById('cartCheckProgressLabel');
    const progPct = document.getElementById('cartCheckProgressPct');

    if (progBar) progBar.style.width = `${pct}%`;
    if (progPct) progPct.textContent = `${pct}%`;
    if (progLabel) {
      progLabel.textContent = data.running
        ? `Đang kiểm tra: ${done}/${total} (Đã mở: ${data.openOk || 0} · Cấm đăng: ${data.openBanned || 0} · Chưa mở: ${data.closed || 0})`
        : `Hoàn tất ${done}/${total} kênh — Đã mở: ${data.openOk || 0} · Còn giỏ nhưng bị cấm đăng: ${data.openBanned || 0} · Chưa mở: ${data.closed || 0}`;
    }

    if (data.running) {
      _cartTabPollTimer = setTimeout(_pollCartTabStatus, 800);
    } else {
      _setCartTabRunningUI(false);
      _updateCartTabCounters();
      renderCartTabTable();
      showToast(`Hoàn tất kiểm tra ${done} kênh: ${data.openOk || 0} Đã mở, ${data.openBanned || 0} Bị cấm đăng, ${data.closed || 0} Chưa mở`, 'success');
    }
  } catch (err) {
    _cartTabPollTimer = setTimeout(_pollCartTabStatus, 1400);
  }
}

async function copyCartTabResults() {
  const list = _getFilteredCartTabResults();
  const names = list.map((r) => (r.username || r.input || '').trim()).filter(Boolean);
  if (names.length === 0) {
    showToast('Không có dữ liệu để copy', 'warning');
    return;
  }
  const text = names.join('\n');
  if (typeof copyTextReliable === 'function') {
    const ok = await copyTextReliable(text);
    if (ok) {
      showToast(`Đã copy ${names.length} username (${_cartTabFilter})`, 'success');
      return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast(`Đã copy ${names.length} username (${_cartTabFilter})`, 'success');
  } catch (e) {
    showToast('Không copy được tự động', 'error');
  }
}

function exportCartTabCsv() {
  const list = _getFilteredCartTabResults();
  if (list.length === 0) {
    showToast('Không có dữ liệu để xuất CSV', 'warning');
    return;
  }
  const escCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['STT', 'Input', 'TenQL', 'Username', 'UID', 'QuocGia', 'Followers', 'Following', 'Likes', 'TrangThai', 'ChiTiet'].join(',');
  const rows = list.map((r, i) => [
    i + 1,
    r.input,
    r.localName,
    r.username,
    r.userId,
    (r.country || '').toUpperCase(),
    r.followers,
    r.following,
    r.likes,
    r.statusText,
    r.detail
  ].map(escCsv).join(','));
  const csv = '\uFEFF' + [header, ...rows].join('\r\n') + '\r\n';
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `check_gio_${_cartTabFilter}_${list.length}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Đã xuất ${list.length} kết quả ra file CSV`, 'success');
}
