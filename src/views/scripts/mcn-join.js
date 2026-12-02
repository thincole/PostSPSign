(function () {
  let selectedCountry = 'vn';
  let currentJobId = 0;
  let pollTimer = null;
  let nextResultIndex = 0;
  let rowsByIdx = new Map();
  let currentFilter = 'all';
  let lastCheckedTextHash = '';
  let lastCheckedCountry = '';

  const COUNTRY_LABELS = {
    vn: 'VN - Vietnam',
    ph: 'PH - Philippines',
    my: 'MY - Malaysia',
    th: 'TH - Thailand',
    id: 'ID - Indonesia',
    sg: 'SG - Singapore',
    br: 'BR - Brazil',
    tw: 'TW - Taiwan',
    mx: 'MX - Mexico',
    ar: 'AR - Argentina'
  };

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTs(tsSec) {
    const n = Number(tsSec);
    if (!n || n <= 0) return '-';
    const d = new Date(n * 1000 + 7 * 3600 * 1000);
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const yyyy = d.getUTCFullYear();
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mi = String(d.getUTCMinutes()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
  }

  function formatDateOnly(tsSec) {
    const n = Number(tsSec);
    if (!n || n <= 0) return '-';
    const d = new Date(n * 1000 + 7 * 3600 * 1000);
    return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
  }

  function getRequestTypeMeta(type) {
    const map = {
      InvitationRequest: { label: 'Lời mời mới', cls: 'bg-primary text-white' },
      AdjustFeeRateRequest: { label: 'Điều chỉnh phí', cls: 'bg-warning text-dark' },
      ExtendedRequest: { label: 'Gia hạn MCN', cls: 'bg-success text-white' },
      RenewalRequest: { label: 'Gia hạn MCN', cls: 'bg-success text-white' },
      CancelRequest: { label: 'Yêu cầu hủy', cls: 'bg-danger text-white' }
    };
    return map[type] || { label: type || 'Lời mời', cls: 'bg-secondary text-white' };
  }

  function getRawCookiesText() {
    const el = document.getElementById('mcnJoinCookiesInput');
    return el ? el.value : '';
  }

  function countNonEmptyLines(text) {
    return String(text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean).length;
  }

  function simpleHash(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) {
      h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    }
    return String(h) + ':' + str.length;
  }

  function setButtonsBusy(busy) {
    const btnCheck = document.getElementById('btnMcnCheckInvites');
    const btnJoin = document.getElementById('btnMcnJoinNow');
    const btnStop = document.getElementById('btnMcnJoinStop');
    if (btnCheck) btnCheck.disabled = busy;
    if (btnJoin) btnJoin.disabled = busy;
    if (btnStop) btnStop.classList.toggle('d-none', !busy);
  }

  function updateReadyBadge() {
    const badge = document.getElementById('mcnJoinReadyCountBadge');
    if (!badge) return;
    let inviteCount = 0;
    rowsByIdx.forEach((row) => {
      if (row.status === 'has_invitation' && row.joinStatus !== 'joined' && Array.isArray(row.invitations)) {
        inviteCount += row.invitations.length;
      }
    });
    if (inviteCount > 0) {
      badge.textContent = String(inviteCount);
      badge.classList.remove('d-none');
    } else {
      badge.classList.add('d-none');
    }
  }

  function updateStatsFromRows() {
    let total = 0;
    let hasInvite = 0;
    let joined = 0;
    let inMcn = 0;
    let noInvite = 0;
    let err = 0;

    rowsByIdx.forEach((r) => {
      total++;
      if (r.joinStatus === 'joined' || r.status === 'joined') joined++;
      else if (r.status === 'has_invitation') hasInvite++;
      else if (r.status === 'in_mcn') inMcn++;
      else if (r.status === 'no_invitation') noInvite++;
      else err++;
    });

    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(val);
    };
    set('mcnStatTotal', total);
    set('mcnStatHasInvite', hasInvite);
    set('mcnStatJoined', joined);
    set('mcnStatInMcn', inMcn);
    set('mcnStatNoInvite', noInvite);
    set('mcnStatError', err);
    updateReadyBadge();

    const copyBtn = document.getElementById('btnMcnCopySummary');
    if (copyBtn) copyBtn.classList.toggle('d-none', total === 0);
  }

  function rowMatchesFilter(r) {
    if (currentFilter === 'all') return true;
    if (currentFilter === 'joined') return r.joinStatus === 'joined' || r.status === 'joined';
    if (currentFilter === 'has_invitation') return r.status === 'has_invitation' && r.joinStatus !== 'joined';
    if (currentFilter === 'in_mcn') return r.status === 'in_mcn';
    if (currentFilter === 'no_invitation') return r.status === 'no_invitation';
    if (currentFilter === 'error') return r.status === 'cookie_error' || r.status === 'error' || r.joinStatus === 'failed';
    return true;
  }

  function renderStatusBadge(r) {
    if (r.joinStatus === 'joined' || r.status === 'joined') {
      return '<span class="badge bg-success"><i class="bi bi-check-circle-fill me-1"></i>Đã tham gia</span>';
    }
    if (r.joinStatus === 'failed') {
      return '<span class="badge bg-danger"><i class="bi bi-x-circle-fill me-1"></i>Tham gia lỗi</span>';
    }
    if (r.status === 'has_invitation') {
      const n = Array.isArray(r.invitations) ? r.invitations.length : 1;
      return `<span class="badge bg-primary"><i class="bi bi-envelope-paper-fill me-1"></i>Có ${n} lời mời</span>`;
    }
    if (r.status === 'in_mcn') {
      return '<span class="badge bg-info text-dark"><i class="bi bi-building-check me-1"></i>Đang trong MCN</span>';
    }
    if (r.status === 'no_invitation') {
      return '<span class="badge bg-secondary">Không có lời mời</span>';
    }
    if (r.status === 'cookie_error') {
      return '<span class="badge bg-danger"><i class="bi bi-key me-1"></i>Cookie lỗi</span>';
    }
    return '<span class="badge bg-warning text-dark"><i class="bi bi-exclamation-triangle me-1"></i>Lỗi</span>';
  }

  function renderMcnDetails(r) {
    const parts = [];

    if (Array.isArray(r.invitations) && r.invitations.length > 0) {
      r.invitations.forEach((inv) => {
        const typeMeta = getRequestTypeMeta(inv.requestType);
        let feeHtml = '';
        if (inv.requestType === 'AdjustFeeRateRequest' && inv.oldFeeRatePercent !== null && inv.feeRatePercent !== null) {
          const isIncrease = inv.feeRatePercent > inv.oldFeeRatePercent;
          feeHtml = `<span class="me-3"><i class="bi bi-percent me-1"></i>Phí: <strong>${inv.oldFeeRatePercent}% &rarr; ${inv.feeRatePercent}%</strong> ${
            isIncrease
              ? '<span class="badge bg-warning text-dark py-0 px-1">TĂNG</span>'
              : '<span class="badge bg-success py-0 px-1">GIẢM</span>'
          }</span>`;
        } else if (inv.feeRatePercent !== null && inv.feeRatePercent !== undefined) {
          feeHtml = `<span class="me-3"><i class="bi bi-percent me-1"></i>Phí MCN: <strong>${inv.feeRatePercent}%</strong></span>`;
        }

        const daysHtml =
          inv.leftExpiredDays !== null && inv.leftExpiredDays !== undefined
            ? `<span class="badge bg-warning text-dark py-0 px-2">Còn ${inv.leftExpiredDays} ngày</span>`
            : '';

        const partnerDaysHtml =
          inv.source === 'ongoing_partnership' && inv.partnershipExpiredDays !== null && inv.partnershipExpiredDays !== undefined
            ? `<span class="me-3 text-muted">HĐ còn: <strong>${inv.partnershipExpiredDays} ngày</strong></span>`
            : '';

        const feeWarnHtml =
          inv.requestType === 'AdjustFeeRateRequest' &&
          inv.oldFeeRatePercent !== null &&
          inv.feeRatePercent !== null &&
          inv.feeRatePercent > inv.oldFeeRatePercent
            ? `<div class="text-danger small mt-1"><i class="bi bi-exclamation-triangle-fill me-1"></i>Cảnh báo: MCN yêu cầu tăng phí từ ${inv.oldFeeRatePercent}% lên ${inv.feeRatePercent}%</div>`
            : '';

        parts.push(`
          <div class="mcn-invite-chip">
            <div class="d-flex align-items-center justify-content-between flex-wrap gap-2">
              <div>
                <strong><i class="bi bi-building me-1 text-danger"></i>${escapeHtml(inv.mcnName)}</strong>
                <span class="text-muted small ms-1">(ID: ${escapeHtml(inv.mcnId)})</span>
                <span class="badge ${typeMeta.cls} ms-1 py-0 px-2">${escapeHtml(typeMeta.label)}</span>
              </div>
              ${
                r.joinStatus !== 'joined'
                  ? `<button type="button" class="btn btn-success btn-sm py-0 px-2"
                       onclick="acceptSingleMcnInvitation(${r.idx}, '${escapeHtml(inv.requestId)}', this)">
                       <i class="bi bi-check-lg me-1"></i>Tham gia
                     </button>`
                  : ''
              }
            </div>
            <div class="small text-secondary mt-1 d-flex flex-wrap align-items-center gap-1">
              ${feeHtml}
              ${inv.createTime ? `<span class="me-3">Tạo: ${formatTs(inv.createTime)}</span>` : ''}
              ${inv.expiredTime ? `<span class="me-3">Hết hạn: ${formatTs(inv.expiredTime)}</span>` : ''}
              ${partnerDaysHtml}
              ${daysHtml}
            </div>
            ${feeWarnHtml}
          </div>
        `);
      });
    }

    if (r.ongoingMcn) {
      const om = r.ongoingMcn;
      const feeStr = om.feeRatePercent !== null && om.feeRatePercent !== undefined ? ` • Phí: ${om.feeRatePercent}%` : '';
      parts.push(`
        <div class="small text-dark ${parts.length ? 'mt-1' : ''}">
          <i class="bi bi-shield-check text-info me-1"></i>
          MCN hiện tại: <strong>${escapeHtml(om.mcnName || om.mcnId)}</strong>
          (Hết hạn: <strong>${formatDateOnly(om.endDateTimestamp)}</strong>, còn <strong>${om.daysLeft} ngày</strong>${feeStr})
        </div>
      `);
    }

    if (!parts.length) {
      parts.push(`<span class="text-muted small">${escapeHtml(r.message || '-')}</span>`);
    }

    return parts.join('');
  }

  function renderActionCell(r) {
    if (r.joinStatus === 'joined' || r.status === 'joined') {
      return `<div class="text-success fw-semibold small"><i class="bi bi-check-circle-fill me-1"></i>${escapeHtml(r.joinedMcnName ? 'Đã vào ' + r.joinedMcnName : 'Thành công')}</div>`;
    }
    if (r.joinStatus === 'failed') {
      return `<div class="text-danger small">${escapeHtml(r.message || 'Thất bại')}</div>`;
    }
    if (r.status === 'has_invitation' && Array.isArray(r.invitations) && r.invitations.length === 1) {
      const inv = r.invitations[0];
      return `
        <button type="button" class="btn btn-success btn-sm"
          onclick="acceptSingleMcnInvitation(${r.idx}, '${escapeHtml(inv.requestId)}', this)">
          <i class="bi bi-check2-circle me-1"></i>Tham gia MCN
        </button>`;
    }
    if (r.status === 'has_invitation' && Array.isArray(r.invitations) && r.invitations.length > 1) {
      return `<span class="text-primary small fw-semibold">Chọn MCN ở cột bên</span>`;
    }
    if (r.status === 'cookie_error' || r.status === 'error') {
      return `<div class="text-danger small">${escapeHtml(r.message || 'Lỗi')}</div>`;
    }
    return '<span class="text-muted small">—</span>';
  }

  function renderResultsTable() {
    const tbody = document.getElementById('mcnJoinResultsBody');
    const card = document.getElementById('mcnJoinResultsCard');
    if (!tbody || !card) return;

    const sorted = Array.from(rowsByIdx.values()).sort((a, b) => a.idx - b.idx);
    if (sorted.length === 0) {
      card.classList.add('d-none');
      tbody.innerHTML = '';
      return;
    }

    card.classList.remove('d-none');
    const filtered = sorted.filter(rowMatchesFilter);
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="text-center text-muted py-4">Không có dòng nào thuộc bộ lọc hiện tại.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((r) => {
        const displayName = r.username || r.label || `Cookie #${r.idx}`;
        const subMeta = [];
        if (r.affiliateId) subMeta.push(`Aff: ${r.affiliateId}`);
        if (r.label && r.username && r.label !== r.username) subMeta.push(`Nhãn: ${r.label}`);
        return `
          <tr data-mcn-idx="${r.idx}">
            <td class="text-muted fw-semibold">${r.idx}</td>
            <td>
              <div class="fw-semibold text-dark">${escapeHtml(displayName)}</div>
              ${subMeta.length ? `<div class="small text-muted">${escapeHtml(subMeta.join(' • '))}</div>` : ''}
              <div class="small text-muted text-truncate" style="max-width: 205px; font-family: monospace; font-size: 0.72rem;" title="${escapeHtml(r.cookiePreview || '')}">
                ${escapeHtml(r.cookiePreview || '')}
              </div>
            </td>
            <td>${renderStatusBadge(r)}</td>
            <td>${renderMcnDetails(r)}</td>
            <td class="text-center">${renderActionCell(r)}</td>
          </tr>
        `;
      })
      .join('');
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startPolling(modeLabel) {
    stopPolling();
    const progCard = document.getElementById('mcnJoinProgressCard');
    if (progCard) progCard.classList.remove('d-none');

    const pollOnce = async () => {
      try {
        const res = await fetch(`/api/mcn-join/status?since=${nextResultIndex}`);
        const data = await res.json();
        if (!data.success) return;

        if (currentJobId && data.jobId !== currentJobId) return;
        currentJobId = data.jobId;

        if (Array.isArray(data.results) && data.results.length > 0) {
          nextResultIndex = data.nextIndex || nextResultIndex + data.results.length;
          for (const item of data.results) {
            rowsByIdx.set(item.idx, item);
          }
          updateStatsFromRows();
          renderResultsTable();
        }

        const total = data.total || 0;
        const done = data.done || 0;
        const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;

        const bar = document.getElementById('mcnJoinProgressBar');
        const counter = document.getElementById('mcnJoinCounterText');
        const statusTxt = document.getElementById('mcnJoinStatusText');

        if (bar) {
          bar.style.width = pct + '%';
          bar.classList.toggle('progress-bar-animated', !!data.running);
          bar.classList.toggle('bg-success', !data.running);
          bar.classList.toggle('bg-danger', !!data.running);
        }
        if (counter) counter.textContent = `${done} / ${total} (${pct}%)`;
        if (statusTxt) {
          if (data.running) {
            statusTxt.innerHTML = `<span class="spinner-border spinner-border-sm text-danger me-2"></span>${escapeHtml(modeLabel)} (${escapeHtml(COUNTRY_LABELS[data.country] || data.country.toUpperCase())})...`;
          } else {
            const stoppedNote = data.stopRequested ? ' (đã dừng sớm)' : '';
            statusTxt.innerHTML = `<i class="bi bi-check-circle-fill text-success me-1"></i>Hoàn tất ${escapeHtml(modeLabel)}${stoppedNote} — Thị trường: <strong>${escapeHtml((data.country || '').toUpperCase())}</strong>`;
          }
        }

        if (!data.running) {
          stopPolling();
          setButtonsBusy(false);
          updateStatsFromRows();
          renderResultsTable();
          if (data.mode === 'accept') {
            showToast(`Hoàn tất Tham gia MCN: thành công ${data.stats?.joined || 0}/${total}`, 'success');
          } else {
            showToast(`Đã kiểm tra xong ${done}/${total} cookie — tìm thấy ${data.stats?.hasInvitation || 0} tài khoản có lời mời MCN`, 'success');
          }
        }
      } catch (e) {
        console.error('Poll MCN join status error:', e);
      }
    };

    pollOnce();
    pollTimer = setInterval(pollOnce, 900);
  }

  window.selectMcnJoinCountry = function (code) {
    selectedCountry = String(code || 'vn').toLowerCase();
    try {
      localStorage.setItem('mcn_join_country', selectedCountry);
    } catch (_) {}
    document.querySelectorAll('#mcnJoinCountryGrid .mcn-country-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-country') === selectedCountry);
    });
  };

  window.updateMcnJoinLineCount = function () {
    const cnt = countNonEmptyLines(getRawCookiesText());
    const el = document.getElementById('mcnJoinLineCount');
    if (el) el.textContent = `${cnt} dòng cookie`;
  };

  window.loadMcnCookiesFromFile = function (input) {
    const file = input?.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function (ev) {
      const textarea = document.getElementById('mcnJoinCookiesInput');
      if (textarea) {
        textarea.value = String(ev.target?.result || '');
        window.updateMcnJoinLineCount();
        showToast(`Đã nạp ${countNonEmptyLines(textarea.value)} dòng cookie từ ${file.name}`, 'info');
      }
      input.value = '';
    };
    reader.readAsText(file, 'UTF-8');
  };

  window.clearMcnJoinCookies = function () {
    const textarea = document.getElementById('mcnJoinCookiesInput');
    if (textarea) textarea.value = '';
    window.updateMcnJoinLineCount();
  };

  window.setMcnJoinFilter = function (filter) {
    currentFilter = filter || 'all';
    document.querySelectorAll('#mcnJoinStatsBar .mcn-stat-pill').forEach((el) => {
      el.classList.toggle('active-filter', el.getAttribute('data-filter') === currentFilter);
    });
    renderResultsTable();
  };

  window.startMcnCheckInvitations = async function () {
    const cookiesText = getRawCookiesText().trim();
    if (!cookiesText) {
      showToast('Vui lòng nhập ít nhất 1 cookie (mỗi dòng 1 cookie)', 'warning');
      return;
    }

    rowsByIdx = new Map();
    nextResultIndex = 0;
    currentFilter = 'all';
    window.setMcnJoinFilter('all');
    updateStatsFromRows();
    renderResultsTable();
    setButtonsBusy(true);

    try {
      const res = await fetch('/api/mcn-join/check', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain; charset=UTF-8' },
        body: JSON.stringify({
          country: selectedCountry,
          cookiesText
        })
      });
      const data = await res.json();
      if (!data.success) {
        setButtonsBusy(false);
        showToast(data.error || 'Không thể kiểm tra lời mời MCN', 'error');
        return;
      }

      lastCheckedTextHash = simpleHash(cookiesText);
      lastCheckedCountry = selectedCountry;
      currentJobId = data.jobId;
      startPolling('Kiểm tra lời mời MCN');
    } catch (err) {
      setButtonsBusy(false);
      showToast('Lỗi kết nối server: ' + err.message, 'error');
    }
  };

  window.startMcnJoinAll = async function () {
    const cookiesText = getRawCookiesText().trim();
    if (!cookiesText) {
      showToast('Vui lòng nhập ít nhất 1 cookie (mỗi dòng 1 cookie)', 'warning');
      return;
    }

    const sameBatchChecked =
      rowsByIdx.size > 0 &&
      lastCheckedTextHash === simpleHash(cookiesText) &&
      lastCheckedCountry === selectedCountry;

    let targets = null;
    if (sameBatchChecked) {
      targets = [];
      rowsByIdx.forEach((row) => {
        if (row.status === 'has_invitation' && row.joinStatus !== 'joined' && Array.isArray(row.invitations) && row.invitations.length > 0) {
          // Chọn lời mời mới đầu tiên (hoặc lời mời đầu tiên đang chờ)
          const preferred = row.invitations.find((x) => x.requestType === 'InvitationRequest') || row.invitations[0];
          targets.push({
            idx: row.idx,
            label: row.label,
            username: row.username,
            affiliateId: row.affiliateId,
            requestId: preferred.requestId,
            mcnId: preferred.mcnId,
            mcnName: preferred.mcnName,
            requestType: preferred.requestType || 'InvitationRequest',
            feeRatePercent: preferred.feeRatePercent,
            expiredTime: preferred.expiredTime,
            leftExpiredDays: preferred.leftExpiredDays
          });
        }
      });

      if (targets.length === 0) {
        showToast('Không có tài khoản nào đang có lời mời MCN chờ chấp nhận trong danh sách vừa check', 'warning');
        return;
      }

      if (!confirm(`Xác nhận tham gia MCN cho ${targets.length} tài khoản đang có lời mời (${selectedCountry.toUpperCase()})?`)) {
        return;
      }
    } else {
      const totalLines = countNonEmptyLines(cookiesText);
      if (!confirm(`Chưa bấm Check lời mời trước — tự động kiểm tra và chấp nhận lời mời MCN cho ${totalLines} cookie ở thị trường ${selectedCountry.toUpperCase()}?`)) {
        return;
      }
      rowsByIdx = new Map();
    }

    nextResultIndex = 0;
    setButtonsBusy(true);

    try {
      const payload = targets
        ? { country: selectedCountry, targets }
        : { country: selectedCountry, cookiesText };

      const res = await fetch('/api/mcn-join/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain; charset=UTF-8' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!data.success) {
        setButtonsBusy(false);
        showToast(data.error || 'Không thể tham gia MCN', 'error');
        return;
      }

      currentJobId = data.jobId;
      startPolling('Tham gia MCN');
    } catch (err) {
      setButtonsBusy(false);
      showToast('Lỗi kết nối server: ' + err.message, 'error');
    }
  };

  window.acceptSingleMcnInvitation = async function (idx, requestId, btnEl) {
    const row = rowsByIdx.get(Number(idx));
    const inv = row?.invitations?.find((x) => String(x.requestId) === String(requestId));
    if (!row || !inv) {
      showToast('Không tìm thấy thông tin lời mời — vui lòng Check lời mời lại', 'warning');
      return;
    }

    const mcnName = inv.mcnName || `MCN #${inv.mcnId}`;
    const mcnId = inv.mcnId;
    const requestType = inv.requestType || 'InvitationRequest';

    if (!confirm(`Xác nhận chấp nhận lời mời từ "${mcnName}" cho dòng #${idx}?`)) {
      return;
    }

    const oldHtml = btnEl ? btnEl.innerHTML : '';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';
    }

    try {
      const res = await fetch('/api/mcn-join/accept-one', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idx,
          country: selectedCountry,
          requestId,
          mcnId,
          requestType
        })
      });
      const data = await res.json();
      if (data.success) {
        row.status = 'joined';
        row.joinStatus = 'joined';
        row.joinedMcnName = mcnName;
        row.message = `Đã tham gia MCN: ${mcnName}`;
        rowsByIdx.set(row.idx, row);
        updateStatsFromRows();
        renderResultsTable();
        showToast(`Dòng #${idx}: Đã tham gia MCN ${mcnName} thành công!`, 'success');
      } else {
        row.joinStatus = 'failed';
        row.message = data.message || 'Chấp nhận thất bại';
        rowsByIdx.set(row.idx, row);
        updateStatsFromRows();
        renderResultsTable();
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.innerHTML = oldHtml;
        }
        showToast(`Dòng #${idx} lỗi: ${data.message || 'Thất bại'}`, 'error');
      }
    } catch (err) {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.innerHTML = oldHtml;
      }
      showToast('Lỗi kết nối: ' + err.message, 'error');
    }
  };

  window.stopMcnJoinBatch = async function () {
    try {
      await fetch('/api/mcn-join/stop', { method: 'POST' });
      showToast('Đã gửi yêu cầu dừng tiến trình MCN', 'warning');
    } catch (e) {
      showToast('Lỗi dừng tiến trình: ' + e.message, 'error');
    }
  };

  window.copyMcnJoinReport = function () {
    const sorted = Array.from(rowsByIdx.values()).sort((a, b) => a.idx - b.idx);
    const lines = sorted.map((r) => {
      const name = r.username || r.label || `Cookie#${r.idx}`;
      const st = r.joinStatus === 'joined' ? 'DA_THAM_GIA' : r.status.toUpperCase();
      return `${r.idx}\t${name}\t${r.affiliateId || ''}\t${st}\t${r.message || ''}`;
    });
    navigator.clipboard.writeText(lines.join('\n')).then(
      () => showToast(`Đã copy báo cáo ${lines.length} dòng vào clipboard`, 'success'),
      () => showToast('Không thể copy vào clipboard', 'error')
    );
  };

  document.addEventListener('DOMContentLoaded', () => {
    try {
      const saved = localStorage.getItem('mcn_join_country');
      if (saved && COUNTRY_LABELS[saved]) {
        window.selectMcnJoinCountry(saved);
      }
    } catch (_) {}
    window.updateMcnJoinLineCount();
  });
})();
