'use strict';

// Owner dashboard UI (#admin). Every number and row comes from admin_* RPCs
// that check the allowlist on the server; this page only draws what it is
// given. Rows are built with textContent, never innerHTML, because wish text
// is typed by kids. Full parent emails are drawn only in the Parents section,
// and only after is_app_admin() returns true.
(function (root) {
  const PAGE = 25;

  // ---- pure helpers (unit-tested in Node) ----

  function pageRange(total, offset, limit) {
    if (!total) return 'Nothing to show';
    const from = offset + 1;
    const to = Math.min(total, offset + limit);
    return from + ' to ' + to + ' of ' + total;
  }

  function statusLabel(status) {
    if (status === 'received') return 'Received';
    if (status === 'granted') return 'Being granted';
    return 'Still open';
  }

  function communityLabel(status, shared) {
    if (!shared && status === 'none') return 'Not shared';
    if (status === 'approved') return 'On the community board';
    if (status === 'flagged') return 'Reported and hidden';
    if (status === 'pending') return 'Waiting for approval';
    return 'Not shared';
  }

  function formatDate(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Australia/Sydney' });
  }

  function formatDateTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('en-AU', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'Australia/Sydney',
    });
  }

  function roleLabel(role) {
    if (role === 'parent') return 'Parent';
    if (role === 'kid') return 'Kid';
    if (role === 'giver') return 'Secret Santa';
    return role || '';
  }

  function roleSummary(boards) {
    const list = Array.isArray(boards) ? boards : [];
    if (!list.length) return 'No board yet';
    return list.map((b) => {
      const role = roleLabel(b.role);
      const name = b.board_name || 'a board';
      return role ? role + ' on ' + name : name;
    }).join('; ');
  }

  // Spreadsheet-safe CSV: quote every field and prefix formula-like values
  // so Excel / Sheets will not treat them as a formula.
  function csvEscape(value) {
    if (value == null) return '""';
    let s = String(value);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function parentsToCsv(rows) {
    const header = ['Email', 'Name', 'First seen', 'Last sign-in', 'Board role'].map(csvEscape).join(',');
    const lines = (rows || []).map((r) => [
      r.email || '',
      r.display_name || '',
      formatDateTime(r.first_seen_at),
      formatDateTime(r.last_sign_in_at),
      roleSummary(r.boards),
    ].map(csvEscape).join(','));
    return header + '\r\n' + lines.join('\r\n') + (lines.length ? '\r\n' : '');
  }

  function csvFileName(now) {
    const d = now || new Date();
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Australia/Sydney',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d);
    const pick = (type) => parts.find((p) => p.type === type).value;
    return 'wishboard-parents-' + pick('year') + '-' + pick('month') + '-' + pick('day') + '.csv';
  }

  function statCards(stats) {
    const n = (key) => Number(stats[key] || 0);
    return [
      { label: 'Total users', value: n('total_users'), note: n('new_users_7d') + ' new in the last 7 days' },
      { label: 'Parents with email', value: n('parents_with_email') },
      { label: 'Kids and Secret Santas', value: n('anonymous_users'), note: 'joined without an email' },
      { label: 'Family boards', value: n('boards'), note: n('members_parent') + ' parents, ' + n('members_kid') + ' kids, ' + n('members_giver') + ' Secret Santas' },
      { label: 'Wishes', value: n('wishes'), note: n('wishes_hidden') + ' hidden' },
      { label: 'Being granted', value: n('wishes_granted') },
      { label: 'Received', value: n('wishes_received') },
      { label: 'Community: waiting', value: n('community_pending') },
      { label: 'Community: live', value: n('community_approved') },
      { label: 'Community: reported', value: n('community_flagged') },
      { label: 'Open reports', value: n('open_reports') },
    ];
  }

  const exported = { PAGE, pageRange, statusLabel, communityLabel, formatDate, formatDateTime, roleLabel, roleSummary, csvEscape, parentsToCsv, csvFileName, statCards };
  if (typeof module === 'object' && module.exports) module.exports = exported;
  root.WishboardAdminLogic = exported;

  if (typeof document === 'undefined') return;

  // ---- browser UI ----

  const els = {};
  const state = {
    boardsOffset: 0,
    wishesOffset: 0,
    parentsOffset: 0,
    board: null,
    searchTimer: null,
    parentSearchTimer: null,
  };
  let cloud = null;

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function cell(text, className) {
    return el('td', className || '', text == null ? '' : String(text));
  }

  function showError(message) {
    els.error.hidden = !message;
    els.error.textContent = message || '';
  }

  function deny(message) {
    els.content.hidden = true;
    els.denied.hidden = false;
    els.denied.textContent = message;
    els.updated.textContent = '';
  }

  function button(label, className, onClick, disabled) {
    const b = el('button', className || 'btn btn-ghost', label);
    b.type = 'button';
    b.disabled = Boolean(disabled);
    b.addEventListener('click', onClick);
    return b;
  }

  function renderPager(node, total, offset, onMove) {
    node.replaceChildren();
    node.appendChild(el('span', 'pager-label', pageRange(total, offset, PAGE)));
    node.appendChild(button('Previous', 'btn btn-ghost', () => onMove(Math.max(0, offset - PAGE)), offset === 0));
    node.appendChild(button('Next', 'btn btn-ghost', () => onMove(offset + PAGE), offset + PAGE >= total));
  }

  function renderStats(stats) {
    els.stats.replaceChildren();
    statCards(stats).forEach((card) => {
      const box = el('div', 'stat-card');
      box.appendChild(el('div', 'stat-value', String(card.value)));
      box.appendChild(el('div', 'stat-label', card.label));
      if (card.note) box.appendChild(el('div', 'stat-note', card.note));
      els.stats.appendChild(box);
    });
    els.updated.textContent = 'Updated ' + new Date(stats.generated_at).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', timeZone: 'Australia/Sydney' }) + ' Sydney time';
  }

  function renderBoards(result) {
    const body = els.boards.querySelector('tbody');
    body.replaceChildren();
    result.rows.forEach((b) => {
      const tr = el('tr');
      const name = cell(b.name, 'strong');
      if (b.is_migrated) name.appendChild(el('span', 'tag', b.claimed ? 'migrated' : 'migrated, unclaimed'));
      tr.appendChild(name);
      tr.appendChild(cell(b.parents));
      tr.appendChild(cell(b.kids));
      tr.appendChild(cell(b.givers));
      tr.appendChild(cell(b.wishes));
      tr.appendChild(cell(b.granted));
      tr.appendChild(cell(b.open_reports, b.open_reports > 0 ? 'warn' : ''));
      tr.appendChild(cell(formatDate(b.created_at)));
      tr.appendChild(cell((b.parents_masked || []).join(', ')));
      const act = el('td');
      act.appendChild(button('View wishes', 'btn btn-ghost', () => {
        state.board = { id: b.board_id, name: b.name };
        state.wishesOffset = 0;
        loadWishes();
        els.wishes.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }));
      tr.appendChild(act);
      body.appendChild(tr);
    });
    if (!result.rows.length) {
      const tr = el('tr');
      const td = cell('No family boards yet.');
      td.colSpan = 10;
      tr.appendChild(td);
      body.appendChild(tr);
    }
    renderPager(els.boardsPager, result.total, state.boardsOffset, (next) => {
      state.boardsOffset = next;
      loadBoards();
    });
  }

  function renderParents(result) {
    const body = els.parents.querySelector('tbody');
    body.replaceChildren();
    result.rows.forEach((p) => {
      const tr = el('tr');
      tr.appendChild(cell(p.email, 'strong'));
      tr.appendChild(cell(p.display_name || ''));
      tr.appendChild(cell(formatDateTime(p.first_seen_at)));
      tr.appendChild(cell(formatDateTime(p.last_sign_in_at)));
      tr.appendChild(cell(roleSummary(p.boards)));
      body.appendChild(tr);
    });
    if (!result.rows.length) {
      const tr = el('tr');
      const td = cell('No parents match this search.');
      td.colSpan = 5;
      tr.appendChild(td);
      body.appendChild(tr);
    }
    renderPager(els.parentsPager, result.total, state.parentsOffset, (next) => {
      state.parentsOffset = next;
      loadParents();
    });
  }

  function filters() {
    return {
      limit: PAGE,
      offset: state.wishesOffset,
      search: els.search.value,
      board: state.board ? state.board.id : null,
      status: els.status.value,
      community: els.community.value,
      hidden: els.hidden.value,
      reportedOnly: els.reported.checked,
      showGivers: els.givers.checked,
    };
  }

  async function moderate(action) {
    showError('');
    try {
      await action();
      await Promise.all([loadWishes(), loadStats()]);
    } catch (err) {
      showError(err.message);
    }
  }

  function renderWishes(result, showGivers) {
    const body = els.wishes.querySelector('tbody');
    body.replaceChildren();
    els.giverHead.hidden = !showGivers;
    result.rows.forEach((w) => {
      const tr = el('tr', w.hidden ? 'is-hidden-row' : '');
      tr.appendChild(cell(w.first_name, 'strong'));
      tr.appendChild(cell(w.wish));
      tr.appendChild(cell(w.board_name));
      tr.appendChild(cell(statusLabel(w.status)));
      tr.appendChild(cell(w.hidden ? 'Hidden' : 'Visible'));
      tr.appendChild(cell(communityLabel(w.public_status, w.share_public)));
      tr.appendChild(cell(w.report_count, w.report_count > 0 ? 'warn' : ''));
      tr.appendChild(cell(formatDate(w.created_at)));
      if (showGivers) tr.appendChild(cell(w.granted_by || ''));
      const act = el('td', 'row-actions');
      act.appendChild(button(w.hidden ? 'Unhide' : 'Hide', 'btn btn-ghost', () => moderate(() => cloud.adminSetHidden(w.wish_id, !w.hidden))));
      if (w.report_count > 0) {
        act.appendChild(button('Clear reports', 'btn btn-ghost', () => moderate(() => cloud.adminClearReports(w.wish_id))));
      }
      tr.appendChild(act);
      body.appendChild(tr);
    });
    if (!result.rows.length) {
      const tr = el('tr');
      const td = cell('No wishes match these filters.');
      td.colSpan = showGivers ? 10 : 9;
      tr.appendChild(td);
      body.appendChild(tr);
    }
    renderPager(els.wishesPager, result.total, state.wishesOffset, (next) => {
      state.wishesOffset = next;
      loadWishes();
    });
    if (state.board) {
      els.boardFilter.hidden = false;
      els.boardFilter.replaceChildren(
        document.createTextNode('Showing wishes from ' + state.board.name + '. '),
        button('Show all families', 'btn btn-ghost', () => {
          state.board = null;
          state.wishesOffset = 0;
          loadWishes();
        }),
      );
    } else {
      els.boardFilter.hidden = true;
    }
  }

  async function loadStats() {
    try {
      renderStats(await cloud.adminStats());
    } catch (err) {
      showError(err.message);
    }
  }

  async function loadBoards() {
    try {
      renderBoards(await cloud.adminBoards(PAGE, state.boardsOffset, ''));
    } catch (err) {
      showError(err.message);
    }
  }

  function showParentsNotice(message) {
    if (!els.parentsNotice) return;
    els.parentsNotice.hidden = !message;
    els.parentsNotice.textContent = message || '';
  }

  let parentTicket = 0;
  async function loadParents() {
    const ticket = parentTicket + 1;
    parentTicket = ticket;
    showParentsNotice('');
    try {
      const result = await cloud.adminParents(PAGE, state.parentsOffset, els.parentSearch ? els.parentSearch.value : '');
      if (ticket !== parentTicket) return;
      renderParents(result);
    } catch (err) {
      if (ticket !== parentTicket) return;
      if (err.updateNeeded) {
        showParentsNotice('The parents list needs the latest database update (006_admin_parents.sql). The rest of this dashboard still works.');
      } else {
        showError(err.message);
      }
    }
  }

  function onParentSearch() {
    state.parentsOffset = 0;
    loadParents();
  }

  async function downloadParentsCsv() {
    showError('');
    try {
      const all = [];
      let offset = 0;
      let total = Infinity;
      const search = els.parentSearch ? els.parentSearch.value : '';
      while (offset < total) {
        const result = await cloud.adminParents(200, offset, search);
        all.push.apply(all, result.rows);
        total = result.total;
        if (!result.rows.length) break;
        offset += result.rows.length;
      }
      const csv = parentsToCsv(all);
      const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = csvFileName();
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      showError(err.message);
    }
  }

  let wishTicket = 0;
  async function loadWishes() {
    const ticket = wishTicket + 1;
    wishTicket = ticket;
    const f = filters();
    try {
      const result = await cloud.adminWishes(f);
      if (ticket !== wishTicket) return;
      renderWishes(result, f.showGivers);
    } catch (err) {
      if (ticket === wishTicket) showError(err.message);
    }
  }

  function onFilterChange() {
    state.wishesOffset = 0;
    loadWishes();
  }

  function cacheEls() {
    els.main = $('owner-main');
    els.denied = $('owner-denied');
    els.content = $('owner-content');
    els.error = $('owner-error');
    els.updated = $('owner-updated');
    els.stats = $('owner-stats');
    els.boards = $('owner-boards');
    els.boardsPager = $('owner-boards-pager');
    els.wishes = $('owner-wishes');
    els.wishesPager = $('owner-wishes-pager');
    els.giverHead = $('owner-giver-head');
    els.boardFilter = $('owner-board-filter');
    els.search = $('owner-search');
    els.status = $('owner-status');
    els.community = $('owner-community');
    els.hidden = $('owner-hidden');
    els.reported = $('owner-reported');
    els.givers = $('owner-givers');
    els.parents = $('owner-parents');
    els.parentsPager = $('owner-parents-pager');
    els.parentSearch = $('owner-parent-search');
    els.parentsNotice = $('owner-parents-notice');
    els.parentsCsv = $('owner-parents-csv');
  }

  let bound = false;
  function bind() {
    if (bound) return;
    bound = true;
    $('owner-filters').addEventListener('submit', (e) => e.preventDefault());
    [els.status, els.community, els.hidden, els.reported, els.givers].forEach((n) => n.addEventListener('change', onFilterChange));
    els.search.addEventListener('input', () => {
      clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(onFilterChange, 300);
    });
    if (els.parentSearch) {
      $('owner-parent-filters').addEventListener('submit', (e) => e.preventDefault());
      els.parentSearch.addEventListener('input', () => {
        clearTimeout(state.parentSearchTimer);
        state.parentSearchTimer = setTimeout(onParentSearch, 300);
      });
    }
    if (els.parentsCsv) els.parentsCsv.addEventListener('click', downloadParentsCsv);
  }

  // Draws the dashboard for the signed-in user, or a polite refusal.
  async function open(theCloud) {
    cloud = theCloud;
    cacheEls();
    bind();
    showError('');
    els.denied.hidden = true;
    els.content.hidden = true;
    state.boardsOffset = 0;
    state.wishesOffset = 0;
    state.parentsOffset = 0;
    state.board = null;
    let allowed = false;
    try {
      allowed = await cloud.isAdmin();
    } catch (err) {
      deny(err.updateNeeded
        ? 'The owner dashboard needs the latest database update (005_owner_dashboard.sql).'
        : err.message);
      return;
    }
    if (!allowed) {
      deny('You are not authorised to view this page.');
      return;
    }
    els.content.hidden = false;
    await Promise.all([loadStats(), loadParents(), loadBoards(), loadWishes()]);
  }

  root.WishboardAdmin = { open };
})(typeof globalThis !== 'undefined' ? globalThis : this);
