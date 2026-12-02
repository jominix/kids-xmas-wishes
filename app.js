'use strict';

const STORAGE = {
  wishes: 'xmas-wishboard-wishes-v1',
  pin: 'xmas-wishboard-pin-v1',
  myGrants: 'xmas-wishboard-my-grants-v1',
};

const SESSION_PARENT = 'xmas-wishboard-parent-session-v1';

const Validation = window.WishboardValidation;
const LIMITS = Validation.LIMITS;
const AVATARS = Validation.AVATARS;
const validateName = Validation.validateName;
const validateWishFields = Validation.validateWishFields;
const findProfanity = Validation.findProfanity;

const state = {
  wishes: [],
  filter: 'all',
  parent: false,
  parentToken: null,
  hasPin: false,
  mode: 'local',
  syncReady: false,
  syncError: null,
  pendingGrantId: null,
  confirmAction: null,
  importIncoming: null,
};

const els = {};

function $(id) {
  return document.getElementById(id);
}

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (err) {
    console.warn('Could not read', key, err);
    return fallback;
  }
}

function saveJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + crypto.getRandomValues(new Uint32Array(2)).join('-');
}

function bufToHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBuf(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function hashPin(pin, saltBuf) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBuf, iterations: 120000, hash: 'SHA-256' },
    key,
    256,
  );
  return bufToHex(bits);
}

function getSydneyParts(date) {
  const parts = new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Sydney',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const map = {};
  parts.forEach((p) => {
    if (p.type !== 'literal') map[p.type] = p.value;
  });
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

function christmasTarget(now) {
  const sydney = getSydneyParts(now);
  let year = sydney.year;
  if (sydney.month === 12 && sydney.day > 25) year += 1;
  if (sydney.month === 12 && sydney.day === 25) return { kind: 'today', year };
  // Midnight 25 Dec in Sydney is 13:00 UTC on 24 Dec (AEDT, UTC+11).
  const targetUtc = Date.parse(year + '-12-24T13:00:00.000Z');
  const ms = Math.max(0, targetUtc - now.getTime());
  return { kind: 'countdown', year, ms };
}

function tickCountdown() {
  const result = christmasTarget(new Date());
  const root = els.countdown;
  if (result.kind === 'today') {
    root.classList.add('is-christmas');
    els.countdownLabel.textContent = 'Merry Christmas! May your wishes come true.';
    return;
  }
  root.classList.remove('is-christmas');
  const total = Math.floor(result.ms / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  els.countDays.textContent = String(days);
  els.countHours.textContent = String(hours);
  els.countMins.textContent = String(mins);
  els.countSecs.textContent = String(secs);
  els.countdownLabel.textContent = 'until Christmas ' + result.year + ' (Sydney time)';
}

function startSnow() {
  const canvas = els.snow;
  if (!canvas) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const ctx = canvas.getContext('2d');
  let flakes = [];
  let width = 0;
  let height = 0;
  let running = true;

  function resize() {
    width = canvas.width = window.innerWidth;
    height = canvas.height = window.innerHeight;
    const count = Math.min(120, Math.floor((width * height) / 14000));
    flakes = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: Math.random() * 2.4 + 0.6,
      s: Math.random() * 0.8 + 0.3,
      w: Math.random() * 0.6 + 0.1,
      a: Math.random() * Math.PI * 2,
    }));
  }

  function draw() {
    if (!running) return;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    flakes.forEach((f) => {
      f.y += f.s;
      f.a += 0.01;
      f.x += Math.sin(f.a) * f.w;
      if (f.y > height + 4) {
        f.y = -4;
        f.x = Math.random() * width;
      }
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fill();
    });
    requestAnimationFrame(draw);
  }

  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', () => {
    running = !document.hidden;
    if (running) draw();
  });
  resize();
  draw();
}

function startLights() {
  const row = document.querySelector('.string-lights');
  const colors = ['#e8c36a', '#c43b3e', '#7ad1a0', '#79b6f2', '#f0a45d', '#e9f09a'];
  const count = 18;
  for (let i = 0; i < count; i += 1) {
    const bulb = document.createElement('span');
    bulb.className = 'bulb';
    bulb.style.color = colors[i % colors.length];
    bulb.style.background = colors[i % colors.length];
    bulb.style.animationDelay = (i * 0.13) + 's';
    row.appendChild(bulb);
  }
}

function storeMode() {
  return window.WishboardStore ? WishboardStore.mode : 'local';
}

function cloudRole() {
  return window.WishboardStore ? WishboardStore.role() : null;
}

function isParentUnlocked() {
  const mode = storeMode();
  if (mode === 'cloud') return cloudRole() === 'parent';
  if (mode === 'legacy') return false;
  return Boolean(state.parent || state.parentToken || sessionStorage.getItem(SESSION_PARENT) === '1');
}

// Kids and parents pin wishes; Secret Santas and parents grant them.
function canPinWish() {
  const mode = storeMode();
  if (mode === 'cloud') return ['kid', 'parent'].includes(cloudRole());
  return mode === 'local';
}

function canGrantWish() {
  const mode = storeMode();
  if (mode === 'cloud') return ['giver', 'parent'].includes(cloudRole());
  return mode === 'local';
}

async function setParentUnlocked(on, token) {
  state.parent = on;
  state.parentToken = on ? (token || (window.WishboardStore && WishboardStore.getParentToken()) || 'local') : null;
  if (on) {
    sessionStorage.setItem(SESSION_PARENT, '1');
    if (window.WishboardStore && state.parentToken) WishboardStore.setParentToken(state.parentToken);
  } else {
    sessionStorage.removeItem(SESSION_PARENT);
    if (window.WishboardStore) WishboardStore.setParentToken(null);
    state.parentToken = null;
    if (state.filter === 'hidden') state.filter = 'all';
    if (window.WishboardStore && WishboardStore.isShared()) {
      state.wishes = await WishboardStore.loadWishes(null);
    }
  }
  renderChrome();
  render();
}

function myGrantIds() {
  return loadJson(STORAGE.myGrants, []);
}

function rememberMyGrant(grantId) {
  const ids = myGrantIds();
  if (!ids.includes(grantId)) {
    ids.push(grantId);
    saveJson(STORAGE.myGrants, ids);
  }
}

function forgetMyGrant(grantId) {
  saveJson(STORAGE.myGrants, myGrantIds().filter((id) => id !== grantId));
}

function canUndoGrant(wish) {
  if (!wish.grant) return false;
  if (isParentUnlocked()) return true;
  if (storeMode() === 'cloud') return Boolean(wish.grant.mine);
  if (storeMode() === 'legacy') return false;
  if (window.WishboardStore && WishboardStore.canUndo(wish.id)) return true;
  return myGrantIds().includes(wish.grant.grantId);
}

function uniqueNames() {
  const map = new Map();
  state.wishes.forEach((w) => {
    if (w.hidden) return;
    const key = w.name.trim().toLowerCase();
    if (!map.has(key)) map.set(key, w.name.trim());
  });
  return [...map.values()].sort((a, b) => a.localeCompare(b));
}

function visibleWishes() {
  const f = state.filter;
  const parent = isParentUnlocked();
  return state.wishes.filter((w) => {
    if (f === 'hidden') return parent && w.hidden;
    if (w.hidden) return false;
    if (f === 'all') return true;
    if (f === 'open') return !w.grant && !w.received;
    if (f === 'granted') return Boolean(w.grant) && !w.received;
    if (f === 'received') return Boolean(w.received);
    if (f.startsWith('kid:')) return w.name.trim().toLowerCase() === f.slice(4);
    return true;
  }).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function el(tag, className, children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (Array.isArray(children)) children.forEach((c) => c && node.appendChild(c));
  else if (typeof children === 'string') node.textContent = children;
  return node;
}

function fillAvatarPicker(picker, input) {
  if (!picker || !input) return;
  picker.replaceChildren();
  AVATARS.forEach((icon) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'avatar-btn';
    btn.textContent = icon;
    btn.setAttribute('aria-label', 'Choose icon ' + icon);
    btn.setAttribute('aria-pressed', String(input.value === icon));
    btn.addEventListener('click', () => {
      input.value = icon;
      fillAvatarPicker(picker, input);
    });
    picker.appendChild(btn);
  });
}

function renderAvatars() {
  fillAvatarPicker(els.avatarPicker, els.avatar);
}

function renderFilters() {
  const wrap = els.filters;
  wrap.replaceChildren();
  const options = [
    { id: 'all', label: 'All wishes' },
    { id: 'open', label: 'Still open' },
    { id: 'granted', label: 'Secret Santa' },
    { id: 'received', label: 'Received' },
    ...(isParentUnlocked() ? [{ id: 'hidden', label: 'Hidden' }] : []),
    ...uniqueNames().map((name) => ({ id: 'kid:' + name.toLowerCase(), label: name })),
  ];
  options.forEach((opt) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    btn.textContent = opt.label;
    btn.setAttribute('aria-pressed', String(state.filter === opt.id));
    btn.addEventListener('click', () => {
      state.filter = opt.id;
      render();
    });
    wrap.appendChild(btn);
  });
}

function hashTone(id) {
  let n = 0;
  String(id).split('').forEach((ch) => { n = (n * 31 + ch.charCodeAt(0)) >>> 0; });
  return n;
}

function renderCard(wish) {
  const card = el('article', 'wish-card' + (wish.received ? ' is-received' : '') + (wish.hidden ? ' is-hidden' : ''));
  card.dataset.tone = String(Math.abs(hashTone(wish.id)) % 6);
  card.appendChild(el('span', 'pin'));

  const nameBlock = el('div', '');
  nameBlock.appendChild(el('h3', 'card-name', wish.name));
  if (wish.age) nameBlock.appendChild(el('div', 'card-age', 'Age ' + wish.age));

  card.appendChild(el('div', 'card-top', [
    el('div', 'card-avatar', wish.avatar || '🎄'),
    nameBlock,
  ]));
  card.appendChild(el('p', 'card-wish', wish.wish));
  if (wish.why) card.appendChild(el('p', 'card-why', '"' + wish.why + '"'));

  if (wish.hidden && isParentUnlocked()) {
    card.appendChild(el('div', 'badge hidden-badge', storeMode() === 'cloud'
      ? 'Hidden from kids and Secret Santas'
      : 'Hidden from the public board'));
  }
  if (isParentUnlocked() && storeMode() === 'cloud' && wish.sharePublic) {
    card.appendChild(el('div', 'badge community-badge', communityLabel(wish.publicStatus)));
  }

  if (wish.grant && !wish.received) {
    if (isParentUnlocked() && wish.grant.grantedBy) {
      card.appendChild(el('div', 'badge parent-reveal', 'Being granted by ' + wish.grant.grantedBy));
      if (wish.grant.note) card.appendChild(el('p', 'card-note', 'Note: ' + wish.grant.note));
    } else {
      card.appendChild(el('div', 'badge', 'Being granted by a Secret Santa'));
    }
  }

  if (wish.received && isParentUnlocked() && wish.grant && wish.grant.grantedBy) {
    card.appendChild(el('div', 'badge parent-reveal', 'Granted by ' + wish.grant.grantedBy));
  }

  const actions = el('div', 'card-actions');
  if (!wish.received && !wish.grant && !wish.hidden && canGrantWish()) {
    const grantBtn = el('button', 'btn btn-primary', 'Grant this wish');
    grantBtn.type = 'button';
    grantBtn.addEventListener('click', () => openGrant(wish.id));
    actions.appendChild(grantBtn);
  }
  if (!wish.received && wish.grant && canUndoGrant(wish)) {
    const undo = el('button', 'btn btn-ghost', isParentUnlocked() ? 'Undo grant' : 'Undo my grant');
    undo.type = 'button';
    undo.addEventListener('click', () => { undoGrant(wish.id); });
    actions.appendChild(undo);
  }
  if (isParentUnlocked()) {
    const receivedBtn = el('button', 'btn btn-ghost', wish.received ? 'Mark as not received' : 'Mark as received');
    receivedBtn.type = 'button';
    receivedBtn.addEventListener('click', () => { toggleReceived(wish.id); });
    actions.appendChild(receivedBtn);

    const editBtn = el('button', 'btn btn-ghost', 'Edit');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => openEdit(wish.id));
    actions.appendChild(editBtn);

    const hideBtn = el('button', 'btn btn-ghost', wish.hidden ? 'Show on board' : 'Hide');
    hideBtn.type = 'button';
    hideBtn.addEventListener('click', () => { toggleHidden(wish.id); });
    actions.appendChild(hideBtn);

    if (storeMode() === 'cloud') appendCommunityActions(actions, wish);

    const del = el('button', 'btn btn-danger', 'Delete');
    del.type = 'button';
    del.addEventListener('click', () => requestDelete(wish.id));
    actions.appendChild(del);
  }
  card.appendChild(actions);
  return card;
}

function communityLabel(status) {
  if (status === 'approved') return 'On the community board';
  if (status === 'flagged') return 'Community: reported, hidden for review';
  return 'Community: waiting for approval';
}

function appendCommunityActions(actions, wish) {
  if (wish.sharePublic && wish.publicStatus !== 'approved' && !wish.hidden) {
    const approve = el('button', 'btn btn-ghost', 'Approve for community');
    approve.type = 'button';
    approve.addEventListener('click', () => { runCommunity(() => WishboardStore.reviewPublic(wish.id, true)); });
    actions.appendChild(approve);
  }
  const share = el('button', 'btn btn-ghost', wish.sharePublic ? 'Stop sharing' : 'Share to community');
  share.type = 'button';
  share.addEventListener('click', () => toggleCommunity(wish));
  actions.appendChild(share);
}

function toggleCommunity(wish) {
  if (wish.sharePublic) {
    runCommunity(() => WishboardStore.setPublic(wish.id, false));
    return;
  }
  const first = String(wish.name || '').trim().split(/\s+/)[0];
  openConfirm({
    title: 'Share to the community board?',
    lead: 'Only "' + first + '" and the wish text will be shown to everyone. Nothing appears until you approve it.',
    ok: 'Share and wait for approval',
    action: () => runCommunity(() => WishboardStore.setPublic(wish.id, true)),
  });
}

async function runCommunity(fn) {
  try {
    await fn();
    await refreshWishes();
  } catch (ex) {
    openConfirm({
      title: 'Could not update sharing',
      lead: ex.message || 'Please try again.',
      ok: 'OK',
      action: () => {},
    });
  }
}

function renderBoard() {
  const list = visibleWishes();
  els.board.replaceChildren();
  list.forEach((wish) => els.board.appendChild(renderCard(wish)));
  if (state.wishes.length === 0) {
    els.emptyState.hidden = false;
    els.emptyState.textContent = canPinWish()
      ? 'The board is waiting for wishes. Pin the first one above!'
      : 'The board is waiting for wishes.';
  } else if (list.length === 0) {
    els.emptyState.hidden = false;
    els.emptyState.textContent = 'No wishes match this filter yet.';
  } else {
    els.emptyState.hidden = true;
  }
  const visible = state.wishes.filter((w) => !w.hidden);
  const total = visible.length;
  const open = visible.filter((w) => !w.received && !w.grant).length;
  const hiddenCount = state.wishes.filter((w) => w.hidden).length;
  let label = total === 0
    ? 'No wishes yet'
    : total + (total === 1 ? ' wish' : ' wishes') + ' • ' + open + ' still open';
  if (isParentUnlocked() && hiddenCount) {
    label += ' • ' + hiddenCount + ' hidden';
  }
  els.wishCount.textContent = label;
}

function renderFooter() {
  const on = isParentUnlocked();
  const local = storeMode() === 'local';
  els.btnParent.hidden = on || !local;
  els.btnLock.hidden = !on || !local;
  els.btnExport.hidden = !on;
  els.btnImport.hidden = !on || !local;
  els.btnChangePin.hidden = !on || !local;
  if (els.btnClearAll) els.btnClearAll.hidden = !on;
  if (els.btnFamily) els.btnFamily.hidden = !(local && window.WishboardStore && WishboardStore.cloudAvailable);
  els.btnParent.textContent = state.hasPin ? 'Parent mode' : 'Set parent PIN';
  if (els.composer) els.composer.hidden = !canPinWish();
  if (storeMode() === 'cloud' && cloudRole() === 'kid' && els.kidName && !els.kidName.value) {
    els.kidName.value = WishboardStore.board.display_name || '';
  }
}

function updateCharCounts() {
  document.querySelectorAll('.char-count').forEach((node) => {
    const field = $(node.dataset.for);
    if (!field) return;
    node.textContent = field.value.length + ' / ' + node.dataset.max;
  });
}

function renderChrome() {
  const mode = storeMode();
  if (mode === 'cloud' || mode === 'legacy') {
    renderCloudChrome(mode);
    return;
  }
  if (els.tagline) {
    els.tagline.textContent = 'Kids pin a gift wish. Anyone can be a Secret Santa. In this mode everything stays on this device.';
  }
  if (els.privacyNote) {
    els.privacyNote.textContent = 'Privacy first: only a first name or nickname is needed. In this mode, wishes stay in this browser on this device.';
  }
  if (els.parentHint) {
    els.parentHint.textContent = 'This PIN is a gentle lock so kids do not delete wishes or peek at Secret Santa names. It is stored only on this device, as a hash. It is not strong security.';
  }
  if (els.syncStatus) {
    els.syncStatus.className = 'sync-status ' + (state.syncError ? 'warn' : 'local');
    if (state.syncError) {
      els.syncStatus.textContent = state.syncError.indexOf('device-only') !== -1
        ? state.syncError
        : 'Family boards could not be reached, so this browser is using device-only storage. ' + state.syncError;
    } else if (window.WishboardStore && WishboardStore.cloudAvailable) {
      els.syncStatus.textContent = 'Using this device only. Tap Family boards at the bottom to share a private board with your family.';
    } else {
      els.syncStatus.textContent = 'Using this device only. Connect a free Supabase project to sync across phones and tablets.';
    }
  }
}

function renderCloudChrome(mode) {
  const board = WishboardStore.board;
  if (els.tagline) {
    els.tagline.textContent = 'Kids pin a gift wish. Secret Santas grant them in secret. Each family board is private and shared with a link.';
  }
  if (els.privacyNote) {
    els.privacyNote.textContent = 'Privacy first: only first names are used. Your board is private to people with your link. Secret Santa names are only shown to parents and to the Secret Santa who offered. Nothing is public unless a parent shares and approves a wish.';
  }
  if (!els.syncStatus) return;
  if (mode === 'legacy') {
    els.syncStatus.className = 'sync-status warn';
    els.syncStatus.textContent = 'The wish board is being updated. You can look, but changes are paused. ' + WishboardCloud.UPDATE_NEEDED;
    return;
  }
  els.syncStatus.className = 'sync-status shared';
  els.syncStatus.textContent = board
    ? 'Family board is on. Wishes and Secret Santa grants appear on every device that joined.'
    : 'Open or join a family board to see wishes.';
  if (state.syncError) {
    els.syncStatus.className = 'sync-status warn';
    els.syncStatus.textContent = state.syncError;
  }
}

function render() {
  renderChrome();
  renderAvatars();
  renderFilters();
  renderBoard();
  renderFooter();
  updateCharCounts();
}

async function refreshWishes() {
  const token = isParentUnlocked() && window.WishboardStore ? WishboardStore.getParentToken() : null;
  if (window.WishboardStore && storeMode() !== 'local') {
    try {
      state.wishes = await WishboardStore.loadWishes();
      if (storeMode() === 'cloud') state.syncError = null;
    } catch (ex) {
      state.syncError = ex.message || 'Could not load the wish board. Please try again.';
    }
    state.mode = WishboardStore.mode;
    render();
    if (window.WishboardFamily) WishboardFamily.renderBoardBar();
    return;
  }
  if (window.WishboardStore) {
    state.wishes = await WishboardStore.loadWishes(token);
    if (token && !WishboardStore.getParentToken()) {
      state.parent = false;
      state.parentToken = null;
      sessionStorage.removeItem(SESSION_PARENT);
    } else if (token) {
      state.parentToken = WishboardStore.getParentToken();
    }
    state.hasPin = await WishboardStore.hasPin();
    state.mode = WishboardStore.mode;
  }
  render();
}

function persist() {
  if (window.WishboardStore) WishboardStore.saveLocal(state.wishes);
  else saveJson(STORAGE.wishes, state.wishes);
}

async function addWish(data) {
  const wish = await WishboardStore.addWish(data, state.wishes);
  return wish;
}

function showFormError(msg) {
  els.formError.hidden = !msg;
  els.formError.textContent = msg || '';
}

async function onWishSubmit(event) {
  event.preventDefault();
  const data = {
    name: els.kidName.value,
    age: els.kidAge.value,
    wish: els.wishText.value,
    why: els.wishWhy.value,
    avatar: els.avatar.value,
  };
  const err = validateWishFields(data);
  showFormError(err);
  if (err) return;
  try {
    await addWish(data);
    els.wishForm.reset();
    els.avatar.value = '🎄';
    showFormError('');
    state.filter = 'all';
    await refreshWishes();
  } catch (ex) {
    showFormError(ex.message || 'That wish could not be saved. Please try again.');
  }
}

function closeDialog(dialog) {
  if (dialog.open && typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

function openDialog(dialog) {
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

function openGrant(wishId) {
  const wish = state.wishes.find((w) => w.id === wishId);
  if (!wish || wish.grant || wish.received) return;
  state.pendingGrantId = wishId;
  els.grantWishPreview.textContent = wish.name + ' wishes for: ' + wish.wish;
  els.granterName.value = '';
  els.granterNote.value = '';
  els.grantError.hidden = true;
  openDialog(els.grantDialog);
  els.granterName.focus();
}

async function onGrantSubmit(event) {
  event.preventDefault();
  const wish = state.wishes.find((w) => w.id === state.pendingGrantId);
  if (!wish) return;
  const granter = els.granterName.value.trim() || 'Secret Santa';
  const note = els.granterNote.value.trim();
  if (granter.length > LIMITS.granterMax) {
    els.grantError.hidden = false;
    els.grantError.textContent = 'Please keep the name a little shorter.';
    return;
  }
  if (note.length > LIMITS.noteMax) {
    els.grantError.hidden = false;
    els.grantError.textContent = 'Please shorten the note a little.';
    return;
  }
  if (findProfanity(granter + ' ' + note)) {
    els.grantError.hidden = false;
    els.grantError.textContent = 'Let us keep this wish list kind and festive. Please try different words.';
    return;
  }
  try {
    const token = await WishboardStore.grantWish(wish.id, granter, note);
    if (!WishboardStore.isShared()) {
      wish.grant = {
        grantId: token,
        grantedBy: granter,
        note,
        grantedAt: new Date().toISOString(),
      };
      persist();
    }
    closeDialog(els.grantDialog);
    await refreshWishes();
  } catch (ex) {
    els.grantError.hidden = false;
    els.grantError.textContent = ex.message || 'That grant could not be saved. Please try again.';
  }
}

async function undoGrant(wishId) {
  const wish = state.wishes.find((w) => w.id === wishId);
  if (!wish || !wish.grant || !canUndoGrant(wish)) return;
  try {
    await WishboardStore.undoGrant(wishId);
    if (!WishboardStore.isShared()) {
      wish.grant = null;
      persist();
    }
    await refreshWishes();
  } catch (ex) {
    openConfirm({
      title: 'Could not undo that grant',
      lead: ex.message || 'Please try again.',
      ok: 'OK',
      action: () => {},
    });
  }
}

async function toggleReceived(wishId) {
  if (!isParentUnlocked()) return;
  const wish = state.wishes.find((w) => w.id === wishId);
  if (!wish) return;
  try {
    state.wishes = await WishboardStore.markReceived(
      wishId,
      !wish.received,
      WishboardStore.getParentToken(),
      state.wishes,
    );
    await refreshWishes();
  } catch (ex) {
    openConfirm({
      title: 'Could not update that wish',
      lead: ex.message || 'Please try again.',
      ok: 'OK',
      action: () => {},
    });
  }
}

async function toggleHidden(wishId) {
  if (!isParentUnlocked()) return;
  const wish = state.wishes.find((w) => w.id === wishId);
  if (!wish) return;
  try {
    state.wishes = await WishboardStore.hideWish(
      wishId,
      !wish.hidden,
      WishboardStore.getParentToken(),
      state.wishes,
    );
    await refreshWishes();
  } catch (ex) {
    openConfirm({
      title: 'Could not hide that wish',
      lead: ex.message || 'Please try again.',
      ok: 'OK',
      action: () => {},
    });
  }
}

function requestDelete(wishId) {
  if (!isParentUnlocked()) return;
  const wish = state.wishes.find((w) => w.id === wishId);
  if (!wish) return;
  openConfirm({
    title: 'Delete this wish?',
    lead: 'This will remove "' + wish.wish + '" for ' + wish.name + '. This cannot be undone, except by importing a backup.',
    ok: 'Yes, delete it',
    action: async () => {
      try {
        state.wishes = await WishboardStore.deleteWish(wishId, WishboardStore.getParentToken(), state.wishes);
        await refreshWishes();
      } catch (ex) {
        openConfirm({
          title: 'Could not delete that wish',
          lead: ex.message || 'Please try again.',
          ok: 'OK',
          action: () => {},
        });
      }
    },
  });
}

function openEdit(wishId) {
  const wish = state.wishes.find((w) => w.id === wishId);
  if (!wish || !isParentUnlocked()) return;
  els.editForm.dataset.wishId = wish.id;
  els.editName.value = wish.name || '';
  els.editAge.value = wish.age == null ? '' : String(wish.age);
  els.editWish.value = wish.wish || '';
  els.editWhy.value = wish.why || '';
  els.editAvatar.value = AVATARS.includes(wish.avatar) ? wish.avatar : '🎄';
  els.editError.hidden = true;
  els.editError.textContent = '';
  fillAvatarPicker(els.editAvatarPicker, els.editAvatar);
  updateCharCounts();
  openDialog(els.editDialog);
  els.editName.focus();
}

function editFormData() {
  return {
    name: els.editName.value,
    age: els.editAge.value,
    wish: els.editWish.value,
    why: els.editWhy.value,
    avatar: els.editAvatar.value,
  };
}

async function onEditSubmit(event) {
  event.preventDefault();
  const wishId = els.editForm.dataset.wishId;
  const data = editFormData();
  const err = validateWishFields(data);
  els.editError.hidden = !err;
  els.editError.textContent = err || '';
  if (err) return;
  try {
    state.wishes = await WishboardStore.updateWish(
      wishId,
      data,
      WishboardStore.getParentToken(),
      state.wishes,
    );
    closeDialog(els.editDialog);
    await refreshWishes();
  } catch (ex) {
    els.editError.hidden = false;
    els.editError.textContent = ex.message || 'That wish could not be updated. Please try again.';
  }
}

function requestClearAll() {
  if (!isParentUnlocked()) return;
  openConfirm({
    title: 'Clear the whole wish list?',
    lead: 'This will delete every wish on the board, including hidden ones and Secret Santa notes. This cannot be undone, except by importing a backup.',
    ok: 'Yes, continue',
    action: () => {
      openConfirm({
        title: 'Type CLEAR to confirm',
        lead: 'If you are sure you want to delete every wish, type CLEAR below.',
        ok: 'Delete every wish',
        typeToConfirm: 'CLEAR',
        action: async () => {
          try {
            state.wishes = await WishboardStore.clearWishes(WishboardStore.getParentToken());
            await refreshWishes();
          } catch (ex) {
            openConfirm({
              title: 'Could not clear the wish list',
              lead: ex.message || 'Please try again.',
              ok: 'OK',
              action: () => {},
            });
          }
        },
      });
    },
  });
}

function hideReplaceButton() {
  if (els.confirmReplace) els.confirmReplace.hidden = true;
  state.importIncoming = null;
}

function resetConfirmType() {
  state.confirmPhrase = '';
  if (els.confirmTypeWrap) els.confirmTypeWrap.hidden = true;
  if (els.confirmType) {
    els.confirmType.value = '';
    els.confirmType.required = false;
  }
  if (els.confirmTypeError) {
    els.confirmTypeError.hidden = true;
    els.confirmTypeError.textContent = '';
  }
}

function openConfirm({ title, lead, ok, action, typeToConfirm }) {
  hideReplaceButton();
  resetConfirmType();
  state.confirmAction = action;
  state.confirmPhrase = typeToConfirm || '';
  els.confirmTitle.textContent = title;
  els.confirmLead.textContent = lead;
  els.confirmOk.textContent = ok || 'Yes, continue';
  if (typeToConfirm && els.confirmTypeWrap) {
    els.confirmTypeWrap.hidden = false;
    els.confirmType.required = true;
    els.confirmType.placeholder = typeToConfirm;
  }
  openDialog(els.confirmDialog);
  if (typeToConfirm && els.confirmType) els.confirmType.focus();
}

function hasPin() {
  return Boolean(state.hasPin);
}

function openParentDialog(mode) {
  const changing = mode === 'change' && hasPin();
  els.parentForm.dataset.mode = changing ? 'change' : (hasPin() && mode !== 'setup' ? 'unlock' : 'setup');
  if (els.parentForm.dataset.mode === 'setup') {
    els.parentTitle.textContent = 'Set a parent PIN';
    els.parentLead.textContent = 'Choose a 4 to 8 digit PIN. You will need it to edit or delete wishes, mark them as received, export the list, or see Secret Santa names.';
    els.pinConfirmWrap.hidden = false;
    els.parentPinConfirm.required = true;
  } else if (els.parentForm.dataset.mode === 'change') {
    els.parentTitle.textContent = 'Change parent PIN';
    els.parentLead.textContent = 'Enter a new 4 to 8 digit PIN, then confirm it.';
    els.pinConfirmWrap.hidden = false;
    els.parentPinConfirm.required = true;
  } else {
    els.parentTitle.textContent = 'Unlock parent mode';
    els.parentLead.textContent = 'Enter your parent PIN to manage wishes and see who is granting them.';
    els.pinConfirmWrap.hidden = true;
    els.parentPinConfirm.required = false;
  }
  els.parentPin.value = '';
  els.parentPinConfirm.value = '';
  els.parentError.hidden = true;
  openDialog(els.parentDialog);
  els.parentPin.focus();
}

async function onParentSubmit(event) {
  event.preventDefault();
  const pin = els.parentPin.value.trim();
  const confirmPin = els.parentPinConfirm.value.trim();
  const mode = els.parentForm.dataset.mode;
  if (!/^\d{4,8}$/.test(pin)) {
    els.parentError.hidden = false;
    els.parentError.textContent = 'Please use a PIN of 4 to 8 digits.';
    return;
  }
  try {
    if (mode === 'setup' || mode === 'change') {
      if (pin !== confirmPin) {
        els.parentError.hidden = false;
        els.parentError.textContent = 'The two PINs do not match.';
        return;
      }
      if (mode === 'change') {
        await WishboardStore.changePin(pin, WishboardStore.getParentToken());
        await setParentUnlocked(true, WishboardStore.getParentToken());
      } else {
        const token = await WishboardStore.setPin(pin);
        state.hasPin = true;
        await setParentUnlocked(true, token);
      }
      closeDialog(els.parentDialog);
      await refreshWishes();
    } else {
      const token = await WishboardStore.unlock(pin);
      state.hasPin = true;
      await setParentUnlocked(true, token);
      closeDialog(els.parentDialog);
      await refreshWishes();
    }
  } catch (err) {
    els.parentError.hidden = false;
    els.parentError.textContent = err.message || 'Something went wrong while checking the PIN. Please try again.';
    console.warn(err);
  }
}

function exportJson() {
  if (!isParentUnlocked()) return;
  const payload = {
    exportedAt: new Date().toISOString(),
    version: 1,
    wishes: state.wishes,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'christmas-wish-board.json';
  a.click();
  URL.revokeObjectURL(url);
}

function sanitizeImported(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || '').trim();
  const wish = String(raw.wish || '').trim();
  if (!name || !wish) return null;
  if (validateWishFields({
    name,
    age: raw.age == null || raw.age === '' ? '' : raw.age,
    wish,
    why: raw.why || '',
  })) return null;
  const grant = raw.grant && typeof raw.grant === 'object' ? {
    grantId: String(raw.grant.grantId || uid()),
    grantedBy: String(raw.grant.grantedBy || 'Secret Santa').slice(0, LIMITS.granterMax),
    note: String(raw.grant.note || '').slice(0, LIMITS.noteMax),
    grantedAt: String(raw.grant.grantedAt || new Date().toISOString()),
  } : null;
  if (grant && findProfanity(grant.grantedBy + ' ' + grant.note)) return null;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : uid(),
    name,
    age: raw.age == null || raw.age === '' ? null : Number(raw.age),
    wish,
    why: String(raw.why || '').trim(),
    avatar: AVATARS.includes(raw.avatar) ? raw.avatar : '🎄',
    createdAt: String(raw.createdAt || new Date().toISOString()),
    received: Boolean(raw.received),
    receivedAt: raw.receivedAt || null,
    grant,
  };
}

async function mergeWishes(incoming) {
  if (WishboardStore.isShared()) {
    for (const raw of incoming) {
      const wish = sanitizeImported(raw);
      if (!wish) continue;
      try {
        await WishboardStore.addWish(wish, state.wishes, { bypassCooldown: true });
      } catch (err) {
        console.warn('Skipped an imported wish', err);
      }
    }
    await refreshWishes();
    return;
  }
  const byId = new Map(state.wishes.map((w) => [w.id, w]));
  incoming.forEach((raw) => {
    const wish = sanitizeImported(raw);
    if (!wish) return;
    if (byId.has(wish.id)) {
      const current = byId.get(wish.id);
      const currentTime = Date.parse((current.grant && current.grant.grantedAt) || current.createdAt || 0);
      const nextTime = Date.parse((wish.grant && wish.grant.grantedAt) || wish.createdAt || 0);
      if (nextTime >= currentTime) byId.set(wish.id, Object.assign({}, current, wish));
    } else {
      byId.set(wish.id, wish);
    }
  });
  state.wishes = [...byId.values()];
  persist();
  render();
}

async function replaceWishes(incoming) {
  if (WishboardStore.isShared()) {
    openConfirm({
      title: 'Replace is not available on the shared board',
      lead: 'To keep family wishes safe, the shared board can only merge imported wishes. Use Hide or Delete in parent mode to tidy the board.',
      ok: 'OK',
      action: () => {},
    });
    return;
  }
  state.wishes = incoming.map(sanitizeImported).filter(Boolean);
  persist();
  render();
}

function openImportChooser(incoming) {
  state.importIncoming = incoming;
  state.confirmAction = () => {
    const data = state.importIncoming;
    hideReplaceButton();
    if (data) mergeWishes(data);
  };
  els.confirmTitle.textContent = 'Import this list?';
  els.confirmLead.textContent = 'Merge keeps the wishes already on this board and adds new ones. Replace removes the current board and uses only the file.';
  els.confirmOk.textContent = 'Merge';
  if (els.confirmReplace) els.confirmReplace.hidden = false;
  openDialog(els.confirmDialog);
}

function importWithChoice(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(String(reader.result));
      const incoming = Array.isArray(data) ? data : data.wishes;
      if (!Array.isArray(incoming)) throw new Error('No wishes array');
      openImportChooser(incoming);
    } catch (err) {
      openConfirm({
        title: 'Import failed',
        lead: 'That file does not look like a wish list export. Please choose a JSON file saved from this site.',
        ok: 'OK',
        action: () => {},
      });
    }
  };
  reader.readAsText(file);
}

function visibleForPrint() {
  return [...state.wishes].sort((a, b) => a.name.localeCompare(b.name) || String(a.createdAt).localeCompare(String(b.createdAt)));
}

function wishesByName() {
  const groups = new Map();
  visibleForPrint().forEach((w) => {
    const key = w.name.trim();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(w);
  });
  return groups;
}

function statusLabel(wish) {
  if (wish.received) return 'Received';
  if (wish.grant) {
    if (isParentUnlocked()) return 'Being granted by ' + wish.grant.grantedBy;
    return 'Being granted by a Secret Santa';
  }
  return 'Still open';
}

function renderPrintList() {
  const root = els.printList;
  root.replaceChildren();
  if (state.wishes.length === 0) {
    root.appendChild(el('p', '', 'The board is empty.'));
    return;
  }
  wishesByName().forEach((list, name) => {
    const group = el('section', 'print-group');
    const age = (list.find((w) => w.age) || {}).age;
    group.appendChild(el('h3', '', age ? name + ', age ' + age : name));
    const ul = el('ul', '');
    list.forEach((wish) => {
      const li = el('li', 'print-item');
      let line = (wish.avatar || '🎄') + ' ' + wish.wish + ' (' + statusLabel(wish) + ')';
      if (wish.why) line += ' Why: ' + wish.why;
      if (isParentUnlocked() && wish.grant && wish.grant.note) line += ' Note: ' + wish.grant.note;
      li.textContent = line;
      ul.appendChild(li);
    });
    group.appendChild(ul);
    root.appendChild(group);
  });
}

function printText() {
  const lines = ['Christmas Wish Board', ''];
  wishesByName().forEach((list, name) => {
    const age = (list.find((w) => w.age) || {}).age;
    lines.push(age ? name + ', age ' + age : name);
    list.forEach((wish) => {
      let line = '- ' + wish.wish + ' [' + statusLabel(wish) + ']';
      if (wish.why) line += ' Why: ' + wish.why;
      if (isParentUnlocked() && wish.grant && wish.grant.note) line += ' Note: ' + wish.grant.note;
      lines.push(line);
    });
    lines.push('');
  });
  return lines.join('\n');
}

function openPrint() {
  renderPrintList();
  openDialog(els.printDialog);
}

function cacheEls() {
  els.snow = $('snow');
  els.countdown = $('countdown');
  els.countDays = $('count-days');
  els.countHours = $('count-hours');
  els.countMins = $('count-mins');
  els.countSecs = $('count-secs');
  els.countdownLabel = $('countdown-label');
  els.tagline = $('tagline');
  els.syncStatus = $('sync-status');
  els.privacyNote = $('privacy-note');
  els.parentHint = $('parent-hint');
  els.wishForm = $('wish-form');
  els.avatarPicker = $('avatar-picker');
  els.avatar = $('avatar');
  els.kidName = $('kid-name');
  els.kidAge = $('kid-age');
  els.wishText = $('wish-text');
  els.wishWhy = $('wish-why');
  els.formError = $('form-error');
  els.filters = $('filters');
  els.board = $('board');
  els.emptyState = $('empty-state');
  els.wishCount = $('wish-count');
  els.btnParent = $('btn-parent');
  els.btnLock = $('btn-lock');
  els.btnExport = $('btn-export');
  els.btnImport = $('btn-import');
  els.btnPrint = $('btn-print');
  els.btnChangePin = $('btn-change-pin');
  els.btnClearAll = $('btn-clear-all');
  els.btnFamily = $('btn-family');
  els.composer = $('composer');
  els.importFile = $('import-file');
  els.editDialog = $('edit-dialog');
  els.editForm = $('edit-form');
  els.editAvatarPicker = $('edit-avatar-picker');
  els.editAvatar = $('edit-avatar');
  els.editName = $('edit-kid-name');
  els.editAge = $('edit-kid-age');
  els.editWish = $('edit-wish-text');
  els.editWhy = $('edit-wish-why');
  els.editError = $('edit-error');
  els.editCancel = $('edit-cancel');
  els.confirmTypeWrap = $('confirm-type-wrap');
  els.confirmType = $('confirm-type');
  els.confirmTypeError = $('confirm-type-error');
  els.grantDialog = $('grant-dialog');
  els.grantForm = $('grant-form');
  els.grantWishPreview = $('grant-wish-preview');
  els.granterName = $('granter-name');
  els.granterNote = $('granter-note');
  els.grantError = $('grant-error');
  els.grantCancel = $('grant-cancel');
  els.parentDialog = $('parent-dialog');
  els.parentForm = $('parent-form');
  els.parentTitle = $('parent-title');
  els.parentLead = $('parent-lead');
  els.parentPin = $('parent-pin');
  els.parentPinConfirm = $('parent-pin-confirm');
  els.pinConfirmWrap = $('pin-confirm-wrap');
  els.parentError = $('parent-error');
  els.parentCancel = $('parent-cancel');
  els.confirmDialog = $('confirm-dialog');
  els.confirmForm = $('confirm-form');
  els.confirmTitle = $('confirm-title');
  els.confirmLead = $('confirm-lead');
  els.confirmCancel = $('confirm-cancel');
  els.confirmOk = $('confirm-ok');
  els.confirmReplace = $('confirm-replace');
  els.printDialog = $('print-dialog');
  els.printList = $('print-list');
  els.printCopy = $('print-copy');
  els.printGo = $('print-go');
  els.printClose = $('print-close');
}

function bindEvents() {
  els.wishForm.addEventListener('submit', onWishSubmit);
  els.wishText.addEventListener('input', updateCharCounts);
  els.wishWhy.addEventListener('input', updateCharCounts);
  els.grantForm.addEventListener('submit', onGrantSubmit);
  els.grantCancel.addEventListener('click', () => closeDialog(els.grantDialog));
  els.parentForm.addEventListener('submit', onParentSubmit);
  els.parentCancel.addEventListener('click', () => closeDialog(els.parentDialog));
  els.confirmForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (state.confirmPhrase) {
      const typed = String((els.confirmType && els.confirmType.value) || '').trim().toUpperCase();
      if (typed !== state.confirmPhrase.toUpperCase()) {
        if (els.confirmTypeError) {
          els.confirmTypeError.hidden = false;
          els.confirmTypeError.textContent = 'Please type ' + state.confirmPhrase + ' to confirm.';
        }
        return;
      }
    }
    const action = state.confirmAction;
    state.confirmAction = null;
    closeDialog(els.confirmDialog);
    hideReplaceButton();
    resetConfirmType();
    if (typeof action === 'function') action();
  });
  els.confirmCancel.addEventListener('click', () => {
    state.confirmAction = null;
    hideReplaceButton();
    resetConfirmType();
    closeDialog(els.confirmDialog);
  });
  els.confirmReplace.addEventListener('click', () => {
    const incoming = state.importIncoming;
    state.confirmAction = null;
    hideReplaceButton();
    closeDialog(els.confirmDialog);
    if (incoming) replaceWishes(incoming);
  });
  els.btnParent.addEventListener('click', () => openParentDialog(hasPin() ? 'unlock' : 'setup'));
  els.btnLock.addEventListener('click', () => { setParentUnlocked(false); });
  els.btnChangePin.addEventListener('click', () => openParentDialog('change'));
  els.btnExport.addEventListener('click', exportJson);
  els.btnImport.addEventListener('click', () => els.importFile.click());
  els.importFile.addEventListener('change', () => {
    const file = els.importFile.files && els.importFile.files[0];
    els.importFile.value = '';
    if (file) importWithChoice(file);
  });
  if (els.btnClearAll) els.btnClearAll.addEventListener('click', requestClearAll);
  if (els.btnFamily) {
    els.btnFamily.addEventListener('click', () => {
      WishboardStore.setPreferLocal(false);
      window.history.replaceState(null, '', window.location.pathname + '#family');
      window.location.reload();
    });
  }
  if (els.editForm) {
    els.editForm.addEventListener('submit', onEditSubmit);
    els.editWish.addEventListener('input', updateCharCounts);
    els.editWhy.addEventListener('input', updateCharCounts);
  }
  if (els.editCancel) els.editCancel.addEventListener('click', () => closeDialog(els.editDialog));
  els.btnPrint.addEventListener('click', openPrint);
  els.printClose.addEventListener('click', () => closeDialog(els.printDialog));
  els.printGo.addEventListener('click', () => window.print());
  els.printCopy.addEventListener('click', async () => {
    const textValue = printText();
    try {
      await navigator.clipboard.writeText(textValue);
      els.printCopy.textContent = 'Copied';
      setTimeout(() => { els.printCopy.textContent = 'Copy as text'; }, 1600);
    } catch (err) {
      window.prompt('Copy this list:', textValue);
    }
  });
}

async function init() {
  cacheEls();
  bindEvents();
  startLights();
  startSnow();
  tickCountdown();
  setInterval(tickCountdown, 1000);
  const route = window.WishboardLinks
    ? WishboardLinks.parseRoute(window.location)
    : { view: 'board' };
  const started = window.WishboardStore
    ? await WishboardStore.init(route)
    : { mode: 'local', ready: true };
  state.mode = started.mode;
  state.syncReady = started.ready;
  state.syncError = started.mode === 'legacy' ? null : (started.error || null);
  if (started.mode !== 'local' && window.WishboardFamily) {
    render();
    await WishboardFamily.init({
      openDialog,
      closeDialog,
      openConfirm,
      reloadBoard: reloadCloudBoard,
    }, route);
    return;
  }
  const token = window.WishboardStore ? WishboardStore.getParentToken() : null;
  if (token) {
    state.parent = true;
    state.parentToken = token;
    sessionStorage.setItem(SESSION_PARENT, '1');
  } else if (sessionStorage.getItem(SESSION_PARENT) === '1' && started.mode === 'local') {
    state.parent = true;
    state.parentToken = 'local';
  }
  await refreshWishes();
  if (window.WishboardStore) {
    WishboardStore.subscribe(() => { refreshWishes(); });
  }
  render();
}

async function reloadCloudBoard() {
  WishboardStore.unsubscribe();
  state.filter = 'all';
  state.wishes = [];
  if (els.kidName) els.kidName.value = '';
  await refreshWishes();
  WishboardStore.subscribe(() => { refreshWishes(); });
}

window.Wishboard = {
  validateWishFields,
  findProfanity,
  validateName,
  addWish,
  getState: () => state,
  STORAGE,
  refreshWishes,
  openEdit,
  requestClearAll,
  canPinWish,
  canGrantWish,
  disableCooldowns() {
    if (window.WishboardStore) WishboardStore.disableCooldowns();
  },
};

document.addEventListener('DOMContentLoaded', init);
