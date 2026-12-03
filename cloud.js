'use strict';

// Data layer for family boards on Supabase. Wraps auth and the RPCs from
// supabase/migrations/004_multi_family.sql. No DOM access.
(function (root) {
  const UPDATE_NEEDED = 'Ask the grown-up to run the update in Supabase.';

  function isMissingFunction(error) {
    if (!error) return false;
    const code = String(error.code || '');
    const msg = String(error.message || error.details || error.hint || '');
    return code === 'PGRST202' || code === '42883' || /Could not find the function /i.test(msg);
  }

  function errorMessage(error) {
    if (!error) return 'Something went wrong. Please try again.';
    if (isMissingFunction(error)) return UPDATE_NEEDED;
    const msg = String(error.message || error.error_description || error.msg || '');
    if (/anonymous sign-ins are disabled/i.test(msg)) {
      return 'Joining without an email is not switched on yet. Ask the grown-up to turn on anonymous sign-ins in Supabase.';
    }
    if (/email address not authorized/i.test(msg)) {
      return 'This board can only email its owner right now. Ask the grown-up to set up email sending in Supabase.';
    }
    if (/rate limit|too many requests|security purposes/i.test(msg) || String(error.status) === '429') {
      return 'Too many tries for now. Please wait a minute and try again.';
    }
    if (/token has expired|otp.*(expired|invalid)|invalid.*otp/i.test(msg)) {
      return 'That code did not work or has expired. Please ask for a new one.';
    }
    if (/JWT expired|invalid jwt/i.test(msg)) {
      return 'Your sign-in has expired. Please sign in again.';
    }
    if (/not authorised/i.test(msg)) {
      return 'You are not authorised to view this page.';
    }
    if (/permission denied/i.test(msg)) {
      return 'You do not have access to do that on this board.';
    }
    if (/failed to fetch|network/i.test(msg)) {
      return 'Could not reach the wish board. Check the internet connection and try again.';
    }
    return msg.replace(/^[A-Z]{1,5}\d+:\s*/, '').trim() || 'Something went wrong. Please try again.';
  }

  function toError(error) {
    const err = new Error(errorMessage(error));
    err.cause = error;
    err.updateNeeded = isMissingFunction(error);
    return err;
  }

  function normalizeBoardWish(row) {
    const granted = Boolean(row.is_granted);
    return {
      id: row.id,
      name: row.name,
      age: row.age == null ? null : Number(row.age),
      wish: row.wish,
      why: row.why || '',
      avatar: row.avatar || '🎄',
      createdAt: row.created_at,
      received: Boolean(row.received),
      receivedAt: row.received_at || null,
      hidden: Boolean(row.hidden),
      sharePublic: Boolean(row.share_public),
      publicStatus: row.public_status || 'none',
      reportCount: Number(row.report_count || 0),
      grant: granted
        ? {
          grantId: row.grant_id || 'granted',
          grantedBy: row.granted_by || '',
          note: row.grant_note || '',
          mine: Boolean(row.grant_mine),
        }
        : null,
    };
  }

  function normalizeLegacyWish(row) {
    return normalizeBoardWish(Object.assign({}, row, { hidden: false }));
  }

  function wishArgs(data) {
    return {
      p_name: String(data.name || '').trim(),
      p_age: data.age === '' || data.age == null ? null : Number(data.age),
      p_why: String(data.why || '').trim(),
      p_avatar: data.avatar || '🎄',
    };
  }

  // Maps the dashboard's filter state to admin_wishes arguments.
  function adminWishArgs(f) {
    const filters = f || {};
    const text = String(filters.search || '').trim();
    let hidden = null;
    if (filters.hidden === 'hidden') hidden = true;
    if (filters.hidden === 'visible') hidden = false;
    return {
      p_limit: filters.limit || 50,
      p_offset: filters.offset || 0,
      p_search: text || null,
      p_board: filters.board || null,
      p_status: filters.status || null,
      p_community: filters.community || null,
      p_hidden: hidden,
      p_reported: filters.reportedOnly ? true : null,
      p_show_givers: Boolean(filters.showGivers),
    };
  }

  function createCloud(client) {
    async function rpc(name, args) {
      const { data, error } = await client.rpc(name, args || {});
      if (error) throw toError(error);
      return data;
    }

    async function authCall(promise) {
      const { data, error } = await promise;
      if (error) throw toError(error);
      return data;
    }

    function isAnonymous(user) {
      return Boolean(user && (user.is_anonymous || (user.app_metadata && user.app_metadata.provider === 'anonymous')));
    }

    const api = {
      client,
      isAnonymous,

      // ---------- auth ----------
      async getUser() {
        const { data } = await client.auth.getSession();
        return data && data.session ? data.session.user : null;
      },
      async handleRedirect(route) {
        if (route.tokenHash) {
          await authCall(client.auth.verifyOtp({ token_hash: route.tokenHash, type: route.tokenType || 'email' }));
          return true;
        }
        if (route.authCode) {
          await authCall(client.auth.exchangeCodeForSession(route.authCode));
          return true;
        }
        return false;
      },
      async sendMagicLink(email, redirectTo) {
        await authCall(client.auth.signInWithOtp({
          email: String(email).trim(),
          options: { emailRedirectTo: redirectTo, shouldCreateUser: true },
        }));
      },
      async verifyEmailCode(email, code) {
        await authCall(client.auth.verifyOtp({
          email: String(email).trim(),
          token: String(code).replace(/\s+/g, ''),
          type: 'email',
        }));
      },
      async ensureSession() {
        const user = await api.getUser();
        if (user) return user;
        const data = await authCall(client.auth.signInAnonymously());
        return data.user;
      },
      async signOut() {
        await client.auth.signOut();
      },

      // ---------- setup checks ----------
      async version() {
        return rpc('wishboard_version');
      },
      async legacyAvailable() {
        const { error } = await client.rpc('list_wishes', {});
        return !error;
      },
      async legacyWishes() {
        const rows = await rpc('list_wishes');
        return (rows || []).map(normalizeLegacyWish);
      },

      // ---------- boards ----------
      async myBoards() {
        return (await rpc('my_boards')) || [];
      },
      async createBoard(name, parentName) {
        return rpc('create_board', { p_name: name, p_parent_name: parentName });
      },
      async joinBoard(code, role, firstName) {
        const res = await rpc('join_board', { p_code: code, p_role: role, p_first_name: firstName });
        if (!res || !res.ok) throw new Error((res && res.message) || 'That board code did not work.');
        return res;
      },
      async claimBoard(code, displayName) {
        const res = await rpc('claim_board', { p_code: code, p_display_name: displayName });
        if (!res || !res.ok) throw new Error((res && res.message) || 'That claim code did not work.');
        return res;
      },
      async shareCode(boardId) {
        return rpc('board_get_share_code', { p_board: boardId });
      },
      async rotateShareCode(boardId) {
        return rpc('board_rotate_share_code', { p_board: boardId });
      },
      async members(boardId) {
        return (await rpc('board_members_list', { p_board: boardId })) || [];
      },
      async setMemberRole(boardId, userId, role) {
        await rpc('board_set_member_role', { p_board: boardId, p_user: userId, p_role: role });
      },
      async removeMember(boardId, userId) {
        await rpc('board_remove_member', { p_board: boardId, p_user: userId });
      },
      async reports(boardId) {
        return (await rpc('board_reports', { p_board: boardId })) || [];
      },

      // ---------- wishes ----------
      async wishes(boardId) {
        const rows = await rpc('board_wishes', { p_board: boardId });
        return (rows || []).map(normalizeBoardWish);
      },
      async addWish(boardId, data) {
        return rpc('board_add_wish', Object.assign({ p_board: boardId, p_wish: String(data.wish || '').trim() }, wishArgs(data)));
      },
      async updateWish(wishId, data) {
        await rpc('board_update_wish', Object.assign({ p_wish: wishId, p_wish_text: String(data.wish || '').trim() }, wishArgs(data)));
      },
      async deleteWish(wishId) {
        await rpc('board_delete_wish', { p_wish: wishId });
      },
      async clearWishes(boardId) {
        return rpc('board_clear_wishes', { p_board: boardId });
      },
      async setHidden(wishId, hidden) {
        await rpc('board_set_hidden', { p_wish: wishId, p_hidden: hidden });
      },
      async markReceived(wishId, received) {
        await rpc('board_mark_received', { p_wish: wishId, p_received: received });
      },
      async grantWish(wishId, grantedBy, note) {
        return rpc('board_grant_wish', { p_wish: wishId, p_granted_by: grantedBy, p_note: note });
      },
      async undoGrant(wishId) {
        await rpc('board_undo_grant', { p_wish: wishId });
      },

      // ---------- community ----------
      async setPublic(wishId, share) {
        await rpc('board_set_public', { p_wish: wishId, p_share: share });
      },
      async reviewPublic(wishId, approve) {
        await rpc('board_review_public', { p_wish: wishId, p_approve: approve });
      },
      async publicWishes() {
        return (await rpc('public_wishes')) || [];
      },
      async reportWish(wishId, reason) {
        await api.ensureSession();
        const res = await rpc('report_public_wish', { p_wish: wishId, p_reason: reason || '' });
        return (res && res.message) || 'Thanks for letting us know.';
      },

      // ---------- owner dashboard (005) ----------
      async isAdmin() {
        return Boolean(await rpc('is_app_admin'));
      },
      async adminStats() {
        return rpc('admin_stats');
      },
      async adminBoards(limit, offset, search) {
        const rows = (await rpc('admin_boards', {
          p_limit: limit || 50,
          p_offset: offset || 0,
          p_search: String(search || '').trim() || null,
        })) || [];
        return { rows, total: rows.length ? Number(rows[0].total_count) : 0 };
      },
      async adminWishes(filters) {
        const rows = (await rpc('admin_wishes', adminWishArgs(filters))) || [];
        return { rows, total: rows.length ? Number(rows[0].total_count) : 0 };
      },
      async adminSetHidden(wishId, hidden) {
        await rpc('admin_set_wish_hidden', { p_wish: wishId, p_hidden: hidden });
      },
      async adminClearReports(wishId) {
        await rpc('admin_clear_reports', { p_wish: wishId });
      },
      async adminParents(limit, offset, search) {
        const rows = (await rpc('admin_parents', {
          p_limit: limit || 50,
          p_offset: offset || 0,
          p_search: String(search || '').trim() || null,
        })) || [];
        return { rows, total: rows.length ? Number(rows[0].total_count) : 0 };
      },

      // ---------- realtime ----------
      subscribe(boardId, onChange) {
        let timer = null;
        const channel = client
          .channel('wishboard-' + boardId)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'wishes', filter: 'board_id=eq.' + boardId }, () => {
            clearTimeout(timer);
            timer = setTimeout(onChange, 150);
          })
          .subscribe();
        return () => {
          clearTimeout(timer);
          client.removeChannel(channel);
        };
      },
    };
    return api;
  }

  const exported = {
    UPDATE_NEEDED,
    createCloud,
    errorMessage,
    isMissingFunction,
    normalizeBoardWish,
    adminWishArgs,
  };
  if (typeof module === 'object' && module.exports) module.exports = exported;
  root.WishboardCloud = exported;
})(typeof globalThis !== 'undefined' ? globalThis : this);
