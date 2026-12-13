// Список и код сброса существуют только в открытом диалоге. Номер запроса
// защищает от запоздалых ответов после поиска, закрытия или смены аккаунта.
let adminRequestId = 0;
let adminPageNumber = 1;
let adminSelectedId = null;
let adminSearchTimer = null;

function clearAdminReset() {
  adminSelectedId = null;
  document.getElementById('adminPassword').value = '';
  document.getElementById('adminTarget').textContent = '';
  document.getElementById('adminCode').value = '';
  document.getElementById('adminExpiry').textContent = '';
  document.getElementById('adminError').textContent = '';
  document.getElementById('adminIssued').hidden = true;
  document.getElementById('adminResetForm').hidden = false;
  document.getElementById('btnIssueCode').disabled = false;
  document.getElementById('btnAdminBack').disabled = false;
  document.getElementById('btnCopyCode').textContent = 'Скопировать код';
  document.getElementById('adminReset').hidden = true;
  document.getElementById('adminList').hidden = false;
}

function closeAdminPanel() {
  const dialog = document.getElementById('adminDialog');
  if (!dialog.open) return;
  adminRequestId++;
  clearTimeout(adminSearchTimer);
  clearAdminReset();
  document.getElementById('adminSearch').value = '';
  document.getElementById('adminUsers').replaceChildren();
  document.getElementById('adminCount').textContent = '';
  document.getElementById('adminPage').textContent = '';
  dialog.close();
}

function adminRequestError(error) {
  if (error.status === 401 || error.code === 'account_changed' || error.code === 'admin_required') {
    closeAdminPanel();
    setAccountStatus('Доступ к панели закрыт', 'Обновите страницу и войдите в аккаунт администратора.');
    return;
  }
  document.getElementById('adminError').textContent = error.status ? error.message : 'Нет ответа от сервера. Попробуйте ещё раз.';
}

function adminUserRow(user) {
  const row = document.createElement('li');
  const info = document.createElement('div');
  const name = document.createElement('strong');
  name.textContent = user.name;
  const date = document.createElement('small');
  date.textContent = 'Регистрация ' + new Date(user.createdAt).toLocaleDateString('ru-RU');
  info.append(name, date);
  row.appendChild(info);
  if (user.kind === 'password') {
    const reset = document.createElement('button');
    reset.className = 'btn';
    reset.type = 'button';
    reset.textContent = 'Сбросить пароль';
    reset.setAttribute('aria-label', 'Сбросить пароль для ' + user.name);
    reset.addEventListener('click', () => {
      adminSelectedId = user.id;
      document.getElementById('adminTarget').textContent = user.name;
      document.getElementById('adminList').hidden = true;
      document.getElementById('adminReset').hidden = false;
      document.getElementById('adminPassword').focus();
    });
    row.appendChild(reset);
  } else {
    const role = document.createElement('span');
    role.textContent = user.kind === 'admin' ? 'Администратор' : 'Без пароля';
    row.appendChild(role);
  }
  return row;
}

async function loadAdminUsers(page, delay = 0) {
  if (!accountUser?.isAdmin || !document.getElementById('adminDialog').open) return;
  clearTimeout(adminSearchTimer);
  const request = ++adminRequestId;
  const list = document.getElementById('adminUsers');
  const count = document.getElementById('adminCount');
  document.getElementById('adminPages').hidden = true;
  document.getElementById('adminError').textContent = '';
  count.textContent = 'Загрузка…';
  list.replaceChildren();
  if (delay) {
    adminSearchTimer = setTimeout(() => loadAdminUsers(page), delay);
    return;
  }
  try {
    const q = document.getElementById('adminSearch').value.trim();
    const data = await accountRequest('/api/admin/users?' + new URLSearchParams({ q, page }));
    if (request !== adminRequestId) return;
    adminPageNumber = data.page;
    count.textContent = data.total ? (q ? 'Найдено ' : 'Всего пользователей ') + data.total : 'Пользователи не найдены';
    list.replaceChildren(...data.users.map(adminUserRow));
    list.scrollTop = 0;
    document.getElementById('adminPages').hidden = data.pages === 1;
    document.getElementById('adminPage').textContent = data.page + ' из ' + data.pages;
    document.getElementById('btnPrevUsers').disabled = data.page === 1;
    document.getElementById('btnNextUsers').disabled = data.page === data.pages;
  } catch (error) {
    if (request !== adminRequestId) return;
    count.textContent = '';
    adminRequestError(error);
  }
}

async function submitAdminReset(event) {
  event.preventDefault();
  const submit = document.getElementById('btnIssueCode');
  if (!adminSelectedId || submit.disabled) return;
  const request = ++adminRequestId;
  const password = document.getElementById('adminPassword');
  const body = JSON.stringify({ userId: adminSelectedId, adminPassword: password.value });
  password.value = '';
  submit.disabled = true;
  document.getElementById('btnAdminBack').disabled = true;
  document.getElementById('adminError').textContent = '';
  try {
    const result = await accountRequest('/api/admin/password-reset', { method: 'POST', body });
    if (request !== adminRequestId) return;
    document.getElementById('adminResetForm').hidden = true;
    document.getElementById('adminIssued').hidden = false;
    document.getElementById('adminCode').value = result.code;
    document.getElementById('adminExpiry').textContent = 'Действует до ' + new Date(result.expiresAt).toLocaleTimeString('ru-RU')
      + '. После закрытия окна код нельзя посмотреть повторно.';
    document.getElementById('btnCopyCode').focus();
  } catch (error) {
    if (request !== adminRequestId) return;
    submit.disabled = false;
    adminRequestError(error);
  } finally {
    if (request === adminRequestId) document.getElementById('btnAdminBack').disabled = false;
  }
}

function initAdminPanel() {
  const dialog = document.getElementById('adminDialog');
  document.getElementById('btnAccountAdmin').addEventListener('click', () => {
    if (!accountUser?.isAdmin) return;
    dialog.showModal();
    loadAdminUsers(1);
  });
  dialog.addEventListener('cancel', event => { event.preventDefault(); closeAdminPanel(); });
  document.getElementById('btnCloseAdmin').addEventListener('click', closeAdminPanel);
  document.getElementById('adminSearch').addEventListener('input', () => loadAdminUsers(1, 200));
  document.getElementById('btnRefreshUsers').addEventListener('click', () => loadAdminUsers(adminPageNumber));
  document.getElementById('btnPrevUsers').addEventListener('click', () => loadAdminUsers(adminPageNumber - 1));
  document.getElementById('btnNextUsers').addEventListener('click', () => loadAdminUsers(adminPageNumber + 1));
  document.getElementById('adminResetForm').addEventListener('submit', submitAdminReset);
  document.getElementById('btnAdminBack').addEventListener('click', () => {
    adminRequestId++;
    clearAdminReset();
    document.getElementById('adminSearch').focus();
  });
  document.getElementById('btnCopyCode').addEventListener('click', async event => {
    const field = document.getElementById('adminCode');
    const request = adminRequestId;
    const button = event.currentTarget;
    try {
      await navigator.clipboard.writeText(field.value);
      if (request === adminRequestId) button.textContent = 'Скопировано';
    } catch (error) {
      if (request !== adminRequestId) return;
      field.select();
      button.textContent = 'Скопируйте выделенный код вручную';
    }
  });
}
