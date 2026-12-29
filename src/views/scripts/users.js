// === User proxy inline edit ===
function toggleEditUserProxy(userId, currentProxy) {
  document.getElementById('proxyUserDisplay_' + userId).classList.add('d-none');
  document.getElementById('proxyUserEdit_' + userId).classList.remove('d-none');
  document.getElementById('proxyUserInput_' + userId).value = currentProxy || '';
  document.getElementById('proxyUserInput_' + userId).focus();
}
function cancelEditUserProxy(userId) {
  document.getElementById('proxyUserDisplay_' + userId).classList.remove('d-none');
  document.getElementById('proxyUserEdit_' + userId).classList.add('d-none');
}
function saveUserProxy(userId) {
  const proxy = document.getElementById('proxyUserInput_' + userId).value.trim();
  fetch(`/api/users/${userId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ proxy }),
  })
    .then(res => res.json())
    .then(data => {
      if (data.success) {
        showToast('Cập nhật proxy thành công', 'success');
        loadUsers();
      } else {
        showToast(data.message || 'Lỗi', 'error');
      }
    })
    .catch(() => showToast('Lỗi kết nối', 'error'));
}

function saveUserCountry(userId, country, selectEl) {
  fetch(`/api/users/${userId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ country }),
  })
    .then(res => res.json())
    .then(data => {
      if (data.success) {
        showToast('Cập nhật quốc gia thành công', 'success');
        if (selectEl) {
          const row = selectEl.closest('tr.user-row');
          if (row) {
            row.dataset.country = country;
            filterUsers();
          }
        } else {
          loadUsers();
        }
      } else {
        showToast(data.message || 'Lỗi', 'error');
      }
    })
    .catch(() => showToast('Lỗi kết nối', 'error'));
}

function filterUsers() {
  const searchInput = document.getElementById('userSearchInput');
  const countryFilter = document.getElementById('userCountryFilter');
  const mcnFilter = document.getElementById('userMcnFilter');
  const commFilter = document.getElementById('userCommFilter');
  const query = (searchInput ? searchInput.value : '').trim().toLowerCase();
  const selectedCountry = countryFilter ? countryFilter.value : 'all';
  const selectedMcn = mcnFilter ? mcnFilter.value : 'all';
  const selectedComm = commFilter ? commFilter.value : 'all';

  const rows = document.querySelectorAll('#userTableBody tr.user-row');
  let visibleCount = 0;

  rows.forEach((row) => {
    const country = (row.dataset.country || 'vn').toLowerCase();
    const mcnState = (row.dataset.mcnState || 'unchecked').toLowerCase();
    const commState = (row.dataset.commState || 'unchecked').toLowerCase();
    const username = (row.dataset.username || '').toLowerCase();
    const shopeeUsername = (row.dataset.shopeeUsername || '').toLowerCase();
    const affiliateId = (row.dataset.affiliateId || '').toLowerCase();
    const proxy = (row.dataset.proxy || '').toLowerCase();
    const cookie = (row.querySelector('input[readonly]')?.value || '').toLowerCase();

    const matchCountry = selectedCountry === 'all' || country === selectedCountry;
    const matchMcn =
      selectedMcn === 'all' ||
      (selectedMcn === 'expiring' && mcnState === 'expiring') ||
      (selectedMcn === 'active' && (mcnState === 'active' || mcnState === 'expiring')) ||
      (selectedMcn === 'none' && (mcnState === 'none' || mcnState === 'unchecked')) ||
      (selectedMcn === 'captcha' && (mcnState === 'captcha' || row.dataset.mcnCaptcha === '1'));
    const matchComm =
      selectedComm === 'all' ||
      (selectedComm === 'yes' && commState === 'yes') ||
      (selectedComm === 'no' && commState !== 'yes');
    const matchQuery = !query || username.includes(query) || shopeeUsername.includes(query) || affiliateId.includes(query) || proxy.includes(query) || cookie.includes(query);

    if (matchCountry && matchMcn && matchComm && matchQuery) {
      row.classList.remove('d-none');
      visibleCount++;
      const indexCell = row.querySelector('.user-index');
      if (indexCell) indexCell.textContent = visibleCount;
    } else {
      row.classList.add('d-none');
    }
  });

  const summaryBadge = document.getElementById('userCountSummary');
  if (summaryBadge) {
    if (selectedCountry === 'all' && selectedMcn === 'all' && selectedComm === 'all' && !query) {
      summaryBadge.textContent = `Tổng: ${rows.length} tài khoản`;
    } else {
      summaryBadge.textContent = `Hiển thị: ${visibleCount} / ${rows.length} tài khoản`;
    }
  }
}

function toggleUserActive(userId, isActive, username) {
  fetch(`/api/users/${userId}/active`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ is_active: isActive }),
  })
    .then(res => res.json())
    .then(data => {
      if (data.success) {
        const msg = isActive
          ? `Đã kích hoạt tài khoản ${username || ''}`
          : `Đã TẮT kích hoạt tài khoản ${username || ''}`;
        showToast(msg, isActive ? 'success' : 'warning');
      } else {
        showToast(data.message || 'Lỗi cập nhật trạng thái kích hoạt', 'error');
      }
    })
    .catch(() => showToast('Lỗi kết nối khi cập nhật trạng thái', 'error'));
}

function exportUsersJson() {
  const a = document.createElement('a');
  a.href = '/api/users/export-json';
  a.download = '';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  showToast('Đang tải file JSON...', 'success');
}

const EXPORT_USERNAME_COUNTRY_LABELS = {
  all: '🌍 Xuất tất cả quốc gia',
  vn: '🇻🇳 Việt Nam (vn)',
  ph: '🇵🇭 Philippines (ph)',
  id: '🇮🇩 Indonesia (id)',
  my: '🇲🇾 Malaysia (my)',
  th: '🇹🇭 Thái Lan (th)',
  sg: '🇸🇬 Singapore (sg)',
  br: '🇧🇷 Brazil (br)',
  ar: '🇦🇷 Argentina (ar)',
  mx: '🇲🇽 México (mx)',
  tw: '🇹🇼 Đài Loan (tw)',
};

function getExportUsernamesList(countryFilter = 'all', activeFilter = 'all', mcnFilter = 'all') {
  const rows = document.querySelectorAll('#userTableBody tr.user-row');
  const usernames = [];
  rows.forEach((row) => {
    const country = (row.dataset.country || 'vn').toLowerCase();
    const activeSwitch = row.querySelector('.user-active-switch');
    const isActive = activeSwitch ? activeSwitch.checked : true;
    const mcnState = (row.dataset.mcnState || 'unchecked').toLowerCase();
    if (countryFilter !== 'all' && country !== countryFilter) return;
    if (activeFilter === 'active' && !isActive) return;
    if (mcnFilter === 'none' && !(mcnState === 'none' || mcnState === 'unchecked')) return;

    const rawName = (
      row.dataset.usernameRaw ||
      row.querySelector('td:nth-child(3) strong')?.textContent ||
      ''
    ).trim();
    if (rawName) usernames.push(rawName);
  });
  return usernames;
}

function showExportUsernamesModal() {
  const countrySelect = document.getElementById('exportUsernameCountry');
  if (countrySelect) {
    const counts = { all: 0 };
    document.querySelectorAll('#userTableBody tr.user-row').forEach((row) => {
      const c = (row.dataset.country || 'vn').toLowerCase();
      counts.all++;
      counts[c] = (counts[c] || 0) + 1;
    });

    const pageCountryFilter = document.getElementById('userCountryFilter');
    const prevValue = pageCountryFilter ? pageCountryFilter.value : 'all';

    // Giữ đầy đủ danh sách quốc gia + bổ sung nếu DB có mã quốc gia khác
    const knownCodes = Object.keys(EXPORT_USERNAME_COUNTRY_LABELS);
    const extraCodes = Object.keys(counts).filter((c) => !knownCodes.includes(c));
    const orderedCodes = [...knownCodes, ...extraCodes];

    countrySelect.innerHTML = '';
    orderedCodes.forEach((code) => {
      const cnt = counts[code] || 0;
      if (code !== 'all' && cnt === 0 && !knownCodes.includes(code)) return;
      const opt = document.createElement('option');
      opt.value = code;
      const baseLabel = EXPORT_USERNAME_COUNTRY_LABELS[code] || code.toUpperCase();
      opt.textContent = `${baseLabel} (${cnt})`;
      countrySelect.appendChild(opt);
    });

    countrySelect.value = orderedCodes.includes(prevValue) ? prevValue : 'all';
  }

  const pageMcnFilter = document.getElementById('userMcnFilter');
  const mcnAllRadio = document.getElementById('exportMcnAll');
  const mcnNoneRadio = document.getElementById('exportMcnNone');
  if (mcnAllRadio && mcnNoneRadio) {
    if (pageMcnFilter && pageMcnFilter.value === 'none') {
      mcnNoneRadio.checked = true;
    } else {
      mcnAllRadio.checked = true;
    }
  }

  updateExportUsernamesPreview();
  const modalEl = document.getElementById('exportUsernamesModal');
  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
  modal.show();
}

function updateExportUsernamesPreview() {
  const countryEl = document.getElementById('exportUsernameCountry');
  const activeRadio = document.querySelector('input[name="exportUsernameActive"]:checked');
  const mcnRadio = document.querySelector('input[name="exportUsernameMcn"]:checked');
  const previewEl = document.getElementById('exportUsernamePreview');
  const badgeEl = document.getElementById('exportUsernameCountBadge');
  const copyBtn = document.getElementById('btnCopyExportUsernames');
  const dlBtn = document.getElementById('btnDownloadExportUsernames');

  const country = countryEl ? countryEl.value : 'all';
  const activeScope = activeRadio ? activeRadio.value : 'active';
  const mcnScope = mcnRadio ? mcnRadio.value : 'all';
  const list = getExportUsernamesList(country, activeScope, mcnScope);

  if (badgeEl) {
    badgeEl.textContent = `${list.length} tài khoản`;
    badgeEl.className = list.length > 0 ? 'badge bg-primary' : 'badge bg-secondary';
  }
  if (previewEl) {
    previewEl.value = list.join('\n');
  }
  if (copyBtn) copyBtn.disabled = list.length === 0;
  if (dlBtn) dlBtn.disabled = list.length === 0;
}

function copyExportedUsernames() {
  const previewEl = document.getElementById('exportUsernamePreview');
  const text = previewEl ? previewEl.value : '';
  if (!text) {
    showToast('Không có username nào để copy', 'warning');
    return;
  }
  const count = text.split('\n').length;
  const fallbackCopy = () => {
    previewEl.focus();
    previewEl.select();
    document.execCommand('copy');
    showToast(`Đã copy ${count} username vào clipboard`, 'success');
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard
      .writeText(text)
      .then(() => showToast(`Đã copy ${count} username vào clipboard`, 'success'))
      .catch(fallbackCopy);
  } else {
    fallbackCopy();
  }
}

function downloadExportedUsernames() {
  const countryEl = document.getElementById('exportUsernameCountry');
  const activeRadio = document.querySelector('input[name="exportUsernameActive"]:checked');
  const mcnRadio = document.querySelector('input[name="exportUsernameMcn"]:checked');
  const country = countryEl ? countryEl.value : 'all';
  const activeScope = activeRadio ? activeRadio.value : 'active';
  const mcnScope = mcnRadio ? mcnRadio.value : 'all';
  const list = getExportUsernamesList(country, activeScope, mcnScope);

  if (list.length === 0) {
    showToast('Không có username nào để xuất', 'warning');
    return;
  }

  const content = list.join('\r\n') + '\r\n';
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const suffixActive = activeScope === 'active' ? 'kich_hoat' : 'tat_ca';
  const suffixMcn = mcnScope === 'none' ? '_chua_mcn' : '';
  a.href = url;
  a.download = `usernames_${country}_${suffixActive}${suffixMcn}_${list.length}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Đã xuất ${list.length} username ra file .txt`, 'success');
}

function getExportNameCookieList(countryFilter = 'all', activeFilter = 'all') {
  const rows = document.querySelectorAll('#userTableBody tr.user-row');
  const lines = [];
  rows.forEach((row) => {
    const country = (row.dataset.country || 'vn').toLowerCase();
    const activeSwitch = row.querySelector('.user-active-switch');
    const isActive = activeSwitch ? activeSwitch.checked : true;
    if (countryFilter !== 'all' && country !== countryFilter) return;
    if (activeFilter === 'active' && !isActive) return;

    const rawName = (
      row.dataset.usernameRaw ||
      row.querySelector('td:nth-child(3) strong')?.textContent ||
      ''
    ).trim();
    const cookieInput = row.querySelector('input[id^="userCookieInput_"]');
    const rawCookie = (
      cookieInput?.value ||
      row.querySelector('button[data-cookie]')?.getAttribute('data-cookie') ||
      ''
    )
      .replace(/[\r\n]+/g, ' ')
      .trim();

    if (rawName) {
      lines.push(`${rawName}|${rawCookie}`);
    }
  });
  return lines;
}

function showExportNameCookieModal() {
  const countrySelect = document.getElementById('exportNameCookieCountry');
  if (countrySelect) {
    const counts = { all: 0 };
    document.querySelectorAll('#userTableBody tr.user-row').forEach((row) => {
      const c = (row.dataset.country || 'vn').toLowerCase();
      counts.all++;
      counts[c] = (counts[c] || 0) + 1;
    });

    const pageCountryFilter = document.getElementById('userCountryFilter');
    const prevValue = pageCountryFilter ? pageCountryFilter.value : 'all';

    const knownCodes = Object.keys(EXPORT_USERNAME_COUNTRY_LABELS);
    const extraCodes = Object.keys(counts).filter((c) => !knownCodes.includes(c));
    const orderedCodes = [...knownCodes, ...extraCodes];

    countrySelect.innerHTML = '';
    orderedCodes.forEach((code) => {
      const cnt = counts[code] || 0;
      if (code !== 'all' && cnt === 0 && !knownCodes.includes(code)) return;
      const opt = document.createElement('option');
      opt.value = code;
      const baseLabel = EXPORT_USERNAME_COUNTRY_LABELS[code] || code.toUpperCase();
      opt.textContent = `${baseLabel} (${cnt})`;
      countrySelect.appendChild(opt);
    });

    countrySelect.value = orderedCodes.includes(prevValue) ? prevValue : 'all';
  }

  updateExportNameCookiePreview();
  const modalEl = document.getElementById('exportNameCookieModal');
  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
  modal.show();
}

function updateExportNameCookiePreview() {
  const countryEl = document.getElementById('exportNameCookieCountry');
  const activeRadio = document.querySelector('input[name="exportNameCookieActive"]:checked');
  const previewEl = document.getElementById('exportNameCookiePreview');
  const badgeEl = document.getElementById('exportNameCookieCountBadge');
  const copyBtn = document.getElementById('btnCopyExportNameCookie');
  const dlBtn = document.getElementById('btnDownloadExportNameCookie');

  const country = countryEl ? countryEl.value : 'all';
  const activeScope = activeRadio ? activeRadio.value : 'active';
  const list = getExportNameCookieList(country, activeScope);

  if (badgeEl) {
    badgeEl.textContent = `${list.length} tài khoản`;
    badgeEl.className = list.length > 0 ? 'badge bg-primary' : 'badge bg-secondary';
  }
  if (previewEl) {
    previewEl.value = list.join('\n');
  }
  if (copyBtn) copyBtn.disabled = list.length === 0;
  if (dlBtn) dlBtn.disabled = list.length === 0;
}

function copyExportedNameCookies() {
  const previewEl = document.getElementById('exportNameCookiePreview');
  const text = previewEl ? previewEl.value : '';
  if (!text) {
    showToast('Không có dữ liệu tên|cookie nào để copy', 'warning');
    return;
  }
  const count = text.split('\n').length;
  const fallbackCopy = () => {
    previewEl.focus();
    previewEl.select();
    document.execCommand('copy');
    showToast(`Đã copy ${count} tài khoản (tên|cookie) vào clipboard`, 'success');
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard
      .writeText(text)
      .then(() => showToast(`Đã copy ${count} tài khoản (tên|cookie) vào clipboard`, 'success'))
      .catch(fallbackCopy);
  } else {
    fallbackCopy();
  }
}

function downloadExportedNameCookies() {
  const countryEl = document.getElementById('exportNameCookieCountry');
  const activeRadio = document.querySelector('input[name="exportNameCookieActive"]:checked');
  const country = countryEl ? countryEl.value : 'all';
  const activeScope = activeRadio ? activeRadio.value : 'active';
  const list = getExportNameCookieList(country, activeScope);

  if (list.length === 0) {
    showToast('Không có dữ liệu tên|cookie nào để xuất', 'warning');
    return;
  }

  const content = list.join('\r\n') + '\r\n';
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const suffixActive = activeScope === 'active' ? 'kich_hoat' : 'tat_ca';
  a.href = url;
  a.download = `name_cookie_${country}_${suffixActive}_${list.length}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Đã xuất ${list.length} tài khoản (tên|cookie) ra file .txt`, 'success');
}

function showImportJsonModal() {
  const modal = new bootstrap.Modal(document.getElementById('importJsonModal'));
  modal.show();
}

function showAddModal() {
  const modal = new bootstrap.Modal(document.getElementById('addModal'));
  modal.show();
}

function editUser(id, username, cookie, proxy, country) {
  const modal = new bootstrap.Modal(document.getElementById('editModal'));
  document.getElementById('editForm').action = `/users/${id}`;
  document.getElementById('editUsername').value = username;
  document.getElementById('editCookie').value = cookie;
  document.getElementById('editProxy').value = proxy || '';
  document.getElementById('editCountry').value = country || 'vn';
  modal.show();
}

function showImportModal() {
  const modal = new bootstrap.Modal(document.getElementById('importModal'));
  modal.show();
}

function showBulkThreadModal() {
  const selectedUsers = document.querySelectorAll('.user-checkbox:checked');
  if (selectedUsers.length === 0) {
    showToast('Vui lòng chọn ít nhất một người dùng', 'warning');
    return;
  }
  const modal = new bootstrap.Modal(document.getElementById('bulkThreadModal'));
  modal.show();
}

function toggleAllUsers(checkbox) {
  const userCheckboxes = document.querySelectorAll(
    '#userTableBody tr.user-row:not(.d-none) .user-checkbox:not(:disabled)'
  );
  userCheckboxes.forEach((box) => {
    box.checked = checkbox.checked;
  });
}

function deleteSelectedUsers() {
  const selectedCheckboxes = document.querySelectorAll(
    '#userTableBody tr.user-row:not(.d-none) .user-checkbox:checked'
  );
  if (selectedCheckboxes.length === 0) {
    showToast('Vui lòng chọn ít nhất một người dùng để xóa', 'warning');
    return;
  }

  const userIds = Array.from(selectedCheckboxes).map((box) => box.dataset.userId);

  if (
    !confirm(
      `Bạn có chắc chắn muốn xóa ${userIds.length} người dùng đã chọn? Thao tác này không thể hoàn tác!`
    )
  ) {
    return;
  }

  fetch('/api/users/delete-batch', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ userIds }),
  })
    .then((response) => response.json())
    .then((data) => {
      if (data.success) {
        loadUsers();
        loadThreads();
        const selectAll = document.getElementById('selectAllUsers');
        if (selectAll) selectAll.checked = false;
        showToast(data.message || 'Đã xóa người dùng thành công', 'success');
      } else {
        showToast(data.message || 'Xóa người dùng thất bại', 'error');
      }
    })
    .catch((error) => {
      console.error('Error:', error);
      showToast('Lỗi kết nối khi xóa người dùng', 'error');
    });
}

function deleteAllUsers() {
  const totalRows = document.querySelectorAll('#userTableBody tr.user-row').length;
  if (totalRows === 0) {
    showToast('Danh sách người dùng hiện đang trống', 'info');
    return;
  }

  if (
    !confirm(
      `CẢNH BÁO: Bạn có chắc chắn muốn xóa TOÀN BỘ (${totalRows}) tài khoản người dùng không? Thao tác này sẽ xóa sạch tài khoản và các luồng/nhiệm vụ liên quan!`
    )
  ) {
    return;
  }

  fetch('/api/users/delete-all', {
    method: 'DELETE',
    headers: {
      Accept: 'application/json',
    },
  })
    .then((response) => response.json())
    .then((data) => {
      if (data.success) {
        loadUsers();
        loadThreads();
        const selectAll = document.getElementById('selectAllUsers');
        if (selectAll) selectAll.checked = false;
        showToast(data.message || 'Đã xóa toàn bộ người dùng', 'success');
      } else {
        showToast(data.message || 'Lỗi khi xóa người dùng', 'error');
      }
    })
    .catch((error) => {
      console.error('Error:', error);
      showToast('Lỗi kết nối khi xóa toàn bộ người dùng', 'error');
    });
}

function confirmDeleteUser(userId) {
  if (confirm('Bạn có chắc chắn muốn xóa người dùng này không?')) {
    fetch(`/api/users/${userId}`, {
      method: 'DELETE',
      headers: {
        Accept: 'application/json',
      },
    })
      .then((response) => {
        if (!response.ok) {
          throw new Error('Phản hồi mạng không thành công');
        }
        return response.json();
      })
      .then((data) => {
        if (data.success) {
          loadUsers();
          loadThreads();
          showToast('Xóa người dùng thành công', 'success');
        } else {
          showToast(data.message || 'Xóa người dùng không thành công', 'error');
        }
      })
      .catch((error) => {
        console.error('Error:', error);
        showToast('Lỗi khi xóa người dùng', 'error');
      });
  }
  return false;
}

function loadUsers() {
  fetch('/')
    .then((response) => response.text())
    .then((html) => {
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, 'text/html');
      const userTableBody = document.getElementById('userTableBody') || document.querySelector('table tbody');
      const newUserTableBody = doc.getElementById('userTableBody') || doc.querySelector('table tbody');
      if (userTableBody && newUserTableBody) {
        userTableBody.innerHTML = newUserTableBody.innerHTML;
      }

      // Update the user select dropdown in the thread creation modal
      const userSelect = document.getElementById('userSelectForThread');
      const newUserSelect = doc.getElementById('userSelectForThread');
      if (userSelect && newUserSelect) {
        userSelect.innerHTML = newUserSelect.innerHTML;
      }

      // Re-attach event listeners and update delete buttons
      updateUserTableDeleteButtons();
      filterUsers();
    })
    .catch((error) => {
      console.error('Error:', error);
      showToast('Tải lại danh sách người dùng không thành công', 'error');
    });
}

function updateUserTableDeleteButtons() {
  const deleteButtons = document.querySelectorAll(
    'form[action^="/users/"][action$="/delete"]'
  );
  deleteButtons.forEach((form) => {
    const userId = form.action.split('/')[2];
    form.removeAttribute('onsubmit');
    form
      .querySelector('button')
      .setAttribute('onclick', `confirmDeleteUser(${userId})`);
  });
}

// Event Listeners for User Management
document.addEventListener('DOMContentLoaded', () => {
  // Add user form submission
  document
    .querySelector('form[action="/users"]')
    .addEventListener('submit', function (event) {
      event.preventDefault();
      const formData = new FormData(this);

      fetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          username: formData.get('username'),
          cookie: formData.get('cookie'),
          proxy: formData.get('proxy') || '',
          country: formData.get('country') || 'vn',
        }),
        headers: {
          'Content-Type': 'application/json',
        },
      })
        .then((response) => response.json())
        .then((data) => {
          if (data.success) {
            loadUsers();
            showToast(data.message, 'success');
            const modal = bootstrap.Modal.getInstance(
              document.getElementById('addModal')
            );
            modal.hide();
          } else {
            showToast(data.message, 'error');
          }
        })
        .catch((error) => {
          console.error('Error:', error);
          showToast('Đã xảy ra lỗi', 'error');
        });
    });

  // Edit user form submission
  document
    .getElementById('editForm')
    .addEventListener('submit', function (event) {
      event.preventDefault();
      const userId = this.action.split('/').pop();
      const formData = new FormData(this);

      fetch(`/api/users/${userId}`, {
        method: 'PUT',
        body: JSON.stringify({
          username: formData.get('username'),
          cookie: formData.get('cookie'),
          proxy: formData.get('proxy') || '',
          country: formData.get('country') || 'vn',
        }),
        headers: {
          'Content-Type': 'application/json',
        },
      })
        .then((response) => response.json())
        .then((data) => {
          if (data.success) {
            loadUsers();
            showToast(data.message, 'success');
            const modal = bootstrap.Modal.getInstance(
              document.getElementById('editModal')
            );
            modal.hide();
          } else {
            showToast(data.message, 'error');
          }
        })
        .catch((error) => {
          console.error('Error:', error);
          showToast('Đã xảy ra lỗi', 'error');
        });
    });

  // Import users form submission
  document
    .getElementById('importForm')
    .addEventListener('submit', function (event) {
      event.preventDefault();

      const formData = new FormData(this);

      fetch('/api/users/import-txt', {
        method: 'POST',
        body: formData,
      })
        .then((response) => response.json())
        .then((data) => {
          if (data.success) {
            showToast(
              `Đã cập nhật ${data.results.skipped} người dùng, thêm mới ${data.results.successful}`,
              'success'
            );
            loadUsers();
            const modal = bootstrap.Modal.getInstance(
              document.getElementById('importModal')
            );
            modal.hide();
          } else {
            showToast(data.message, 'error');
          }
        })
        .catch((error) => {
          console.error('Error:', error);
          showToast('Đã xảy ra lỗi trong quá trình nhập', 'error');
        });
    });

  // Bulk thread creation
  document
    .getElementById('bulkThreadForm')
    .addEventListener('submit', async function (event) {
      event.preventDefault();

      const selectedUsers = Array.from(
        document.querySelectorAll('.user-checkbox:checked')
      ).map((checkbox) => checkbox.dataset.userId);

      const delay_min = parseInt(document.getElementById('bulkDelayMin').value) || 186;
      const delay_max = parseInt(document.getElementById('bulkDelayMax').value) || 245;
      const count_video_upload = parseInt(
        document.getElementById('bulkVideoCount').value
      );
      const proxy = document.getElementById('bulkProxy').value || null;
      const upload_mode = document.getElementById('bulkUploadMode').value;
      const auto_fill_products = document.getElementById('bulkAutoFillProducts').checked;
      const country = document.getElementById('bulkCountry')?.value || 'vn';

      try {
        const promises = selectedUsers.map((userId) =>
          fetch('/api/threads', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              userId: Number(userId),
              delay_min,
              delay_max,
              proxy,
              count_video_upload,
              upload_mode,
              auto_fill_products,
              country,
            }),
          })
        );

        await Promise.all(promises);

        loadUsers();
        loadThreads();
        const modal = bootstrap.Modal.getInstance(
          document.getElementById('bulkThreadModal')
        );
        modal.hide();
        showToast('Tạo luồng hàng loạt thành công', 'success');
      } catch (error) {
        console.error('Error:', error);
        showToast('Lỗi khi tạo luồng hàng loạt', 'error');
      }
    });

  // Import JSON form
  document.getElementById('importJsonForm')?.addEventListener('submit', function (event) {
    event.preventDefault();
    const formData = new FormData(this);

    fetch('/api/users/import-json', { method: 'POST', body: formData })
      .then(res => res.json())
      .then(data => {
        if (data.success) {
          showToast(data.message, 'success');
          loadUsers();
          bootstrap.Modal.getInstance(document.getElementById('importJsonModal'))?.hide();
        } else {
          showToast(data.message || 'Lỗi nhập JSON', 'error');
        }
      })
      .catch(() => showToast('Lỗi nhập JSON', 'error'));
  });

  // Initialize delete button event listeners
  updateUserTableDeleteButtons();
});

function assignRandomProxies() {
  const selectedCheckboxes = document.querySelectorAll('#userTableBody tr.user-row:not(.d-none) .user-checkbox:checked');
  let userIds = Array.from(selectedCheckboxes)
    .map(box => parseInt(box.dataset.userId, 10))
    .filter(id => !isNaN(id));

  // Nếu không tích chọn dòng nào -> tự lấy toàn bộ tài khoản đang hiển thị (backend chỉ chèn cho TK chưa có proxy)
  if (userIds.length === 0) {
    userIds = Array.from(document.querySelectorAll('#userTableBody tr.user-row:not(.d-none)'))
      .map(row => parseInt(row.dataset.userId, 10))
      .filter(id => !isNaN(id));
  }

  if (userIds.length === 0) {
    showToast('Không có tài khoản nào để chèn proxy', 'warning');
    return;
  }

  fetch('/api/users/assign-random-proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userIds })
  })
    .then(res => res.json())
    .then(data => {
      if (data.success) {
        const assignedCount = Number(data.assigned ?? 0);
        showToast(data.message || 'Chèn proxy thành công', assignedCount > 0 ? 'success' : 'info');
        if (assignedCount > 0) loadUsers();
      } else {
        showToast(data.error || 'Lỗi chèn proxy', 'error');
      }
    })
    .catch(() => showToast('Lỗi kết nối', 'error'));
}

function loginShopee(userId) {
  showToast('Đang khởi động trình duyệt Chrome để đăng nhập...', 'info');
  fetch('/api/users/login-shopee', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId })
  })
    .then(res => res.json())
    .then(data => {
      if (data.success) {
        showToast(data.message, 'success');
        loadUsers();
      } else {
        showToast(data.error || 'Đăng nhập không thành công', 'error');
      }
    })
    .catch(err => {
      console.error(err);
      showToast('Lỗi kết nối đến máy chủ', 'error');
    });
}

async function recoverSingleUserCookie(userId, btn) {
  const originalHtml = btn ? btn.innerHTML : '<i class="bi bi-key-fill"></i>';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm" style="width:12px;height:12px;"></span>';
  }

  try {
    const res = await fetch(`/api/users/${userId}/recover-cookie`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ interactive: true, autoStart: true })
    });
    const data = await res.json();
    if (data.success && data.openedOnly) {
      showToast(`🖐️ ${data.message}`, 'info');
      if (btn) {
        btn.disabled = false;
        btn.classList.remove('btn-outline-warning');
        btn.classList.add('btn-success');
        btn.title = 'Trình duyệt đang mở — Bấm lại vào đây (hoặc đóng trình duyệt) sau khi thao tác xong để lưu Cookie!';
        btn.innerHTML = '<i class="bi bi-check2-circle"></i> Lưu';
      }
      return;
    } else if (data.success) {
      const cookieInput = document.getElementById('userCookieInput_' + userId);
      if (cookieInput && data.cookie) {
        cookieInput.value = data.cookie;
      }
      showToast(`✅ ${data.message || `[${data.username}] Đã lưu Cookie mới qua ${data.method}!`}`, 'success');
      loadUsers();
      if (typeof loadThreads === 'function') loadThreads();
    } else {
      showToast(`❌ [${data.username || '#' + userId}] ${data.error || 'Không thể mở/lấy Cookie'}`, 'error');
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối khi thao tác APTMBrowser cho tài khoản #${userId}`, 'error');
  }
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = originalHtml;
  }
}

async function recoverUsersCookiesFromAptmBrowser(btn) {
  const selectedIds = Array.from(
    document.querySelectorAll('#userTableBody tr.user-row:not(.d-none) .user-checkbox:checked')
  )
    .map(cb => parseInt(cb.dataset.userId, 10))
    .filter(id => !isNaN(id));

  const originalHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Đang lấy Cookie...';
  }

  if (selectedIds.length > 0) {
    showToast(`🔑 Đang lấy lại Cookie từ APTMBrowser cho ${selectedIds.length} tài khoản đã chọn...`, 'info');
  } else {
    showToast('🔑 Đang quét và lấy lại Cookie từ APTMBrowser cho các tài khoản lỗi Cookie...', 'info');
  }

  try {
    const res = await fetch('/api/users/recover-cookies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userIds: selectedIds,
        forceAptmBrowser: false
      })
    });
    const data = await res.json();
    if (data.success) {
      showToast(`✅ ${data.message}`, data.recovered > 0 ? 'success' : 'info');
      loadUsers();
      if (typeof loadThreads === 'function') loadThreads();
    } else {
      showToast(`❌ ${data.error || 'Lỗi khi lấy Cookie hàng loạt'}`, 'error');
    }
  } catch (err) {
    showToast('❌ Lỗi kết nối khi lấy Cookie hàng loạt', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }
}
const recoverUsersCookiesFromGemLogin = recoverUsersCookiesFromAptmBrowser;

// === Kiểm tra hạn MCN cho từng tài khoản & hàng loạt ===
function formatMcnDateVN(endAtSec) {
  if (!endAtSec || Number(endAtSec) <= 0) return '';
  const d = new Date(Number(endAtSec) * 1000 + 7 * 3600 * 1000);
  return (
    String(d.getUTCDate()).padStart(2, '0') +
    '/' +
    String(d.getUTCMonth() + 1).padStart(2, '0') +
    '/' +
    d.getUTCFullYear()
  );
}

function updateUserMcnRowUI(item) {
  if (!item || !item.id) return;
  const cell = document.getElementById('userMcnCell_' + item.id);
  const row = document.querySelector(`#userTableBody tr.user-row[data-user-id="${item.id}"]`);
  if (!cell) return;

  const endAt = item.mcn_end_at ? Number(item.mcn_end_at) : 0;
  const daysLeft = endAt > 0 ? Math.floor((endAt * 1000 - Date.now()) / 86400000) : null;
  const isExpiring = daysLeft !== null && daysLeft < 7;
  const isCaptcha = item.mcn_status === 'captcha' || !!item.isCaptcha;
  const mcnState = isExpiring
    ? 'expiring'
    : endAt > 0
      ? 'active'
      : isCaptcha
        ? 'captcha'
        : item.mcn_status === 'none'
          ? 'none'
          : 'unchecked';

  if (row) {
    row.dataset.mcnState = mcnState;
    row.dataset.mcnCaptcha = isCaptcha ? '1' : '0';
    row.classList.toggle('mcn-expiring-row', isExpiring);
  }

  let bodyHtml = '';
  if (endAt > 0) {
    const dateStr = formatMcnDateVN(endAt);
    const label = daysLeft <= 0 ? 'Hết hạn' : `Còn ${daysLeft} ngày`;
    bodyHtml = `
      <div class="${isExpiring ? 'mcn-date-expiring' : 'fw-semibold text-dark'}">${dateStr}</div>
      <span class="${isExpiring ? 'mcn-badge-expiring' : 'mcn-badge-ok'}">${label}</span>
      ${isCaptcha ? '<div class="mt-1"><span class="badge bg-danger-subtle text-danger border border-danger-subtle" style="font-size:0.64rem;">🛡️ Captcha</span></div>' : ''}
    `;
    cell.title = isCaptcha
      ? `${item.mcn_name ? `MCN cũ: ${item.mcn_name} — ` : ''}${item.error || 'Cần giải Captcha (90309999)'}`
      : (item.mcn_name ? `MCN: ${item.mcn_name}` : 'Hạn MCN');
  } else if (isCaptcha) {
    const safeName = item.mcn_name
      ? String(item.mcn_name).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      : '';
    bodyHtml = `${safeName ? `<div class="small fw-semibold text-dark text-truncate" style="max-width: 95px;">${safeName}</div>` : ''}<span class="badge bg-danger-subtle text-danger border border-danger-subtle" style="font-size:0.68rem;">🛡️ Cần Captcha</span>`;
    cell.title = `${item.mcn_name ? `MCN (từ đơn): ${item.mcn_name} — ` : ''}${item.error || 'Cần giải Captcha (90309999) — Bấm biểu tượng mảnh ghép 🧩 để tự kéo Captcha (SPCap)'}`;
  } else if (item.mcn_status === 'none') {
    bodyHtml = '<span class="text-muted small">-</span>';
    cell.title = 'Không gắn MCN';
  } else {
    bodyHtml = '<span class="text-warning small">Lỗi KT</span>';
    cell.title = item.error ? `Lỗi: ${item.error}` : 'Lỗi kiểm tra hạn MCN';
  }

  cell.innerHTML = `
    <div class="d-flex align-items-center justify-content-between gap-1">
      <div>${bodyHtml}</div>
      <div class="d-flex flex-column gap-1 flex-shrink-0">
        <button type="button" class="mcn-refresh-btn" onclick="checkSingleUserMcn('${item.id}', this)" title="Kiểm tra hạn MCN">
          <i class="bi bi-arrow-clockwise"></i>
        </button>
        ${
          isCaptcha
            ? `<button type="button" class="mcn-refresh-btn text-warning" onclick="solveSingleUserMcnCaptcha('${item.id}', this)" title="Giải Captcha (SPCap) &amp; kiểm tra lại MCN">
                <i class="bi bi-puzzle-fill"></i>
              </button>`
            : ''
        }
      </div>
    </div>
  `;
  if (item.cookie) {
    const cookieInput = document.getElementById('userCookieInput_' + item.id);
    if (cookieInput) cookieInput.value = item.cookie;
  }
  if (item.affiliate_id && typeof updateAffiliateIdCellUI === 'function') {
    updateAffiliateIdCellUI(item.id, item.affiliate_id);
  }
  if (item.has_commission_30d !== undefined && item.has_commission_30d !== null && typeof updateCommissionCellUI === 'function') {
    updateCommissionCellUI(item.id, item.has_commission_30d, item.commission_orders_30d);
  }
}

async function solveSingleUserMcnCaptcha(userId, btn) {
  const originalHtml = btn ? btn.innerHTML : '<i class="bi bi-puzzle-fill"></i>';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm" style="width:11px;height:11px;"></span>';
  }
  showToast(`🧩 Đang kéo Captcha (SPCap) cho tài khoản #${userId}...`, 'info');
  try {
    const res = await fetch(`/api/users/${userId}/solve-mcn-captcha`, { method: 'POST' });
    const json = await res.json();
    if (json.success && json.data) {
      updateUserMcnRowUI(json.data);
      filterUsers();
      if (json.data.mcn_status === 'captcha' || json.data.isCaptcha) {
        showToast(`🛡️ ${json.data.username || '#' + userId}: ${json.data.error || 'Chưa vượt qua Captcha'}`, 'warning');
      } else if (json.data.error && !json.data.mcn_end_at) {
        showToast(`Lỗi sau khi giải Captcha (${json.data.username || '#' + userId}): ${json.data.error}`, 'warning');
      } else {
        showToast(`✅ Đã giải Captcha (SPCap) & cập nhật MCN cho ${json.data.username || '#' + userId}!`, 'success');
      }
      return;
    }
    showToast(json.error || 'Lỗi giải Captcha MCN', 'error');
  } catch (err) {
    showToast('Lỗi kết nối khi giải Captcha MCN', 'error');
  }
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = originalHtml;
  }
}

async function solveUsersMcnCaptcha(btn) {
  const selectedIds = Array.from(
    document.querySelectorAll('#userTableBody tr.user-row:not(.d-none) .user-checkbox:checked')
  )
    .map(cb => parseInt(cb.dataset.userId, 10))
    .filter(id => !isNaN(id));

  const captchaVisibleIds = Array.from(
    document.querySelectorAll('#userTableBody tr.user-row:not(.d-none)[data-mcn-captcha="1"]')
  )
    .map(row => parseInt(row.dataset.userId, 10))
    .filter(id => !isNaN(id));

  const targetIds = selectedIds.length > 0 ? selectedIds : captchaVisibleIds;
  if (targetIds.length === 0) {
    showToast('Không có tài khoản nào đang bị Cần giải Captcha (90309999) hoặc đang được chọn', 'warning');
    return;
  }

  if (!confirm(`Tự kéo Captcha (SPCap) & kiểm tra lại MCN cho ${targetIds.length} tài khoản?`)) {
    return;
  }

  const buttonEl = btn || document.getElementById('btnSolveMcnCaptcha');
  const originalHtml = buttonEl ? buttonEl.innerHTML : '<i class="bi bi-puzzle-fill me-1"></i>Giải Captcha MCN';
  if (buttonEl) {
    buttonEl.disabled = true;
    buttonEl.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>SPCap (0/${targetIds.length})`;
  }

  try {
    const startRes = await fetch('/api/users/check-mcn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userIds: targetIds, autoSolveCaptcha: true })
    });
    const startJson = await startRes.json();
    if (!startJson.success) {
      showToast(startJson.error || 'Không khởi động được giải Captcha MCN', 'error');
      if (buttonEl) {
        buttonEl.disabled = false;
        buttonEl.innerHTML = originalHtml;
      }
      return;
    }

    showToast(`🧩 Đang giải Captcha (SPCap) & check MCN cho ${startJson.total} tài khoản...`, 'info');
    let since = 0;
    if (Array.isArray(startJson.updates)) {
      startJson.updates.forEach(updateUserMcnRowUI);
      since = startJson.nextIndex || startJson.updates.length;
    }

    const pollOnce = async () => {
      try {
        const sRes = await fetch(`/api/users/mcn-status?since=${since}`);
        const sJson = await sRes.json();
        if (!sJson.success) return;

        if (Array.isArray(sJson.updates) && sJson.updates.length > 0) {
          sJson.updates.forEach(updateUserMcnRowUI);
          since = sJson.nextIndex || (since + sJson.updates.length);
        }

        if (buttonEl) {
          buttonEl.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>SPCap (${sJson.done}/${sJson.total})`;
        }

        if (!sJson.running) {
          clearInterval(_mcnPollTimer);
          _mcnPollTimer = null;
          if (buttonEl) {
            buttonEl.disabled = false;
            buttonEl.innerHTML = originalHtml;
          }
          filterUsers();
          showToast(
            `Xong Giải Captcha MCN (${sJson.done}/${sJson.total}): 🧩 đã giải ${sJson.captchaSolved || 0}, ${sJson.active} có MCN, ${sJson.none} chưa gắn, còn 🛡️ ${sJson.captcha} Captcha`,
            sJson.captcha > 0 ? 'warning' : 'success'
          );
        }
      } catch (_) {}
    };

    if (_mcnPollTimer) clearInterval(_mcnPollTimer);
    if (!startJson.running) {
      await pollOnce();
    } else {
      _mcnPollTimer = setInterval(pollOnce, 1200);
    }
  } catch (err) {
    showToast('Lỗi kết nối khi giải Captcha MCN', 'error');
    if (buttonEl) {
      buttonEl.disabled = false;
      buttonEl.innerHTML = originalHtml;
    }
  }
}

async function checkSingleUserMcn(userId, btn) {
  const originalHtml = btn ? btn.innerHTML : '<i class="bi bi-arrow-clockwise"></i>';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm" style="width:11px;height:11px;"></span>';
  }
  try {
    const res = await fetch(`/api/users/${userId}/check-mcn`, { method: 'POST' });
    const json = await res.json();
    if (json.success && json.data) {
      updateUserMcnRowUI(json.data);
      if (json.data.mcn_status === 'captcha' || json.data.isCaptcha) {
        showToast(`🛡️ ${json.data.username || '#' + userId}: ${json.data.error || 'Cần giải Captcha (90309999)'}`, 'warning');
      } else if (json.data.error && !json.data.mcn_end_at) {
        showToast(`Lỗi kiểm tra MCN (${json.data.username || '#' + userId}): ${json.data.error}`, 'warning');
      } else {
        showToast(`Đã cập nhật hạn MCN cho ${json.data.username || '#' + userId}`, 'success');
      }
      return;
    }
    showToast(json.error || 'Lỗi kiểm tra hạn MCN', 'error');
  } catch (err) {
    showToast('Lỗi kết nối khi kiểm tra hạn MCN', 'error');
  }
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = originalHtml;
  }
}

let _mcnPollTimer = null;

async function checkUsersMcn(btn) {
  const selectedIds = Array.from(
    document.querySelectorAll('#userTableBody tr.user-row:not(.d-none) .user-checkbox:checked')
  )
    .map(cb => parseInt(cb.dataset.userId, 10))
    .filter(id => !isNaN(id));

  const visibleIds = Array.from(
    document.querySelectorAll('#userTableBody tr.user-row:not(.d-none)')
  )
    .map(row => parseInt(row.dataset.userId, 10))
    .filter(id => !isNaN(id));

  const targetIds = selectedIds.length > 0 ? selectedIds : visibleIds;
  if (targetIds.length === 0) {
    showToast('Không có tài khoản nào để kiểm tra MCN', 'warning');
    return;
  }

  const buttonEl = btn || document.getElementById('btnCheckMcn');
  const originalHtml = buttonEl ? buttonEl.innerHTML : '<i class="bi bi-calendar-check me-1"></i>Kiểm Tra MCN';
  if (buttonEl) {
    buttonEl.disabled = true;
    buttonEl.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>KT MCN (0/${targetIds.length})`;
  }

  try {
    const startRes = await fetch('/api/users/check-mcn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userIds: targetIds })
    });
    const startJson = await startRes.json();
    if (!startJson.success) {
      showToast(startJson.error || 'Không khởi động được kiểm tra MCN', 'error');
      if (buttonEl) {
        buttonEl.disabled = false;
        buttonEl.innerHTML = originalHtml;
      }
      return;
    }

    if (startJson.alreadyRunning) {
      showToast(`Đang chạy kiểm tra MCN (${startJson.done}/${startJson.total})...`, 'info');
    } else {
      showToast(`Đang kiểm tra hạn MCN cho ${startJson.total} tài khoản...`, 'info');
    }

    let since = 0;
    if (Array.isArray(startJson.updates)) {
      startJson.updates.forEach(updateUserMcnRowUI);
      since = startJson.nextIndex || startJson.updates.length;
    }

    const pollOnce = async () => {
      try {
        const sRes = await fetch(`/api/users/mcn-status?since=${since}`);
        const sJson = await sRes.json();
        if (!sJson.success) return;

        if (Array.isArray(sJson.updates) && sJson.updates.length > 0) {
          sJson.updates.forEach(updateUserMcnRowUI);
          since = sJson.nextIndex || (since + sJson.updates.length);
        }

        if (buttonEl) {
          buttonEl.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>KT MCN (${sJson.done}/${sJson.total})`;
        }

        if (!sJson.running) {
          clearInterval(_mcnPollTimer);
          _mcnPollTimer = null;
          if (buttonEl) {
            buttonEl.disabled = false;
            buttonEl.innerHTML = originalHtml;
          }
          filterUsers();
          const captchaPart = sJson.captcha > 0 ? `, 🛡️ ${sJson.captcha} cần giải Captcha` : '';
          const warnPart = sJson.expiringSoon > 0 ? ` — ⚠️ ${sJson.expiringSoon} acc còn <7 ngày!` : '';
          showToast(
            `Xong MCN (${sJson.done}/${sJson.total}): ${sJson.active} có MCN, ${sJson.none} chưa gắn${captchaPart}, ${sJson.errors} lỗi${warnPart}`,
            (sJson.expiringSoon > 0 || sJson.captcha > 0) ? 'warning' : 'success'
          );
        }
      } catch (_) {}
    };

    if (_mcnPollTimer) clearInterval(_mcnPollTimer);
    if (!startJson.running) {
      await pollOnce();
    } else {
      _mcnPollTimer = setInterval(pollOnce, 1000);
    }
  } catch (err) {
    showToast('Lỗi kết nối khi kiểm tra MCN', 'error');
    if (buttonEl) {
      buttonEl.disabled = false;
      buttonEl.innerHTML = originalHtml;
    }
  }
}

// === Check giỏ / chức năng video gắn link cho tài khoản không Active ===
let _inactiveCartPollTimer = null;
let _inactiveCartPollToken = 0;
let _inactiveCartResults = [];
let _inactiveCartFilter = 'all';

function mergeInactiveCartResults(items) {
  if (!Array.isArray(items) || items.length === 0) return;
  const idxById = new Map(_inactiveCartResults.map((r, i) => [Number(r.id), i]));
  for (const item of items) {
    if (!item || item.id === undefined || item.id === null) continue;
    const key = Number(item.id);
    if (idxById.has(key)) {
      _inactiveCartResults[idxById.get(key)] = item;
    } else {
      idxById.set(key, _inactiveCartResults.length);
      _inactiveCartResults.push(item);
    }
  }
}

function openCheckInactiveCartModal() {
  const pageCountry = document.getElementById('userCountryFilter')?.value || 'all';
  const modalCountryEl = document.getElementById('inactiveCartCountrySelect');
  if (modalCountryEl) {
    const valid = Array.from(modalCountryEl.options).some((o) => o.value === pageCountry);
    modalCountryEl.value = valid ? pageCountry : 'all';
  }
  const modalEl = document.getElementById('checkInactiveCartModal');
  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
  modal.show();
  startCheckInactiveCart();
}

function setInactiveCartFilter(filter, btnEl) {
  _inactiveCartFilter = filter || 'all';
  document.querySelectorAll('#inactiveCartFilterBtns button').forEach((b) => b.classList.remove('active'));
  if (btnEl) btnEl.classList.add('active');
  renderInactiveCartTable();
}

function escapeHtmlCart(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderInactiveCartTable() {
  const tbody = document.getElementById('inactiveCartTableBody');
  const btnCopy = document.getElementById('btnCopyUnlockedUsers');
  const btnActAll = document.getElementById('btnActivateAllUnlocked');
  if (!tbody) return;

  const unlockedPending = _inactiveCartResults.filter((r) => r.category === 'OK' && !r.activated);
  const allUnlocked = _inactiveCartResults.filter((r) => r.category === 'OK');

  if (btnCopy) btnCopy.disabled = allUnlocked.length === 0;
  if (btnActAll) {
    btnActAll.disabled = unlockedPending.length === 0;
    btnActAll.innerHTML = `<i class="bi bi-check2-circle me-1"></i>Kích hoạt tất cả TK đã mở (${unlockedPending.length})`;
  }

  let list = _inactiveCartResults.slice();
  if (_inactiveCartFilter === 'unlocked') {
    list = list.filter((r) => r.category === 'OK');
  } else if (_inactiveCartFilter === 'locked') {
    list = list.filter(
      (r) =>
        r.category !== 'OK' &&
        r.category !== 'DEAD_COOKIE' &&
        r.category !== 'NO_COOKIE' &&
        r.category !== 'NET_ERR'
    );
  } else if (_inactiveCartFilter === 'issue') {
    list = list.filter(
      (r) => r.category === 'DEAD_COOKIE' || r.category === 'NO_COOKIE' || r.category === 'NET_ERR'
    );
  }

  // Đẩy các TK đã mở lại (OK) lên đầu bảng
  const rank = (cat) => {
    if (cat === 'OK') return 0;
    if (cat === 'NO_AFFILIATE' || cat === 'AFF_FROZEN') return 1;
    if (cat === 'DEAD_COOKIE' || cat === 'NO_COOKIE') return 3;
    if (cat === 'NET_ERR') return 4;
    return 2;
  };
  list.sort((a, b) => rank(a.category) - rank(b.category) || String(a.username).localeCompare(String(b.username)));

  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted py-4">Không có tài khoản nào trong mục này.</td></tr>';
    return;
  }

  tbody.innerHTML = list
    .map((r, i) => {
      let badgeCls = 'bg-danger';
      if (r.category === 'OK') badgeCls = 'bg-success';
      else if (r.category === 'DEAD_COOKIE' || r.category === 'NO_COOKIE') badgeCls = 'bg-secondary';
      else if (r.category === 'NET_ERR') badgeCls = 'bg-warning text-dark';

      const rowCls = r.category === 'OK' ? 'table-success' : '';
      let actionHtml = '<span class="text-muted small">-</span>';
      if (r.category === 'OK') {
        actionHtml = r.activated
          ? '<span class="badge bg-success-subtle text-success border border-success">Đã kích hoạt</span>'
          : `<button type="button" class="btn btn-success btn-sm py-0 px-2" onclick="activateSingleUnlockedCartUser(${r.id}, this)">Kích hoạt</button>`;
      }

      const proxyNote = r.ownProxyFailed ? ' <span class="badge bg-warning text-dark" title="Proxy riêng của TK lỗi, đã dùng proxy dự phòng để check">Proxy lỗi</span>' : '';
      return `
        <tr class="${rowCls}">
          <td class="text-muted">${i + 1}</td>
          <td><strong>${escapeHtmlCart(r.username)}</strong>${proxyNote}</td>
          <td><span class="badge bg-light text-dark border text-uppercase">${escapeHtmlCart(r.country || 'vn')}</span></td>
          <td><span class="badge ${badgeCls}">${escapeHtmlCart(r.label || r.category)}</span></td>
          <td class="text-muted font-monospace" style="font-size:0.74rem;">${escapeHtmlCart(r.detail || '')}</td>
          <td class="text-center">${actionHtml}</td>
        </tr>
      `;
    })
    .join('');
}

function updateInactiveCartProgressUI(st) {
  const bar = document.getElementById('inactiveCartProgressBar');
  const label = document.getElementById('inactiveCartProgressLabel');
  const pctEl = document.getElementById('inactiveCartProgressPct');
  const bUnl = document.getElementById('cartBadgeUnlocked');
  const bLock = document.getElementById('cartBadgeLocked');
  const bDead = document.getElementById('cartBadgeDeadCookie');
  const bErr = document.getElementById('cartBadgeNetErr');
  const topBtn = document.getElementById('btnCheckInactiveCart');
  const scanBtn = document.getElementById('btnStartInactiveCartScan');

  const total = st.total || 0;
  const done = st.done || 0;
  const pct = total > 0 ? Math.round((done / total) * 100) : 100;

  if (bUnl) bUnl.textContent = `Đã mở lại: ${st.unlocked || 0}`;
  if (bLock) bLock.textContent = `Vẫn khóa: ${st.locked || 0}`;
  if (bDead) bDead.textContent = `Cookie chết: ${st.deadCookie || 0}`;
  if (bErr) bErr.textContent = `Lỗi mạng: ${st.errors || 0}`;
  if (pctEl) pctEl.textContent = `${pct}%`;

  if (bar) {
    bar.style.width = `${pct}%`;
    if (st.running) {
      bar.className = 'progress-bar progress-bar-striped progress-bar-animated bg-warning';
    } else {
      bar.className = (st.unlocked || 0) > 0 ? 'progress-bar bg-success' : 'progress-bar bg-secondary';
    }
  }

  if (label) {
    if (total === 0) {
      label.textContent = 'Không có tài khoản nào đang tắt kích hoạt (không Active) trong phạm vi đã chọn.';
    } else if (st.running) {
      label.textContent = `Đang kiểm tra giỏ hàng: ${done} / ${total} tài khoản không Active...`;
    } else {
      label.textContent = `Hoàn tất kiểm tra ${done} / ${total} tài khoản — Phát hiện ${st.unlocked || 0} tài khoản đã được Shopee mở lại giỏ!`;
    }
  }

  if (scanBtn) scanBtn.disabled = Boolean(st.running);
  if (topBtn) {
    if (st.running) {
      topBtn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>Check giỏ (${done}/${total})`;
    } else {
      topBtn.innerHTML = '<i class="bi bi-bag-check me-1"></i>Check giỏ TK không Active';
    }
  }
}

async function startCheckInactiveCart() {
  const country = document.getElementById('inactiveCartCountrySelect')?.value || 'all';
  const scanBtn = document.getElementById('btnStartInactiveCartScan');
  if (scanBtn) scanBtn.disabled = true;

  const pollToken = ++_inactiveCartPollToken;
  if (_inactiveCartPollTimer) {
    clearTimeout(_inactiveCartPollTimer);
    _inactiveCartPollTimer = null;
  }

  try {
    const startRes = await fetch('/api/users/check-inactive-cart', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ country })
    });
    const startJson = await startRes.json();
    if (pollToken !== _inactiveCartPollToken) return;
    if (!startJson.success) {
      showToast(startJson.error || 'Không khởi chạy được kiểm tra giỏ hàng', 'error');
      if (scanBtn) scanBtn.disabled = false;
      return;
    }

    _inactiveCartResults = [];
    mergeInactiveCartResults(startJson.updates);
    let since = startJson.nextIndex || _inactiveCartResults.length;
    const activeJobId = startJson.jobId || 0;
    updateInactiveCartProgressUI(startJson);
    renderInactiveCartTable();

    if (!startJson.running) {
      if (startJson.total === 0) {
        showToast('Không có tài khoản nào đang không Active để kiểm tra', 'info');
      }
      return;
    }

    if (startJson.alreadyRunning) {
      showToast(`Đang chạy kiểm tra giỏ (${startJson.done}/${startJson.total})...`, 'info');
    }

    const pollOnce = async () => {
      if (pollToken !== _inactiveCartPollToken) return;
      try {
        const res = await fetch(`/api/users/video-cart-status?since=${since}`);
        const st = await res.json();
        if (pollToken !== _inactiveCartPollToken) return;
        if (!st.success) {
          _inactiveCartPollTimer = setTimeout(pollOnce, 1000);
          return;
        }
        if (activeJobId && st.jobId && st.jobId !== activeJobId) {
          return;
        }

        if (Array.isArray(st.updates) && st.updates.length > 0) {
          mergeInactiveCartResults(st.updates);
          since = Math.max(since, st.nextIndex || _inactiveCartResults.length);
        }
        updateInactiveCartProgressUI(st);
        renderInactiveCartTable();

        if (!st.running) {
          _inactiveCartPollTimer = null;
          showToast(
            `Xong kiểm tra ${st.done}/${st.total} TK không Active: ${st.unlocked} đã mở lại, ${st.locked} vẫn khóa, ${st.deadCookie} cookie chết`,
            st.unlocked > 0 ? 'success' : 'info'
          );
          return;
        }
      } catch (_) {}
      if (pollToken === _inactiveCartPollToken) {
        _inactiveCartPollTimer = setTimeout(pollOnce, 800);
      }
    };

    _inactiveCartPollTimer = setTimeout(pollOnce, 800);
  } catch (err) {
    if (pollToken !== _inactiveCartPollToken) return;
    showToast('Lỗi kết nối khi kiểm tra giỏ TK không Active', 'error');
    if (scanBtn) scanBtn.disabled = false;
  }
}

async function activateUnlockedCartUserIds(userIds, triggerBtn) {
  if (!Array.isArray(userIds) || userIds.length === 0) return;
  const origHtml = triggerBtn ? triggerBtn.innerHTML : '';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Đang bật...';
  }
  try {
    const res = await fetch('/api/users/activate-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userIds })
    });
    const json = await res.json();
    if (!json.success) {
      showToast(json.error || 'Lỗi kích hoạt tài khoản', 'error');
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.innerHTML = origHtml;
      }
      return;
    }

    const idSet = new Set(userIds.map(Number));
    _inactiveCartResults.forEach((r) => {
      if (idSet.has(Number(r.id))) {
        r.is_active = 1;
        r.activated = true;
      }
    });
    // Đồng bộ ngay switch ngoài bảng Quản Lý Người Dùng
    idSet.forEach((uid) => {
      const sw = document.getElementById('userActiveSwitch_' + uid);
      if (sw) sw.checked = true;
    });

    renderInactiveCartTable();
    showToast(`Đã kích hoạt lại ${json.updated} tài khoản đã mở giỏ!`, 'success');
  } catch (err) {
    showToast('Lỗi kết nối khi kích hoạt tài khoản', 'error');
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.innerHTML = origHtml;
    }
  }
}

function activateSingleUnlockedCartUser(userId, btn) {
  activateUnlockedCartUserIds([Number(userId)], btn);
}

function activateAllUnlockedCartUsers(btn) {
  const ids = _inactiveCartResults
    .filter((r) => r.category === 'OK' && !r.activated)
    .map((r) => Number(r.id));
  if (ids.length === 0) {
    showToast('Không có tài khoản mới nào cần kích hoạt', 'info');
    return;
  }
  activateUnlockedCartUserIds(ids, btn);
}

function copyUnlockedCartUsernames() {
  const names = _inactiveCartResults.filter((r) => r.category === 'OK').map((r) => r.username);
  if (names.length === 0) {
    showToast('Chưa có tài khoản nào được mở lại giỏ', 'warning');
    return;
  }
  const text = names.join('\n');
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast(`Đã copy ${names.length} username đã mở lại giỏ`, 'success');
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard
      .writeText(text)
      .then(() => showToast(`Đã copy ${names.length} username đã mở lại giỏ`, 'success'))
      .catch(fallback);
  } else {
    fallback();
  }
}

// === Lấy & Copy Username Shopee thật cho từng tài khoản ===
function copyTextReliable(text) {
  const value = String(text || '');
  if (!value) return Promise.resolve(false);
  const execFallback = () => {
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return Boolean(ok);
    } catch (_) {
      return false;
    }
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard
      .writeText(value)
      .then(() => true)
      .catch(() => execFallback());
  }
  return Promise.resolve(execFallback());
}

async function copyShopeeUsername(shopeeUsername) {
  const val = String(shopeeUsername || '').trim();
  if (!val) return;
  const ok = await copyTextReliable(val);
  if (ok) {
    showToast(`Đã copy User Shopee: ${val}`, 'success');
  } else {
    showToast(`Không copy được tự động, User Shopee: ${val}`, 'warning');
  }
}

function updateShopeeUsernameCellUI(userId, shopeeUsername) {
  const cell = document.getElementById('userShopeeCell_' + userId);
  const row = document.querySelector(`#userTableBody tr.user-row[data-user-id="${userId}"]`);
  const val = String(shopeeUsername || '').trim();
  if (row) {
    row.dataset.shopeeUsername = val.toLowerCase();
    row.dataset.shopeeUsernameRaw = val;
  }
  if (!cell || !val) return;

  cell.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'd-flex align-items-center justify-content-between gap-1';

  const pill = document.createElement('button');
  pill.type = 'button';
  pill.className = 'shopee-user-pill';
  pill.setAttribute('data-shopee-user', val);
  pill.title = `Bấm để copy: ${val}`;
  pill.onclick = () => copyShopeeUsername(val);

  const span = document.createElement('span');
  span.className = 'shopee-user-text';
  span.textContent = val;

  const icon = document.createElement('i');
  icon.className = 'bi bi-clipboard ms-1 opacity-75';

  pill.appendChild(span);
  pill.appendChild(icon);

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'mcn-refresh-btn flex-shrink-0';
  refreshBtn.title = 'Lấy lại User Shopee & copy';
  refreshBtn.innerHTML = '<i class="bi bi-arrow-clockwise"></i>';
  refreshBtn.onclick = () => fetchShopeeUsername(userId, refreshBtn);

  wrap.appendChild(pill);
  wrap.appendChild(refreshBtn);
  cell.appendChild(wrap);

  // Preserve commission badge underneath pill if present
  const existingState = row ? (row.dataset.commState || 'unchecked') : 'unchecked';
  const existingOrders = row ? (row.dataset.commOrders || '') : '';
  const badgeDiv = document.createElement('div');
  badgeDiv.className = 'mt-1';
  badgeDiv.id = 'userCommBadge_' + userId;
  cell.appendChild(badgeDiv);
  if (existingState === 'yes' || existingState === 'no') {
    updateCommissionCellUI(userId, existingState === 'yes' ? 1 : 0, existingOrders);
  }
}

function updateCommissionCellUI(userId, hasComm, orders30d) {
  const row = document.querySelector(`#userTableBody tr.user-row[data-user-id="${userId}"]`);
  const isYes = hasComm === 1 || hasComm === true || hasComm === 'yes';
  const isNo = hasComm === 0 || hasComm === false || hasComm === 'no';
  const state = isYes ? 'yes' : (isNo ? 'no' : 'unchecked');
  const ordersNum = orders30d !== null && orders30d !== undefined && orders30d !== '' ? Number(orders30d) : '';

  if (row) {
    row.dataset.commState = state;
    row.dataset.commOrders = ordersNum === '' || isNaN(ordersNum) ? '' : String(ordersNum);
  }
  let badgeDiv = document.getElementById('userCommBadge_' + userId);
  if (!badgeDiv) {
    const cell = document.getElementById('userAffiliateIdCell_' + userId);
    if (cell) {
      badgeDiv = document.createElement('div');
      badgeDiv.className = 'mt-1';
      badgeDiv.id = 'userCommBadge_' + userId;
      cell.appendChild(badgeDiv);
    }
  }
  if (!badgeDiv) return;
  if (state === 'yes') {
    const orderTxt = ordersNum > 0 ? ` (${ordersNum} đơn)` : '';
    badgeDiv.innerHTML = `<span class="badge bg-success-subtle text-success border border-success-subtle" style="font-size:0.65rem;" title="Đã phát sinh hoa hồng hợp lệ trong 30 ngày gần đây">💰 Có HH 30n${orderTxt}</span>`;
  } else if (state === 'no') {
    badgeDiv.innerHTML = `<span class="badge bg-light text-muted border" style="font-size:0.65rem;" title="Chưa có hoa hồng hợp lệ trong 30 ngày gần đây">Chưa HH 30n</span>`;
  } else {
    badgeDiv.innerHTML = '';
  }
}

async function copyAffiliateId(affId) {
  const val = String(affId || '').trim();
  if (!val) return;
  const ok = await copyTextReliable(val);
  if (ok) {
    showToast(`Đã copy Affiliate ID: ${val}`, 'success');
  } else {
    showToast(`Không copy được tự động, Affiliate ID: ${val}`, 'warning');
  }
}

function updateAffiliateIdCellUI(userId, affId) {
  const cell = document.getElementById('userAffiliateIdCell_' + userId);
  const row = document.querySelector(`#userTableBody tr.user-row[data-user-id="${userId}"]`);
  const val = String(affId || '').trim();
  if (row && val) {
    row.dataset.affiliateId = val.toLowerCase();
    row.dataset.affiliateIdRaw = val;
  }
  if (!cell || !val) return;

  cell.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'd-flex align-items-center justify-content-between gap-1';

  const pill = document.createElement('button');
  pill.type = 'button';
  pill.className = 'shopee-user-pill affiliate-id-pill';
  pill.setAttribute('data-affiliate-id', val);
  pill.title = `Bấm để copy Affiliate ID: ${val}`;
  pill.onclick = () => copyAffiliateId(val);

  const span = document.createElement('span');
  span.className = 'affiliate-id-text font-monospace';
  span.textContent = val;

  const icon = document.createElement('i');
  icon.className = 'bi bi-clipboard ms-1 opacity-75';

  pill.appendChild(span);
  pill.appendChild(icon);

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'mcn-refresh-btn flex-shrink-0';
  refreshBtn.title = 'Lấy lại Affiliate ID & copy';
  refreshBtn.innerHTML = '<i class="bi bi-arrow-clockwise"></i>';
  refreshBtn.onclick = () => fetchAffiliateId(userId, refreshBtn);

  wrap.appendChild(pill);
  wrap.appendChild(refreshBtn);
  cell.appendChild(wrap);

  // Preserve commission badge underneath pill if present
  const existingState = row ? (row.dataset.commState || 'unchecked') : 'unchecked';
  const existingOrders = row ? (row.dataset.commOrders || '') : '';
  const badgeDiv = document.createElement('div');
  badgeDiv.className = 'mt-1';
  badgeDiv.id = 'userCommBadge_' + userId;
  cell.appendChild(badgeDiv);
  if (existingState === 'yes' || existingState === 'no') {
    updateCommissionCellUI(userId, existingState === 'yes' ? 1 : 0, existingOrders);
  }
}

function updateCommissionCellUI(userId, hasComm, orders30d) {
  const row = document.querySelector(`#userTableBody tr.user-row[data-user-id="${userId}"]`);
  const isYes = hasComm === 1 || hasComm === true || hasComm === 'yes';
  const isNo = hasComm === 0 || hasComm === false || hasComm === 'no';
  const state = isYes ? 'yes' : (isNo ? 'no' : 'unchecked');
  const ordersNum = orders30d !== null && orders30d !== undefined && orders30d !== '' ? Number(orders30d) : '';

  if (row) {
    row.dataset.commState = state;
    row.dataset.commOrders = ordersNum === '' || isNaN(ordersNum) ? '' : String(ordersNum);
  }
  let badgeDiv = document.getElementById('userCommBadge_' + userId);
  if (!badgeDiv) {
    const cell = document.getElementById('userAffiliateIdCell_' + userId);
    if (cell) {
      badgeDiv = document.createElement('div');
      badgeDiv.className = 'mt-1';
      badgeDiv.id = 'userCommBadge_' + userId;
      cell.appendChild(badgeDiv);
    }
  }
  if (!badgeDiv) return;
  if (state === 'yes') {
    const orderTxt = ordersNum > 0 ? ` (${ordersNum} đơn)` : '';
    badgeDiv.innerHTML = `<span class="badge bg-success-subtle text-success border border-success-subtle" style="font-size:0.65rem;" title="Đã phát sinh hoa hồng hợp lệ trong 30 ngày gần đây">💰 Có HH 30n${orderTxt}</span>`;
  } else if (state === 'no') {
    badgeDiv.innerHTML = `<span class="badge bg-light text-muted border" style="font-size:0.65rem;" title="Chưa có hoa hồng hợp lệ trong 30 ngày gần đây">Chưa HH 30n</span>`;
  } else {
    badgeDiv.innerHTML = '';
  }
}

async function fetchAffiliateId(userId, btn) {
  const originalHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm" style="width:11px;height:11px;"></span>';
  }
  try {
    const res = await fetch(`/api/users/${userId}/fetch-affiliate-id`, { method: 'POST' });
    const json = await res.json();
    if (json.success && json.data && json.data.affiliate_id) {
      const affId = json.data.affiliate_id;
      updateAffiliateIdCellUI(userId, affId);
      if (json.data.shopee_username) {
        updateShopeeUsernameCellUI(userId, json.data.shopee_username);
      }
      const copied = await copyTextReliable(affId);
      if (copied) {
        showToast(`Affiliate ID: ${affId} (đã copy)`, 'success');
      } else {
        showToast(`Đã lấy Affiliate ID: ${affId}`, 'success');
      }
      return;
    }
    showToast(json.error || 'Không lấy được Affiliate ID', 'error');
  } catch (err) {
    showToast('Lỗi kết nối khi lấy Affiliate ID', 'error');
  }
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = originalHtml;
  }
}

async function fetchShopeeUsername(userId, btn) {
  const originalHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm" style="width:11px;height:11px;"></span>';
  }
  try {
    const res = await fetch(`/api/users/${userId}/fetch-shopee-username`, { method: 'POST' });
    const json = await res.json();
    if (json.success && json.data && (json.data.shopee_username || json.data.affiliate_id)) {
      const shopeeUsername = json.data.shopee_username || '';
      const affId = json.data.affiliate_id || '';
      if (shopeeUsername) updateShopeeUsernameCellUI(userId, shopeeUsername);
      if (affId) updateAffiliateIdCellUI(userId, affId);
      if (json.data.has_commission_30d !== undefined && json.data.has_commission_30d !== null) {
        updateCommissionCellUI(userId, json.data.has_commission_30d, json.data.commission_orders_30d);
      }
      if (shopeeUsername) {
        const copied = await copyTextReliable(shopeeUsername);
        const affPart = affId ? ` · Aff ID: ${affId}` : '';
        showToast(`User Shopee: ${shopeeUsername}${affPart}${copied ? ' (đã copy)' : ''}`, 'success');
      } else {
        showToast(`Đã lấy Affiliate ID: ${affId}`, 'success');
      }
      return;
    }
    showToast(json.error || 'Không lấy được User Shopee', 'error');
  } catch (err) {
    showToast('Lỗi kết nối khi lấy User Shopee', 'error');
  }
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = originalHtml;
  }
}

// ==================== XUẤT USER SHOPEE & AFFILIATE ID + LẤY HÀNG LOẠT ====================
let _exportSpUserPollTimer = null;
let _exportSpUserNextIdx = 0;

function _getRowShopeeUsernameRaw(row) {
  const fromAttr = (row.dataset.shopeeUsernameRaw || '').trim();
  if (fromAttr) return fromAttr;
  const pill = row.querySelector('#userShopeeCell_' + row.dataset.userId + ' .shopee-user-pill');
  if (pill) {
    const pVal = (pill.getAttribute('data-shopee-user') || pill.querySelector('.shopee-user-text')?.textContent || '').trim();
    if (pVal) return pVal;
  }
  return '';
}

function _getRowAffiliateIdRaw(row) {
  const fromAttr = (row.dataset.affiliateIdRaw || '').trim();
  if (fromAttr) return fromAttr;
  const pill = row.querySelector('.affiliate-id-pill');
  if (pill) {
    const pVal = (pill.getAttribute('data-affiliate-id') || pill.querySelector('.affiliate-id-text')?.textContent || '').trim();
    if (pVal) return pVal;
  }
  return '';
}

function getExportShopeeUsersInfo(countryFilter = 'all', activeFilter = 'all', format = 'user', mcnFilter = 'all', onlyCommission = false) {
  const rows = document.querySelectorAll('#userTableBody tr.user-row');
  const lines = [];
  const rawShopeeUsers = [];
  const rawAffiliateIds = [];
  let matchedRows = 0;
  let preCommRows = 0;
  let commYesCount = 0;
  let commNoCount = 0;
  let commUncheckedIds = [];
  let allBaseMatchedIds = [];
  let missingUserIds = [];
  let missingAffIds = [];
  let missingAnyIds = [];

  rows.forEach((row) => {
    const country = (row.dataset.country || 'vn').toLowerCase();
    const activeSwitch = row.querySelector('.user-active-switch');
    const isActive = activeSwitch ? activeSwitch.checked : true;
    const mcnState = (row.dataset.mcnState || 'unchecked').toLowerCase();
    const commState = (row.dataset.commState || 'unchecked').toLowerCase();
    if (countryFilter !== 'all' && country !== countryFilter) return;
    if (activeFilter === 'active' && !isActive) return;
    if (activeFilter === 'inactive' && isActive) return;
    if (mcnFilter === 'none' && !(mcnState === 'none' || mcnState === 'unchecked')) return;

    const uid = parseInt(row.dataset.userId || '0', 10);
    preCommRows++;
    if (uid > 0) allBaseMatchedIds.push(uid);
    if (commState === 'yes') commYesCount++;
    else if (commState === 'no') commNoCount++;
    else if (uid > 0) commUncheckedIds.push(uid);

    if (onlyCommission && commState !== 'yes') return;

    matchedRows++;
    const spUser = _getRowShopeeUsernameRaw(row);
    const affId = _getRowAffiliateIdRaw(row);
    const localName = (row.dataset.usernameRaw || row.querySelector('td:nth-child(3) strong')?.textContent || '').trim();

    if (spUser) rawShopeeUsers.push(spUser);
    else if (uid > 0) missingUserIds.push(uid);

    if (affId) rawAffiliateIds.push(affId);
    else if (uid > 0) missingAffIds.push(uid);

    if ((!spUser || !affId) && uid > 0) missingAnyIds.push(uid);

    if (format === 'user') {
      if (spUser) lines.push(spUser);
    } else if (format === 'local_user') {
      if (spUser) lines.push(localName ? `${localName}|${spUser}` : spUser);
    } else if (format === 'affiliate_id') {
      if (affId) lines.push(affId);
    } else if (format === 'local_aff') {
      if (affId) lines.push(localName ? `${localName}|${affId}` : affId);
    } else if (format === 'user_aff') {
      if (spUser || affId) lines.push(`${spUser}|${affId}`);
    } else if (format === 'local_user_aff') {
      if (spUser || affId) lines.push(`${localName}|${spUser}|${affId}`);
    }
  });

  // Choose which missing IDs are needed for the active format
  const missingIds =
    format === 'user' || format === 'local_user'
      ? missingUserIds
      : format === 'affiliate_id' || format === 'local_aff'
        ? missingAffIds
        : missingAnyIds;

  return {
    lines,
    rawShopeeUsers,
    rawAffiliateIds,
    matchedRows,
    preCommRows,
    commYesCount,
    commNoCount,
    commUncheckedIds,
    allBaseMatchedIds,
    missingIds,
    missingUserIds,
    missingAffIds,
    missingAnyIds
  };
}

function showExportShopeeUsersModal() {
  const countrySelect = document.getElementById('exportShopeeUserCountry');
  if (countrySelect) {
    const counts = { all: 0 };
    const hasSp = { all: 0 };
    const hasAff = { all: 0 };
    document.querySelectorAll('#userTableBody tr.user-row').forEach((row) => {
      const c = (row.dataset.country || 'vn').toLowerCase();
      const sp = _getRowShopeeUsernameRaw(row);
      const aff = _getRowAffiliateIdRaw(row);
      counts.all++;
      counts[c] = (counts[c] || 0) + 1;
      if (sp) {
        hasSp.all++;
        hasSp[c] = (hasSp[c] || 0) + 1;
      }
      if (aff) {
        hasAff.all++;
        hasAff[c] = (hasAff[c] || 0) + 1;
      }
    });

    const pageCountryFilter = document.getElementById('userCountryFilter');
    const prevValue = pageCountryFilter ? pageCountryFilter.value : 'all';
    const knownCodes = Object.keys(EXPORT_USERNAME_COUNTRY_LABELS);
    const extraCodes = Object.keys(counts).filter((c) => !knownCodes.includes(c));
    const orderedCodes = [...knownCodes, ...extraCodes];

    countrySelect.innerHTML = '';
    orderedCodes.forEach((code) => {
      const cnt = counts[code] || 0;
      if (code !== 'all' && cnt === 0 && !knownCodes.includes(code)) return;
      const opt = document.createElement('option');
      opt.value = code;
      const baseLabel = EXPORT_USERNAME_COUNTRY_LABELS[code] || code.toUpperCase();
      opt.textContent = `${baseLabel} (User ${hasSp[code] || 0}/${cnt} · Aff ${hasAff[code] || 0}/${cnt})`;
      countrySelect.appendChild(opt);
    });
    countrySelect.value = orderedCodes.includes(prevValue) ? prevValue : 'all';
  }

  const pageMcnFilter = document.getElementById('userMcnFilter');
  const mcnAllRadio = document.getElementById('exportSpUserMcnAll');
  const mcnNoneRadio = document.getElementById('exportSpUserMcnNone');
  if (mcnAllRadio && mcnNoneRadio) {
    if (pageMcnFilter && pageMcnFilter.value === 'none') {
      mcnNoneRadio.checked = true;
    } else {
      mcnAllRadio.checked = true;
    }
  }

  const pageCommFilter = document.getElementById('userCommFilter');
  const onlyCommEl = document.getElementById('exportSpUserOnlyCommission');
  if (onlyCommEl && pageCommFilter) {
    onlyCommEl.checked = pageCommFilter.value === 'yes';
  }

  updateExportShopeeUsersPreview();
  const modalEl = document.getElementById('exportShopeeUsersModal');
  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
  modal.show();
}

function updateExportShopeeUsersPreview() {
  const countryEl = document.getElementById('exportShopeeUserCountry');
  const formatEl = document.getElementById('exportSpUserFormat');
  const activeRadio = document.querySelector('input[name="exportShopeeUserActive"]:checked');
  const mcnRadio = document.querySelector('input[name="exportShopeeUserMcn"]:checked');
  const onlyCommEl = document.getElementById('exportSpUserOnlyCommission');
  const commSummaryEl = document.getElementById('exportSpUserCommSummary');
  const commBtn = document.getElementById('btnBatchCheckCommission');
  const previewEl = document.getElementById('exportShopeeUsersPreview');
  const badgeEl = document.getElementById('exportShopeeUsersCountBadge');
  const summaryEl = document.getElementById('exportSpUserSummaryText');
  const missingHintEl = document.getElementById('exportSpUserMissingHint');
  const fetchBtn = document.getElementById('btnBatchFetchShopeeUsers');
  const copyBtn = document.getElementById('btnCopyExportShopeeUsers');
  const dlBtn = document.getElementById('btnDownloadExportShopeeUsers');
  const sendCartBtn = document.getElementById('btnSendShopeeUsersToCartCheck');

  const country = countryEl ? countryEl.value : 'all';
  const format = formatEl ? formatEl.value : 'user';
  const activeScope = activeRadio ? activeRadio.value : 'all';
  const mcnScope = mcnRadio ? mcnRadio.value : 'all';
  const onlyComm = Boolean(onlyCommEl && onlyCommEl.checked);
  const info = getExportShopeeUsersInfo(country, activeScope, format, mcnScope, onlyComm);

  if (commSummaryEl) {
    const checkedCnt = info.commYesCount + info.commNoCount;
    if (checkedCnt === 0) {
      commSummaryEl.textContent = `(chưa KT ${info.preCommRows} TK)`;
    } else if (info.commUncheckedIds.length > 0) {
      commSummaryEl.textContent = `(Có HH: ${info.commYesCount}/${checkedCnt} · chưa KT: ${info.commUncheckedIds.length})`;
    } else {
      commSummaryEl.textContent = `(Có HH: ${info.commYesCount}/${info.preCommRows} TK)`;
    }
  }
  if (commBtn && !commBtn.dataset.running) {
    commBtn.disabled = info.allBaseMatchedIds.length === 0;
    commBtn.innerHTML = info.commUncheckedIds.length > 0
      ? `<i class="bi bi-cash-coin me-1"></i>KT Hoa hồng 30n (${info.commUncheckedIds.length} chưa KT)`
      : `<i class="bi bi-arrow-clockwise me-1"></i>KT lại HH 30n (${info.allBaseMatchedIds.length})`;
  }

  if (summaryEl) {
    summaryEl.textContent = `User Shopee: ${info.rawShopeeUsers.length}/${info.matchedRows} · Affiliate ID: ${info.rawAffiliateIds.length}/${info.matchedRows}`;
  }
  if (missingHintEl) {
    if (onlyComm && info.commUncheckedIds.length > 0 && info.matchedRows === 0) {
      missingHintEl.textContent = '⚠️ Hãy bấm "KT Hoa hồng 30n" ở trên để quét trước!';
    } else {
      missingHintEl.textContent = info.missingAnyIds.length > 0
        ? `(thiếu ${info.missingIds.length} TK cho định dạng này)`
        : (info.matchedRows > 0 ? '✅ Đã lấy đủ 100%' : '');
    }
  }
  if (fetchBtn && !fetchBtn.dataset.running) {
    const countToFetch = info.missingIds.length > 0 ? info.missingIds.length : info.missingAnyIds.length;
    fetchBtn.disabled = countToFetch === 0;
    fetchBtn.innerHTML = countToFetch > 0
      ? `<i class="bi bi-cloud-download me-1"></i>Lấy User &amp; Aff ID còn thiếu (${countToFetch})`
      : `<i class="bi bi-check2-circle me-1"></i>Đã lấy đủ`;
  }
  if (badgeEl) {
    badgeEl.textContent = `${info.lines.length} dòng`;
    badgeEl.className = info.lines.length > 0 ? 'badge bg-info text-dark' : 'badge bg-secondary';
  }
  if (previewEl) {
    previewEl.value = info.lines.join('\n');
  }
  if (copyBtn) copyBtn.disabled = info.lines.length === 0;
  if (dlBtn) dlBtn.disabled = info.lines.length === 0;
  if (sendCartBtn) sendCartBtn.disabled = info.rawShopeeUsers.length === 0;
}

let _commCheckPollTimer = null;
let _commCheckNextIdx = 0;

async function startBatchCheckCommission(btn) {
  const countryEl = document.getElementById('exportShopeeUserCountry');
  const activeRadio = document.querySelector('input[name="exportShopeeUserActive"]:checked');
  const mcnRadio = document.querySelector('input[name="exportShopeeUserMcn"]:checked');
  const country = countryEl ? countryEl.value : 'all';
  const activeScope = activeRadio ? activeRadio.value : 'all';
  const mcnScope = mcnRadio ? mcnRadio.value : 'all';
  const info = getExportShopeeUsersInfo(country, activeScope, 'user', mcnScope, false);

  const targetIds = info.commUncheckedIds.length > 0 ? info.commUncheckedIds : info.allBaseMatchedIds;
  if (targetIds.length === 0) {
    showToast('Không có tài khoản nào trong bộ lọc để kiểm tra hoa hồng', 'info');
    return;
  }

  const progWrap = document.getElementById('exportSpUserProgressWrap');
  const progLabel = document.getElementById('exportSpUserProgressLabel');
  const progPct = document.getElementById('exportSpUserProgressPct');
  const progBar = document.getElementById('exportSpUserProgressBar');
  const stopBtn = document.getElementById('btnStopBatchCheckCommission');

  if (btn) {
    btn.dataset.running = '1';
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Đang KT HH...';
  }
  if (stopBtn) stopBtn.classList.remove('d-none');
  if (progWrap) progWrap.classList.remove('d-none');
  if (progBar) progBar.style.width = '5%';
  if (progLabel) progLabel.textContent = `Đang kiểm tra hoa hồng 30 ngày cho ${targetIds.length} TK...`;
  if (progPct) progPct.textContent = '0%';

  try {
    const res = await fetch('/api/users/batch-check-commission', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ country, userIds: targetIds, onlyUnchecked: false })
    });
    const json = await res.json();
    if (!json.success) {
      showToast(json.error || 'Không khởi chạy được kiểm tra hoa hồng', 'error');
      _resetBatchCheckCommissionUI();
      return;
    }
    _commCheckNextIdx = 0;
    _pollBatchCheckCommission();
  } catch (err) {
    showToast('Lỗi kết nối khi kiểm tra hoa hồng 30 ngày', 'error');
    _resetBatchCheckCommissionUI();
  }
}

function _resetBatchCheckCommissionUI() {
  if (_commCheckPollTimer) {
    clearTimeout(_commCheckPollTimer);
    _commCheckPollTimer = null;
  }
  const btn = document.getElementById('btnBatchCheckCommission');
  const stopBtn = document.getElementById('btnStopBatchCheckCommission');
  if (btn) delete btn.dataset.running;
  if (stopBtn) stopBtn.classList.add('d-none');
  updateExportShopeeUsersPreview();
}

async function stopBatchCheckCommission() {
  try {
    await fetch('/api/users/batch-check-commission/stop', { method: 'POST' });
    showToast('Đã gửi yêu cầu dừng kiểm tra hoa hồng', 'warning');
  } catch (_) {}
}

async function _pollBatchCheckCommission() {
  try {
    const res = await fetch(`/api/users/batch-check-commission/status?since=${_commCheckNextIdx}`);
    const data = await res.json();
    if (!data.success) {
      _resetBatchCheckCommissionUI();
      return;
    }
    const updates = Array.isArray(data.updates) ? data.updates : [];
    if (updates.length > 0) {
      updates.forEach((u) => {
        if (u.ok) {
          updateCommissionCellUI(u.id, u.has_commission_30d, u.commission_orders_30d);
        }
      });
      _commCheckNextIdx = data.nextIndex || (_commCheckNextIdx + updates.length);
      updateExportShopeeUsersPreview();
    }

    const total = Number(data.total || 0);
    const done = Number(data.done || 0);
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 100;
    const progLabel = document.getElementById('exportSpUserProgressLabel');
    const progPct = document.getElementById('exportSpUserProgressPct');
    const progBar = document.getElementById('exportSpUserProgressBar');

    if (progBar) progBar.style.width = `${pct}%`;
    if (progPct) progPct.textContent = `${pct}%`;
    if (progLabel) {
      progLabel.textContent = data.running
        ? `Đang KT Hoa hồng 30n: ${done}/${total} TK (Có HH: ${data.hasComm || 0}, Chưa HH: ${data.noComm || 0}, Lỗi: ${data.errors || 0})`
        : `Hoàn tất KT HH 30n (${done}/${total}): 💰 ${data.hasComm || 0} TK đã ra HH · ⚪ ${data.noComm || 0} chưa HH · ❌ ${data.errors || 0} lỗi`;
    }

    if (data.running) {
      _commCheckPollTimer = setTimeout(_pollBatchCheckCommission, 900);
    } else {
      _resetBatchCheckCommissionUI();
      showToast(
        `KT Hoa hồng 30 ngày xong: ${data.hasComm || 0} TK đã ra HH, ${data.noComm || 0} chưa có HH, ${data.errors || 0} lỗi`,
        (data.hasComm || 0) > 0 ? 'success' : 'info'
      );
    }
  } catch (_) {
    _commCheckPollTimer = setTimeout(_pollBatchCheckCommission, 1500);
  }
}

async function startBatchFetchShopeeUsers(btn) {
  const countryEl = document.getElementById('exportShopeeUserCountry');
  const formatEl = document.getElementById('exportSpUserFormat');
  const activeRadio = document.querySelector('input[name="exportShopeeUserActive"]:checked');
  const mcnRadio = document.querySelector('input[name="exportShopeeUserMcn"]:checked');
  const onlyCommEl = document.getElementById('exportSpUserOnlyCommission');
  const country = countryEl ? countryEl.value : 'all';
  const format = formatEl ? formatEl.value : 'user';
  const activeScope = activeRadio ? activeRadio.value : 'all';
  const mcnScope = mcnRadio ? mcnRadio.value : 'all';
  const onlyComm = Boolean(onlyCommEl && onlyCommEl.checked);
  const info = getExportShopeeUsersInfo(country, activeScope, format, mcnScope, onlyComm);
  const targetIds = info.missingIds.length > 0 ? info.missingIds : info.missingAnyIds;

  if (targetIds.length === 0) {
    showToast('Tất cả tài khoản trong bộ lọc đã có đủ User Shopee & Affiliate ID', 'info');
    return;
  }

  const progWrap = document.getElementById('exportSpUserProgressWrap');
  const progLabel = document.getElementById('exportSpUserProgressLabel');
  const progPct = document.getElementById('exportSpUserProgressPct');
  const progBar = document.getElementById('exportSpUserProgressBar');
  const stopBtn = document.getElementById('btnStopBatchFetchShopeeUsers');

  if (btn) {
    btn.dataset.running = '1';
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Đang lấy...';
  }
  if (stopBtn) stopBtn.classList.remove('d-none');
  if (progWrap) progWrap.classList.remove('d-none');
  if (progBar) progBar.style.width = '5%';
  if (progLabel) progLabel.textContent = `Đang khởi động lấy User Shopee & Affiliate ID cho ${targetIds.length} TK...`;
  if (progPct) progPct.textContent = '0%';

  try {
    const res = await fetch('/api/users/batch-fetch-shopee-username', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ country, userIds: targetIds, onlyMissing: true, missingField: 'any' })
    });
    const json = await res.json();
    if (!json.success) {
      showToast(json.error || 'Không khởi chạy được tiến trình lấy User & Affiliate ID', 'error');
      _resetBatchFetchShopeeUsersUI();
      return;
    }
    _exportSpUserNextIdx = 0;
    _pollBatchFetchShopeeUsers();
  } catch (err) {
    showToast('Lỗi kết nối khi lấy User Shopee & Affiliate ID hàng loạt', 'error');
    _resetBatchFetchShopeeUsersUI();
  }
}

function _resetBatchFetchShopeeUsersUI() {
  if (_exportSpUserPollTimer) {
    clearTimeout(_exportSpUserPollTimer);
    _exportSpUserPollTimer = null;
  }
  const btn = document.getElementById('btnBatchFetchShopeeUsers');
  const stopBtn = document.getElementById('btnStopBatchFetchShopeeUsers');
  if (btn) {
    delete btn.dataset.running;
  }
  if (stopBtn) stopBtn.classList.add('d-none');
  updateExportShopeeUsersPreview();
}

async function stopBatchFetchShopeeUsers() {
  try {
    await fetch('/api/users/batch-fetch-shopee-username/stop', { method: 'POST' });
    showToast('Đã gửi yêu cầu dừng', 'warning');
  } catch (e) {}
}

async function _pollBatchFetchShopeeUsers() {
  try {
    const res = await fetch(`/api/users/batch-fetch-shopee-username/status?since=${_exportSpUserNextIdx}`);
    const data = await res.json();
    if (!data.success) {
      _resetBatchFetchShopeeUsersUI();
      return;
    }
    const updates = Array.isArray(data.updates) ? data.updates : [];
    if (updates.length > 0) {
      updates.forEach((u) => {
        if (u.ok) {
          if (u.shopee_username) updateShopeeUsernameCellUI(u.id, u.shopee_username);
          if (u.affiliate_id) updateAffiliateIdCellUI(u.id, u.affiliate_id);
          if (u.has_commission_30d !== undefined && u.has_commission_30d !== null) {
            updateCommissionCellUI(u.id, u.has_commission_30d, u.commission_orders_30d);
          }
        }
      });
      _exportSpUserNextIdx = data.nextIndex || (_exportSpUserNextIdx + updates.length);
      updateExportShopeeUsersPreview();
    }

    const total = Number(data.total || 0);
    const done = Number(data.done || 0);
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 100;
    const progLabel = document.getElementById('exportSpUserProgressLabel');
    const progPct = document.getElementById('exportSpUserProgressPct');
    const progBar = document.getElementById('exportSpUserProgressBar');

    if (progBar) progBar.style.width = `${pct}%`;
    if (progPct) progPct.textContent = `${pct}%`;
    if (progLabel) {
      progLabel.textContent = data.running
        ? `Đang lấy: ${done}/${total} TK (Thành công: ${data.fetched || 0}, Lỗi/Hết cookie: ${data.errors || 0})`
        : `Hoàn tất: ${done}/${total} TK — Lấy được ${data.fetched || 0}, Lỗi: ${data.errors || 0}`;
    }

    if (data.running) {
      _exportSpUserPollTimer = setTimeout(_pollBatchFetchShopeeUsers, 900);
    } else {
      _resetBatchFetchShopeeUsersUI();
      showToast(`Đã lấy xong User & Affiliate ID: ${data.fetched || 0} thành công, ${data.errors || 0} lỗi`, data.fetched > 0 ? 'success' : 'warning');
    }
  } catch (err) {
    _exportSpUserPollTimer = setTimeout(_pollBatchFetchShopeeUsers, 1500);
  }
}

async function copyExportedShopeeUsers() {
  const previewEl = document.getElementById('exportShopeeUsersPreview');
  const text = previewEl ? previewEl.value.trim() : '';
  if (!text) {
    showToast('Chưa có dữ liệu nào để copy', 'warning');
    return;
  }
  const count = text.split('\n').filter(Boolean).length;
  const ok = await copyTextReliable(text);
  if (ok) {
    showToast(`Đã copy ${count} dòng vào clipboard`, 'success');
  } else {
    previewEl.focus();
    previewEl.select();
    document.execCommand('copy');
    showToast(`Đã copy ${count} dòng vào clipboard`, 'success');
  }
}

function downloadExportedShopeeUsers() {
  const countryEl = document.getElementById('exportShopeeUserCountry');
  const formatEl = document.getElementById('exportSpUserFormat');
  const activeRadio = document.querySelector('input[name="exportShopeeUserActive"]:checked');
  const mcnRadio = document.querySelector('input[name="exportShopeeUserMcn"]:checked');
  const onlyCommEl = document.getElementById('exportSpUserOnlyCommission');
  const country = countryEl ? countryEl.value : 'all';
  const format = formatEl ? formatEl.value : 'user';
  const activeScope = activeRadio ? activeRadio.value : 'all';
  const mcnScope = mcnRadio ? mcnRadio.value : 'all';
  const onlyComm = Boolean(onlyCommEl && onlyCommEl.checked);
  const info = getExportShopeeUsersInfo(country, activeScope, format, mcnScope, onlyComm);

  if (info.lines.length === 0) {
    showToast('Không có dữ liệu nào để xuất', 'warning');
    return;
  }

  const content = info.lines.join('\r\n') + '\r\n';
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const suffixMcn = mcnScope === 'none' ? '_chua_mcn' : '';
  const suffixComm = onlyComm ? '_co_hh30d' : '';
  a.href = url;
  a.download = `shopee_${format}_${country}_${activeScope}${suffixMcn}${suffixComm}_${info.lines.length}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Đã xuất ${info.lines.length} dòng ra file .txt`, 'success');
}

function sendExportedShopeeUsersToCartCheck() {
  const countryEl = document.getElementById('exportShopeeUserCountry');
  const activeRadio = document.querySelector('input[name="exportShopeeUserActive"]:checked');
  const mcnRadio = document.querySelector('input[name="exportShopeeUserMcn"]:checked');
  const onlyCommEl = document.getElementById('exportSpUserOnlyCommission');
  const country = countryEl ? countryEl.value : 'all';
  const activeScope = activeRadio ? activeRadio.value : 'all';
  const mcnScope = mcnRadio ? mcnRadio.value : 'all';
  const onlyComm = Boolean(onlyCommEl && onlyCommEl.checked);
  const info = getExportShopeeUsersInfo(country, activeScope, 'user', mcnScope, onlyComm);
  if (info.rawShopeeUsers.length === 0) {
    showToast('Chưa có User Shopee nào để đưa sang Check giỏ', 'warning');
    return;
  }

  const modalEl = document.getElementById('exportShopeeUsersModal');
  const modal = bootstrap.Modal.getInstance(modalEl);
  if (modal) modal.hide();

  const tabBtn = document.getElementById('cart-check-tab');
  if (tabBtn) {
    bootstrap.Tab.getOrCreateInstance(tabBtn).show();
  }
  const cartCountrySel = document.getElementById('cartCheckCountry');
  if (cartCountrySel && country !== 'all') {
    cartCountrySel.value = country;
  }
  const cartInput = document.getElementById('cartCheckInput');
  if (cartInput) {
    cartInput.value = info.rawShopeeUsers.join('\n');
    cartInput.dispatchEvent(new Event('input'));
  }
  showToast(`Đã đưa ${info.rawShopeeUsers.length} User Shopee sang tab Check giỏ`, 'success');
}



// === Đổi Nickname (Name) Shopee bằng Cookie theo quốc gia ===
let _renamePollTimer = null;
let _lastRenameStatus = null;

function _escapeHtmlRename(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getSelectedUserIdsForRename() {
  return Array.from(
    document.querySelectorAll('#userTableBody tr.user-row:not(.d-none) .user-checkbox:checked')
  )
    .map(cb => parseInt(cb.dataset.userId, 10))
    .filter(id => !isNaN(id));
}

async function showRenameUsersModal() {
  const modalEl = document.getElementById('renameUsersModal');
  if (!modalEl) return;
  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
  modal.show();

  const selectedIds = getSelectedUserIdsForRename();
  const selWrap = document.getElementById('renameSelectedOnlyWrap');
  const selCount = document.getElementById('renameSelectedCountLabel');
  const selChk = document.getElementById('renameSelectedOnly');
  if (selWrap && selCount && selChk) {
    if (selectedIds.length > 0) {
      selWrap.classList.remove('d-none');
      selCount.textContent = selectedIds.length;
      selChk.checked = true;
    } else {
      selWrap.classList.add('d-none');
      selChk.checked = false;
    }
  }

  const container = document.getElementById('renameCountriesContainer');
  if (container) {
    container.innerHTML = '<div class="col-12 text-muted small">Đang tải danh sách quốc gia...</div>';
  }

  try {
    const res = await fetch('/api/users/rename-nicknames/countries');
    const data = await res.json();
    if (!data.success || !Array.isArray(data.countries) || data.countries.length === 0) {
      if (container) container.innerHTML = '<div class="col-12 text-danger small">Không tải được danh sách quốc gia.</div>';
      return;
    }
    const flags = { vn: '🇻🇳', ph: '🇵🇭', my: '🇲🇾', id: '🇮🇩', th: '🇹🇭', sg: '🇸🇬', tw: '🇹🇼', br: '🇧🇷', mx: '🇲🇽', ar: '🇦🇷' };
    const activeFilter = (document.getElementById('userCountryFilter')?.value || 'all').toLowerCase();
    container.innerHTML = data.countries.map(c => {
      const flag = flags[c.country] || '🌐';
      const checked = activeFilter !== 'all' ? (c.country === activeFilter) : true;
      return `
        <div class="col-md-4 col-sm-6">
          <label class="d-flex align-items-center justify-content-between border rounded p-2 bg-white w-100" style="cursor:pointer;">
            <span class="d-flex align-items-center gap-2 mb-0">
              <input class="form-check-input rename-country-checkbox mt-0" type="checkbox" value="${_escapeHtmlRename(c.country)}" ${checked ? 'checked' : ''}>
              <span class="fw-semibold">${flag} ${_escapeHtmlRename(c.label)} (${c.country.toUpperCase()})</span>
            </span>
            <span class="badge bg-success-subtle text-success border border-success-subtle">${c.active}/${c.total}</span>
          </label>
        </div>
      `;
    }).join('');
  } catch (_) {
    if (container) container.innerHTML = '<div class="col-12 text-danger small">Lỗi kết nối server.</div>';
  }

  // Resume polling if a rename batch is already running
  try {
    const st = await fetch('/api/users/rename-nicknames/status').then(r => r.json());
    if (st.success && (st.running || st.done > 0)) {
      renderRenameStatus(st);
      if (st.running) beginRenamePolling();
    }
  } catch (_) {}
}

function toggleAllRenameCountries(checked) {
  document.querySelectorAll('.rename-country-checkbox').forEach(cb => {
    cb.checked = !!checked;
  });
}

function renderRenameStatus(st) {
  _lastRenameStatus = st;
  const wrap = document.getElementById('renameProgressWrap');
  const label = document.getElementById('renameProgressLabel');
  const bar = document.getElementById('renameProgressBar');
  const statOk = document.getElementById('renameStatOk');
  const statUser = document.getElementById('renameStatUsername');
  const statAvatar = document.getElementById('renameStatAvatar');
  const statDead = document.getElementById('renameStatDead');
  const statErr = document.getElementById('renameStatErr');
  const tbody = document.getElementById('renameResultsBody');
  const btnStart = document.getElementById('btnStartRenameUsers');
  const btnStop = document.getElementById('btnStopRenameUsers');
  const btnRetry = document.getElementById('btnRetryFailedRenameUsers');
  const retryCountEl = document.getElementById('retryFailedRenameCount');

  if (wrap) wrap.classList.remove('d-none');
  const total = st.total || 0;
  const done = st.done || 0;
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;

  if (bar) {
    bar.style.width = `${pct}%`;
    bar.textContent = `${pct}%`;
    bar.classList.toggle('progress-bar-animated', !!st.running);
    bar.classList.toggle('progress-bar-striped', !!st.running);
  }
  if (label) {
    label.textContent = st.running
      ? `Đang cập nhật... (${done}/${total})`
      : `Hoàn tất (${done}/${total})`;
  }
  if (statOk) statOk.textContent = `OK: ${st.okCount ?? st.success ?? 0}`;
  if (statUser) {
    const showU = !!st.changeUsername || (st.usernameOk || 0) > 0 || (st.usernameLocked || 0) > 0 || (st.usernameErr || 0) > 0;
    statUser.classList.toggle('d-none', !showU);
    const lockPart = st.usernameLocked ? ` / Khóa: ${st.usernameLocked}` : '';
    const errPart = st.usernameErr ? ` / Lỗi: ${st.usernameErr}` : '';
    statUser.textContent = `User OK: ${st.usernameOk || 0}${lockPart}${errPart}`;
  }
  if (statAvatar) {
    const showAv = !!st.changeAvatar || (st.avatarOk || 0) > 0 || (st.avatarErr || 0) > 0;
    statAvatar.classList.toggle('d-none', !showAv);
    statAvatar.textContent = `Avatar OK: ${st.avatarOk || 0}${st.avatarErr ? ` / Lỗi: ${st.avatarErr}` : ''}`;
  }
  if (statDead) statDead.textContent = `Cookie chết: ${st.deadCookie || 0}`;
  if (statErr) statErr.textContent = `Lỗi: ${st.errors || 0}`;

  if (btnStart) btnStart.disabled = !!st.running;
  if (btnStop) btnStop.classList.toggle('d-none', !st.running);

  if (btnRetry && retryCountEl) {
    const retryable = Array.isArray(st.results)
      ? st.results.filter(
          r => r.status === 'error' ||
            (r.status === 'ok' && r.avatarStatus === 'error') ||
            (r.status === 'ok' && r.usernameStatus === 'error')
        )
      : [];
    const showRetry = !st.running && retryable.length > 0;
    btnRetry.classList.toggle('d-none', !showRetry);
    retryCountEl.textContent = retryable.length;
  }

  if (tbody && Array.isArray(st.results)) {
    tbody.innerHTML = st.results.slice(0, 200).map(r => {
      const badge = r.status === 'ok'
        ? '<span class="badge bg-success">OK</span>'
        : r.status === 'skipped'
          ? '<span class="badge bg-secondary">Đã khóa</span>'
          : r.status === 'dead_cookie'
            ? '<span class="badge bg-warning text-dark">Cookie chết</span>'
            : `<span class="badge bg-danger" title="${_escapeHtmlRename(r.message)}">Lỗi</span>`;
      const changeText = r.newName
        ? `<span class="text-muted">${_escapeHtmlRename(r.oldName)}</span> → <strong class="text-success">${_escapeHtmlRename(r.newName)}</strong>`
        : (st.changeNickname === false && (r.status === 'ok' || r.status === 'skipped')
            ? `<span class="text-muted">${_escapeHtmlRename(r.oldName || '(giữ nguyên)')}</span>`
            : `<span class="text-muted">${_escapeHtmlRename(r.message)}</span>`);

      let userText = '<span class="text-muted">-</span>';
      if (r.usernameStatus === 'ok' && r.newShopeeUsername) {
        userText = `<span class="text-muted font-monospace">${_escapeHtmlRename(r.oldShopeeUsername)}</span> → <strong class="text-primary font-monospace">${_escapeHtmlRename(r.newShopeeUsername)}</strong>`;
      } else if (r.usernameStatus === 'locked') {
        userText = `<span class="badge bg-secondary-subtle text-secondary border" title="${_escapeHtmlRename(r.usernameMessage || '')}">${_escapeHtmlRename(r.oldShopeeUsername || '')} (đã khóa)</span>`;
      } else if (r.usernameStatus === 'error') {
        userText = `<span class="badge bg-danger-subtle text-danger border border-danger-subtle" title="${_escapeHtmlRename(r.usernameMessage || '')}">Lỗi user</span>`;
      } else if (r.oldShopeeUsername) {
        userText = `<span class="text-muted font-monospace">${_escapeHtmlRename(r.oldShopeeUsername)}</span>`;
      }

      const avatarBadge = r.avatarStatus === 'ok'
        ? `<span class="badge bg-info-subtle text-info-emphasis border border-info-subtle" title="${_escapeHtmlRename(r.avatarHash || '')}">Ảnh OK</span>`
        : r.avatarStatus === 'error'
          ? `<span class="badge bg-danger-subtle text-danger border border-danger-subtle" title="${_escapeHtmlRename(r.avatarMessage || '')}">Lỗi ảnh</span>`
          : '<span class="text-muted">-</span>';
      return `
        <tr>
          <td class="fw-semibold">${_escapeHtmlRename(r.username)}</td>
          <td>${_escapeHtmlRename(String(r.country || '').toUpperCase())}</td>
          <td>${changeText}</td>
          <td>${userText}</td>
          <td>${avatarBadge}</td>
          <td>${badge}</td>
        </tr>
      `;
    }).join('');
  }
}

function beginRenamePolling() {
  if (_renamePollTimer) clearInterval(_renamePollTimer);
  _renamePollTimer = setInterval(async () => {
    try {
      const st = await fetch('/api/users/rename-nicknames/status').then(r => r.json());
      if (!st.success) return;
      renderRenameStatus(st);
      if (!st.running) {
        clearInterval(_renamePollTimer);
        _renamePollTimer = null;
        if (st.changeUsername && (st.usernameOk || 0) > 0 && typeof loadUsers === 'function') {
          loadUsers();
        }
        const extra = [];
        if (st.changeUsername) extra.push(`User OK: ${st.usernameOk || 0}${st.usernameLocked ? ` (khóa: ${st.usernameLocked})` : ''}`);
        if (st.changeAvatar) extra.push(`Avatar OK: ${st.avatarOk || 0}`);
        const extraStr = extra.length ? `, ${extra.join(', ')}` : '';
        showToast(
          `Hoàn tất (${st.done}/${st.total}): ${st.okCount ?? 0} OK${extraStr}, ${st.deadCookie || 0} cookie chết, ${st.errors || 0} lỗi`,
          st.errors > 0 || st.deadCookie > 0 || st.avatarErr > 0 || st.usernameErr > 0 ? 'warning' : 'success'
        );
      }
    } catch (_) {}
  }, 1000);
}

async function startRenameUsers() {
  const changeNickname = document.getElementById('renameChangeNickname')?.checked ?? true;
  const changeUsername = document.getElementById('renameChangeUsername')?.checked ?? false;
  const changeAvatar = document.getElementById('renameChangeAvatar')?.checked ?? false;
  if (!changeNickname && !changeUsername && !changeAvatar) {
    showToast('Vui lòng chọn ít nhất 1 mục: Nickname, Username hoặc Avatar!', 'warning');
    return;
  }

  const countries = Array.from(document.querySelectorAll('.rename-country-checkbox:checked')).map(cb => cb.value);
  if (countries.length === 0) {
    showToast('Vui lòng chọn ít nhất 1 quốc gia để đổi!', 'warning');
    return;
  }
  const onlyActive = document.getElementById('renameOnlyActive')?.checked ?? true;
  const useSelectedOnly = document.getElementById('renameSelectedOnly')?.checked ?? false;
  const userIds = useSelectedOnly ? getSelectedUserIdsForRename() : [];

  if (changeUsername) {
    const scopeText = userIds.length > 0 ? `${userIds.length} tài khoản đang chọn` : `các tài khoản (${countries.join(', ').toUpperCase()})`;
    if (!confirm(`⚠️ Shopee CHỈ CHO ĐỔI USERNAME 1 LẦN DUY NHẤT!\n\nXác nhận đổi Username (và tự đồng bộ cột User Shopee) cho ${scopeText}?`)) {
      return;
    }
  }

  const btnStart = document.getElementById('btnStartRenameUsers');
  if (btnStart) btnStart.disabled = true;

  try {
    const res = await fetch('/api/users/rename-nicknames/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ countries, onlyActive, userIds, changeNickname, changeUsername, changeAvatar })
    });
    const data = await res.json();
    if (!data.success) {
      if (btnStart) btnStart.disabled = false;
      showToast(data.message || 'Không bắt đầu được tác vụ', 'error');
      return;
    }
    showToast(data.message, 'info');
    renderRenameStatus({
      running: true,
      changeNickname,
      changeUsername,
      changeAvatar,
      total: data.total,
      done: 0,
      okCount: 0,
      skipped: 0,
      usernameOk: 0,
      usernameLocked: 0,
      usernameErr: 0,
      avatarOk: 0,
      avatarErr: 0,
      deadCookie: 0,
      errors: 0,
      results: []
    });
    beginRenamePolling();
  } catch (_) {
    if (btnStart) btnStart.disabled = false;
    showToast('Lỗi kết nối khi bắt đầu cập nhật hồ sơ', 'error');
  }
}

async function stopRenameUsers() {
  try {
    const res = await fetch('/api/users/rename-nicknames/stop', { method: 'POST' });
    const data = await res.json();
    showToast(data.message || 'Đã gửi yêu cầu dừng', 'info');
  } catch (_) {
    showToast('Lỗi kết nối khi dừng đổi tên', 'error');
  }
}

async function retryFailedRenameUsers() {
  const results = _lastRenameStatus?.results;
  if (!Array.isArray(results)) return;
  const retryable = results.filter(
    r => r.status === 'error' ||
      (r.status === 'ok' && r.avatarStatus === 'error') ||
      (r.status === 'ok' && r.usernameStatus === 'error')
  );
  if (retryable.length === 0) {
    showToast('Không có tài khoản lỗi nào cần chạy lại!', 'info');
    return;
  }
  const userIds = retryable.map(r => r.id).filter(Boolean);
  const onlyAvatarMissing = retryable.every(r => r.status === 'ok' && r.avatarStatus === 'error' && r.usernameStatus !== 'error');
  const onlyUserMissing = retryable.every(r => r.status === 'ok' && r.usernameStatus === 'error' && r.avatarStatus !== 'error');
  const changeNickname = (onlyAvatarMissing || onlyUserMissing) ? false : (_lastRenameStatus?.changeNickname !== false);
  const changeUsername = onlyAvatarMissing ? false : (onlyUserMissing ? true : Boolean(_lastRenameStatus?.changeUsername));
  const changeAvatar = onlyUserMissing ? false : (onlyAvatarMissing ? true : Boolean(_lastRenameStatus?.changeAvatar));

  const btnStart = document.getElementById('btnStartRenameUsers');
  const btnRetry = document.getElementById('btnRetryFailedRenameUsers');
  if (btnStart) btnStart.disabled = true;
  if (btnRetry) btnRetry.classList.add('d-none');

  try {
    const res = await fetch('/api/users/rename-nicknames/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ countries: ['all'], onlyActive: false, userIds, changeNickname, changeUsername, changeAvatar })
    });
    const data = await res.json();
    if (!data.success) {
      if (btnStart) btnStart.disabled = false;
      showToast(data.message || 'Không chạy lại được các tài khoản lỗi', 'error');
      return;
    }
    showToast(`Chạy lại ${userIds.length} tài khoản lỗi...`, 'info');
    renderRenameStatus({
      running: true,
      changeNickname,
      changeUsername,
      changeAvatar,
      total: data.total,
      done: 0,
      okCount: 0,
      skipped: 0,
      usernameOk: 0,
      usernameLocked: 0,
      usernameErr: 0,
      avatarOk: 0,
      avatarErr: 0,
      deadCookie: 0,
      errors: 0,
      results: []
    });
    beginRenamePolling();
  } catch (_) {
    if (btnStart) btnStart.disabled = false;
    showToast('Lỗi kết nối khi chạy lại các tài khoản lỗi', 'error');
  }
}
