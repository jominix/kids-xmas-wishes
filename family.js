'use strict';

// UI for family boards: the sign-in and join gate, the board bar, family
// settings for parents, the claim dialog and the public community board.
// Data calls go through WishboardStore and its cloud layer.
(function (global) {
  const AFTER_SIGNIN_KEY = 'xmas-wishboard-after-signin-v2';
  const Links = global.WishboardLinks;
  const Validation = global.WishboardValidation;

  const els = {};
  let ctx = null;
  let pendingEmail = '';
  let reportWishId = null;
  let rotateArmed = false;

  function $(id) {
    return document.getElementById(id);
  }

  function store() {
    return global.WishboardStore;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(label, className, onClick) {
    const b = el('button', className || 'btn btn-ghost', label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  function showError(node, message) {
    if (!node) return;
    node.hidden = !message;
    node.textContent = message || '';
  }

  function roleLabel(role) {
    if (role === 'parent') return 'Parent';
    if (role === 'kid') return 'Kid';
    if (role === 'giver') return 'Secret Santa';
    return '';
  }

  function cacheEls() {
    [
      'board-main', 'gate-main', 'community-main', 'owner-main', 'link-admin', 'link-admin-gate', 'board-bar', 'board-bar-name', 'board-bar-role',
      'btn-family-settings', 'btn-switch-board', 'gate-notice', 'gate-boards', 'gate-board-list',
      'gate-signed-out', 'gate-signed-in', 'gate-signed-in-as', 'signin-form', 'signin-email',
      'signin-error', 'signin-submit', 'code-form', 'code-input', 'code-error', 'code-back',
      'create-form', 'create-name', 'create-parent-name', 'create-error', 'btn-open-claim',
      'join-form', 'join-code', 'join-name', 'join-error', 'btn-use-local', 'btn-sign-out',
      'community-count', 'community-error', 'community-board', 'community-empty',
      'claim-dialog', 'claim-form', 'claim-code', 'claim-name', 'claim-error', 'claim-cancel',
      'admin-dialog', 'share-link', 'share-copy', 'share-code', 'share-rotate', 'admin-members',
      'admin-approvals', 'admin-reports', 'admin-error', 'admin-close', 'admin-sign-out',
      'report-dialog', 'report-form', 'report-preview', 'report-reason', 'report-error', 'report-cancel',
    ].forEach((id) => {
      els[id] = $(id);
    });
  }

  // ---------------------------------------------------------------------------
  // Views
  // ---------------------------------------------------------------------------

  function setView(view) {
    els['board-main'].hidden = view !== 'board';
    els['gate-main'].hidden = view !== 'gate';
    els['community-main'].hidden = view !== 'community';
    els['owner-main'].hidden = view !== 'admin';
    document.body.dataset.view = view;
    renderBoardBar(view);
  }

  function renderBoardBar(view) {
    const s = store();
    const board = s.mode === 'cloud' ? s.board : null;
    const show = Boolean(board) && view === 'board';
    els['board-bar'].hidden = !show;
    if (!show) return;
    els['board-bar-name'].textContent = board.name;
    els['board-bar-role'].textContent = 'You are ' + board.display_name + ' (' + roleLabel(board.role) + ')';
    els['btn-family-settings'].hidden = board.role !== 'parent';
    els['link-admin'].hidden = !s.isAdmin;
  }

  async function showBoard() {
    setView('board');
    await ctx.reloadBoard();
  }

  function showGate(options) {
    const opts = options || {};
    const s = store();
    setView('gate');
    showError(els['gate-notice'], opts.notice || '');
    renderGateBoards();
    const signedIn = s.isSignedInWithEmail();
    els['gate-signed-out'].hidden = signedIn;
    els['gate-signed-in'].hidden = !signedIn;
    els['btn-sign-out'].hidden = !s.user;
    els['link-admin-gate'].hidden = !s.isAdmin;
    if (signedIn) {
      els['gate-signed-in-as'].textContent = 'Signed in as ' + (s.user.email || 'a grown-up') + '.';
    }
    if (opts.joinCode != null) els['join-code'].value = opts.joinCode;
  }

  function renderGateBoards() {
    const s = store();
    const list = els['gate-board-list'];
    list.replaceChildren();
    els['gate-boards'].hidden = s.boards.length === 0;
    s.boards.forEach((b) => {
      const row = el('div', 'gate-board-row');
      row.appendChild(el('span', 'gate-board-name', b.name + ' (' + roleLabel(b.role) + ')'));
      row.appendChild(button('Open', 'btn btn-primary', () => openBoard(b.board_id)));
      list.appendChild(row);
    });
  }

  async function openBoard(boardId) {
    const s = store();
    s.selectBoard(s.boards.find((b) => b.board_id === boardId));
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    await showBoard();
  }

  // The owner dashboard. Signed-out visitors are sent to sign in and come back
  // here afterwards; everyone else is checked by the server.
  async function showAdmin() {
    const s = store();
    if (s.mode === 'legacy') {
      showGate({ notice: global.WishboardCloud.UPDATE_NEEDED });
      return;
    }
    if (!s.isSignedInWithEmail()) {
      localStorage.setItem(AFTER_SIGNIN_KEY, 'admin');
      showGate({ notice: 'Please sign in with your email to open the owner dashboard.' });
      return;
    }
    localStorage.removeItem(AFTER_SIGNIN_KEY);
    setView('admin');
    await global.WishboardAdmin.open(s.cloud);
  }

  async function showCommunity() {
    setView('community');
    const s = store();
    const board = els['community-board'];
    board.replaceChildren();
    showError(els['community-error'], '');
    if (!s.cloud || s.mode !== 'cloud') {
      showError(els['community-error'], s.mode === 'legacy'
        ? global.WishboardCloud.UPDATE_NEEDED
        : 'The community board needs the shared Supabase board.');
      els['community-empty'].hidden = true;
      els['community-count'].textContent = '';
      return;
    }
    try {
      const rows = await s.cloud.publicWishes();
      els['community-empty'].hidden = rows.length > 0;
      els['community-count'].textContent = rows.length
        ? rows.length + (rows.length === 1 ? ' shared wish' : ' shared wishes')
        : '';
      rows.forEach((row) => board.appendChild(renderCommunityCard(row)));
    } catch (err) {
      showError(els['community-error'], err.message);
    }
  }

  function renderCommunityCard(row) {
    const card = el('article', 'wish-card community-card');
    card.dataset.tone = String(Math.abs(hashTone(row.id)) % 6);
    card.appendChild(el('span', 'pin'));
    card.appendChild(el('h3', 'card-name', row.first_name));
    card.appendChild(el('p', 'card-wish', row.wish));
    const actions = el('div', 'card-actions');
    actions.appendChild(button('Report', 'btn btn-ghost btn-report', () => openReport(row)));
    card.appendChild(actions);
    return card;
  }

  function hashTone(id) {
    let n = 0;
    String(id).split('').forEach((ch) => { n = (n * 31 + ch.charCodeAt(0)) >>> 0; });
    return n;
  }

  // ---------------------------------------------------------------------------
  // Routing
  // ---------------------------------------------------------------------------

  async function applyRoute(route) {
    const s = store();
    if (route.view === 'community') {
      await showCommunity();
      return;
    }
    if (s.mode !== 'cloud' && route.view !== 'admin') {
      await showBoard();
      return;
    }
    if (route.view === 'admin' || (route.view === 'board' && s.isSignedInWithEmail() && localStorage.getItem(AFTER_SIGNIN_KEY) === 'admin')) {
      await showAdmin();
      return;
    }
    if (route.view === 'join') {
      showGate({ joinCode: route.joinCode || '' });
      if (els['join-name']) els['join-name'].focus();
      return;
    }
    if (route.view === 'claim' || localStorage.getItem(AFTER_SIGNIN_KEY) === 'claim') {
      if (s.isSignedInWithEmail()) {
        localStorage.removeItem(AFTER_SIGNIN_KEY);
        showGate();
        openClaim();
      } else {
        localStorage.setItem(AFTER_SIGNIN_KEY, 'claim');
        showGate({ notice: route.authError || 'Sign in with your email first, then you can claim your board.' });
      }
      return;
    }
    if (route.view === 'gate' || !s.board) {
      showGate({ notice: route.authError || '' });
      return;
    }
    await showBoard();
  }

  // ---------------------------------------------------------------------------
  // Sign in, create, join, claim
  // ---------------------------------------------------------------------------

  async function onSignIn(event) {
    event.preventDefault();
    const email = els['signin-email'].value.trim();
    if (!Links.isValidEmail(email)) {
      showError(els['signin-error'], 'Please enter a valid email address.');
      return;
    }
    showError(els['signin-error'], '');
    els['signin-submit'].disabled = true;
    try {
      await store().cloud.sendMagicLink(email, Links.siteBase(location));
      pendingEmail = email;
      els['signin-form'].hidden = true;
      els['code-form'].hidden = false;
      els['code-input'].focus();
    } catch (err) {
      showError(els['signin-error'], err.message);
    } finally {
      els['signin-submit'].disabled = false;
    }
  }

  async function onCode(event) {
    event.preventDefault();
    const code = els['code-input'].value.replace(/\s+/g, '');
    if (!/^\d{6,10}$/.test(code)) {
      showError(els['code-error'], 'Please type the number code from the email.');
      return;
    }
    try {
      await store().cloud.verifyEmailCode(pendingEmail, code);
      await store().refreshSession();
      els['code-form'].hidden = true;
      els['signin-form'].hidden = false;
      els['code-input'].value = '';
      await applyRoute(Links.parseRoute(location));
    } catch (err) {
      showError(els['code-error'], err.message);
    }
  }

  async function onCreate(event) {
    event.preventDefault();
    const name = els['create-name'].value.trim();
    const parentName = els['create-parent-name'].value.trim();
    if (!name || name.length > 40) {
      showError(els['create-error'], 'Please give the board a name of up to 40 characters.');
      return;
    }
    const nameErr = Validation.validateName(parentName) || (Validation.findProfanity(name) ? 'Please try different words for the board name.' : null);
    if (nameErr) {
      showError(els['create-error'], nameErr);
      return;
    }
    try {
      showError(els['create-error'], '');
      await store().createBoard(name, parentName);
      els['create-form'].reset();
      await showBoard();
      openAdmin();
    } catch (err) {
      showError(els['create-error'], err.message);
    }
  }

  async function onJoin(event) {
    event.preventDefault();
    const code = Links.normalizeShareCode(els['join-code'].value);
    const name = els['join-name'].value.trim();
    const picked = document.querySelector('input[name="join-role"]:checked');
    const role = picked ? picked.value : 'kid';
    if (!code) {
      showError(els['join-error'], 'Please paste the board link or code from a grown-up.');
      return;
    }
    const nameErr = Validation.validateName(name) || (Validation.findProfanity(name) ? 'Let us keep this wish list kind and festive. Please try different words.' : null);
    if (nameErr) {
      showError(els['join-error'], nameErr);
      return;
    }
    try {
      showError(els['join-error'], '');
      await store().joinBoard(code, role, name);
      els['join-form'].reset();
      history.replaceState(null, '', location.pathname + location.search);
      await showBoard();
    } catch (err) {
      showError(els['join-error'], err.message);
    }
  }

  function openClaim() {
    showError(els['claim-error'], '');
    els['claim-code'].value = '';
    ctx.openDialog(els['claim-dialog']);
    els['claim-code'].focus();
  }

  async function onClaim(event) {
    event.preventDefault();
    const code = Links.normalizeClaimCode(els['claim-code'].value);
    const name = els['claim-name'].value.trim();
    if (!code) {
      showError(els['claim-error'], 'Please paste the full claim code. It has 32 letters and numbers.');
      return;
    }
    const nameErr = Validation.validateName(name);
    if (nameErr) {
      showError(els['claim-error'], nameErr);
      return;
    }
    try {
      await store().claimBoard(code, name);
      ctx.closeDialog(els['claim-dialog']);
      history.replaceState(null, '', location.pathname + location.search);
      await showBoard();
    } catch (err) {
      showError(els['claim-error'], err.message);
    }
  }

  async function signOut() {
    store().unsubscribe();
    await store().signOut();
    ctx.closeDialog(els['admin-dialog']);
    showGate({ notice: 'You are signed out.' });
  }

  function useLocal() {
    store().setPreferLocal(true);
    history.replaceState(null, '', location.pathname);
    location.reload();
  }

  // ---------------------------------------------------------------------------
  // Family settings (parents)
  // ---------------------------------------------------------------------------

  async function openAdmin() {
    const s = store();
    if (!s.board || s.board.role !== 'parent') return;
    rotateArmed = false;
    els['share-rotate'].textContent = 'Make a new link';
    showError(els['admin-error'], '');
    ctx.openDialog(els['admin-dialog']);
    await renderAdmin();
  }

  async function renderAdmin() {
    const s = store();
    const boardId = s.board.board_id;
    try {
      const [code, members, reports, wishes] = await Promise.all([
        s.cloud.shareCode(boardId),
        s.cloud.members(boardId),
        s.cloud.reports(boardId),
        s.cloud.wishes(boardId),
      ]);
      showShareCode(code);
      renderMembers(members);
      renderApprovals(wishes.filter((w) => w.sharePublic));
      renderReports(reports);
    } catch (err) {
      showError(els['admin-error'], err.message);
    }
  }

  function showShareCode(code) {
    els['share-code'].textContent = code;
    els['share-link'].value = Links.buildShareLink(location, code);
  }

  function renderMembers(members) {
    const root = els['admin-members'];
    root.replaceChildren();
    members.forEach((m) => {
      const row = el('div', 'admin-row');
      row.appendChild(el('span', 'admin-row-name', m.display_name + (m.is_self ? ' (you)' : '')));
      const select = el('select', 'admin-role');
      select.setAttribute('aria-label', 'Role for ' + m.display_name);
      ['parent', 'kid', 'giver'].forEach((r) => {
        const opt = el('option', '', roleLabel(r));
        opt.value = r;
        opt.selected = r === m.role;
        select.appendChild(opt);
      });
      select.addEventListener('change', () => adminAction(() => store().cloud.setMemberRole(store().board.board_id, m.user_id, select.value)));
      row.appendChild(select);
      if (!m.is_self) {
        row.appendChild(button('Remove', 'btn btn-danger', () => adminAction(() => store().cloud.removeMember(store().board.board_id, m.user_id))));
      }
      root.appendChild(row);
    });
  }

  function publicStatusLabel(status) {
    if (status === 'approved') return 'On the community board';
    if (status === 'flagged') return 'Reported, hidden until you review it';
    return 'Waiting for your approval';
  }

  function renderApprovals(wishes) {
    const root = els['admin-approvals'];
    root.replaceChildren();
    if (!wishes.length) {
      root.appendChild(el('p', 'hint', 'No wishes are shared yet. Use "Share to community" on a wish card.'));
      return;
    }
    wishes.forEach((w) => {
      const row = el('div', 'admin-row');
      row.appendChild(el('span', 'admin-row-name', w.name.split(' ')[0] + ': ' + w.wish));
      row.appendChild(el('span', 'admin-row-status', publicStatusLabel(w.publicStatus)));
      if (w.publicStatus !== 'approved') {
        row.appendChild(button('Approve', 'btn btn-primary', () => adminAction(() => store().reviewPublic(w.id, true))));
      }
      row.appendChild(button('Stop sharing', 'btn btn-ghost', () => adminAction(() => store().reviewPublic(w.id, false))));
      root.appendChild(row);
    });
  }

  function renderReports(reports) {
    const root = els['admin-reports'];
    root.replaceChildren();
    const open = reports.filter((r) => !r.resolved_at);
    if (!open.length) {
      root.appendChild(el('p', 'hint', 'No open reports.'));
      return;
    }
    open.forEach((r) => {
      const row = el('div', 'admin-row');
      row.appendChild(el('span', 'admin-row-name', r.wish + (r.reason ? ' (reason: ' + r.reason + ')' : '')));
      root.appendChild(row);
    });
  }

  async function adminAction(fn) {
    showError(els['admin-error'], '');
    try {
      await fn();
      await store().refreshSession(store().board.board_id);
      if (!store().board || store().board.role !== 'parent') {
        ctx.closeDialog(els['admin-dialog']);
        await showBoard();
        return;
      }
      await renderAdmin();
      await ctx.reloadBoard();
    } catch (err) {
      showError(els['admin-error'], err.message);
    }
  }

  async function copyShareLink() {
    const text = els['share-link'].value;
    try {
      await navigator.clipboard.writeText(text);
      els['share-copy'].textContent = 'Copied';
    } catch (err) {
      els['share-link'].select();
      els['share-copy'].textContent = 'Press copy';
    }
    setTimeout(() => { els['share-copy'].textContent = 'Copy link'; }, 1600);
  }

  async function rotateShareCode() {
    if (!rotateArmed) {
      rotateArmed = true;
      els['share-rotate'].textContent = 'Tap again to make a new link. The old one will stop working.';
      return;
    }
    rotateArmed = false;
    els['share-rotate'].textContent = 'Make a new link';
    try {
      const code = await store().cloud.rotateShareCode(store().board.board_id);
      showShareCode(code);
    } catch (err) {
      showError(els['admin-error'], err.message);
    }
  }

  // ---------------------------------------------------------------------------
  // Reports on the community board
  // ---------------------------------------------------------------------------

  function openReport(row) {
    reportWishId = row.id;
    els['report-preview'].textContent = row.first_name + ' wishes for: ' + row.wish;
    els['report-reason'].value = '';
    showError(els['report-error'], '');
    ctx.openDialog(els['report-dialog']);
  }

  async function onReport(event) {
    event.preventDefault();
    const reason = els['report-reason'].value.trim();
    if (reason.length > 200) {
      showError(els['report-error'], 'Please shorten that a little.');
      return;
    }
    try {
      const message = await store().cloud.reportWish(reportWishId, reason);
      ctx.closeDialog(els['report-dialog']);
      await showCommunity();
      showError(els['community-error'], '');
      els['community-count'].textContent = message;
    } catch (err) {
      showError(els['report-error'], err.message);
    }
  }

  // ---------------------------------------------------------------------------
  // Setup
  // ---------------------------------------------------------------------------

  function bindEvents() {
    els['signin-form'].addEventListener('submit', onSignIn);
    els['code-form'].addEventListener('submit', onCode);
    els['code-back'].addEventListener('click', () => {
      els['code-form'].hidden = true;
      els['signin-form'].hidden = false;
    });
    els['create-form'].addEventListener('submit', onCreate);
    els['join-form'].addEventListener('submit', onJoin);
    els['btn-open-claim'].addEventListener('click', openClaim);
    els['claim-form'].addEventListener('submit', onClaim);
    els['claim-cancel'].addEventListener('click', () => ctx.closeDialog(els['claim-dialog']));
    els['btn-use-local'].addEventListener('click', useLocal);
    els['btn-sign-out'].addEventListener('click', signOut);
    els['admin-sign-out'].addEventListener('click', signOut);
    els['btn-family-settings'].addEventListener('click', openAdmin);
    els['btn-switch-board'].addEventListener('click', () => showGate());
    els['admin-close'].addEventListener('click', () => ctx.closeDialog(els['admin-dialog']));
    els['share-copy'].addEventListener('click', copyShareLink);
    els['share-rotate'].addEventListener('click', rotateShareCode);
    els['report-form'].addEventListener('submit', onReport);
    els['report-cancel'].addEventListener('click', () => ctx.closeDialog(els['report-dialog']));
    window.addEventListener('hashchange', () => {
      const route = Links.parseRoute(location);
      if (route.authTokens) return;
      applyRoute(route);
    });
  }

  async function init(context, route) {
    ctx = context;
    cacheEls();
    bindEvents();
    if (route.authTokens || route.authCode || route.tokenHash || route.authError) {
      const keep = route.view === 'board' ? '' : location.hash;
      history.replaceState(null, '', location.pathname + (keep && !route.authTokens ? keep : ''));
    }
    await applyRoute(route);
  }

  global.WishboardFamily = {
    init,
    applyRoute,
    showGate,
    showCommunity,
    openAdmin,
    renderBoardBar: () => renderBoardBar(document.body.dataset.view || 'board'),
  };
})(window);
