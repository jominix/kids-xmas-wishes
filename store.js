'use strict';

// Store facade. Three modes:
//   local:  wishes in this browser, gentle PIN lock (no account needed)
//   cloud:  private family boards on Supabase (004_multi_family.sql)
//   legacy: Supabase still on the old single board; read-only until the
//           grown-up runs 004 in the SQL Editor
(function (global) {
  const COOLDOWN = { wish: 15000, grant: 8000 };
  const COOLDOWN_KEY = 'xmas-wishboard-cooldown-v1';
  const MY_GRANTS_KEY = 'xmas-wishboard-my-grants-v1';
  const LOCAL_WISHES = 'xmas-wishboard-wishes-v1';
  const LOCAL_PIN = 'xmas-wishboard-pin-v1';
  const PARENT_TOKEN_KEY = 'xmas-wishboard-parent-token-v1';
  const MODE_KEY = 'xmas-wishboard-mode-v2';
  const BOARD_KEY = 'xmas-wishboard-board-v2';

  let skipCooldown = false;
  let mode = 'local';
  let cloud = null;
  let user = null;
  let boards = [];
  let board = null;
  let unsubscribeFn = null;
  let cloudAvailable = false;
  let isAdmin = false;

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

  function cooldownError(kind) {
    if (skipCooldown) return null;
    const data = loadJson(COOLDOWN_KEY, {});
    const last = Number(data[kind] || 0);
    const wait = (COOLDOWN[kind] || 0) - (Date.now() - last);
    if (wait > 0) {
      const secs = Math.max(1, Math.ceil(wait / 1000));
      return 'Please wait ' + secs + (secs === 1 ? ' second' : ' seconds') + ' before trying again.';
    }
    return null;
  }

  function stampCooldown(kind) {
    const data = loadJson(COOLDOWN_KEY, {});
    data[kind] = Date.now();
    saveJson(COOLDOWN_KEY, data);
  }

  function myGrants() {
    const raw = loadJson(MY_GRANTS_KEY, []);
    return raw.map((item) => {
      if (item && typeof item === 'object') return item;
      return { token: item, wishId: null };
    });
  }

  function rememberMyGrant(wishId, token) {
    const list = myGrants().filter((g) => g.wishId !== wishId && g.token !== token);
    list.push({ wishId, token });
    saveJson(MY_GRANTS_KEY, list);
  }

  function forgetMyGrant(wishId, token) {
    saveJson(
      MY_GRANTS_KEY,
      myGrants().filter((g) => g.wishId !== wishId && g.token !== token),
    );
  }

  function tokenForWish(wishId) {
    const found = myGrants().find((g) => g.wishId === wishId);
    return found ? found.token : null;
  }

  function canUndoLocally(wishId) {
    return myGrants().some((g) => g.wishId === wishId);
  }

  function normalizeWish(row) {
    if (!row) return null;
    const granted = Boolean(row.is_granted || row.isGranted || row.grant);
    const grantedBy = row.granted_by || row.grantedBy || (row.grant && row.grant.grantedBy) || '';
    const note = row.grant_note || row.grantNote || (row.grant && row.grant.note) || '';
    const grantId = (row.grant && (row.grant.grantId || row.grant.id)) || (granted ? 'granted' : null);
    return {
      id: row.id,
      name: row.name,
      age: row.age == null || row.age === '' ? null : Number(row.age),
      wish: row.wish,
      why: row.why || '',
      avatar: row.avatar || '🎄',
      createdAt: row.created_at || row.createdAt,
      received: Boolean(row.received),
      receivedAt: row.received_at || row.receivedAt || null,
      hidden: Boolean(row.hidden),
      grant: granted
        ? { grantId, grantedBy, note, undoToken: (row.grant && row.grant.undoToken) || null }
        : null,
    };
  }

  const localApi = {
    async loadWishes() {
      const list = loadJson(LOCAL_WISHES, []);
      return (Array.isArray(list) ? list : []).map(normalizeWish);
    },
    async saveWishes(list) {
      saveJson(LOCAL_WISHES, list);
    },
    async addWish(data, existing) {
      const wish = {
        id: uid(),
        name: data.name.trim(),
        age: data.age === '' || data.age == null ? null : Number(data.age),
        wish: data.wish.trim(),
        why: (data.why || '').trim() || '',
        avatar: data.avatar,
        createdAt: new Date().toISOString(),
        received: false,
        receivedAt: null,
        hidden: false,
        grant: null,
      };
      const next = existing.concat([wish]);
      await this.saveWishes(next);
      return wish;
    },
    async hasPin() {
      return Boolean(loadJson(LOCAL_PIN, null));
    },
    async setPin(pin) {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const hash = await hashPin(pin, salt);
      saveJson(LOCAL_PIN, { salt: bufToHex(salt), hash, iter: 120000 });
      return 'local';
    },
    async unlock(pin) {
      const stored = loadJson(LOCAL_PIN, null);
      if (!stored) throw new Error('No PIN is set yet.');
      const hash = await hashPin(pin, hexToBuf(stored.salt));
      if (hash !== stored.hash) throw new Error('That PIN is not correct.');
      return 'local';
    },
    async changePin(pin) {
      return this.setPin(pin);
    },
  };


  function getSharedConfig() {
    const c = global.WISHBOARD_CONFIG || {};
    const url = String(c.supabaseUrl || '').trim();
    const key = String(c.supabaseAnonKey || '').trim();
    if (!url || !key) return null;
    if (!/^https:\/\//i.test(url) || key.length < 20) return null;
    return { url, key };
  }

  function requireCloud() {
    if (mode === 'legacy') throw new Error(global.WishboardCloud.UPDATE_NEEDED);
    if (mode !== 'cloud' || !board) throw new Error('Please open a family board first.');
    return cloud;
  }

  function pickBoard(list, preferredId) {
    const wanted = preferredId || localStorage.getItem(BOARD_KEY);
    return list.find((b) => b.board_id === wanted) || list[0] || null;
  }

  function wantsCloud(route) {
    if (!route) return false;
    return route.view !== 'board' || route.authTokens || route.authCode || route.tokenHash || route.authError;
  }

  const Store = {
    get mode() {
      return mode;
    },
    get cloud() {
      return cloud;
    },
    get user() {
      return user;
    },
    get boards() {
      return boards;
    },
    get board() {
      return board;
    },
    get cloudAvailable() {
      return cloudAvailable;
    },
    get isAdmin() {
      return isAdmin;
    },
    isShared() {
      return mode === 'cloud' || mode === 'legacy';
    },
    isReadOnly() {
      return mode === 'legacy';
    },
    role() {
      return mode === 'cloud' && board ? board.role : null;
    },
    isSignedInWithEmail() {
      return Boolean(user && cloud && !cloud.isAnonymous(user));
    },
    disableCooldowns() {
      skipCooldown = true;
    },
    canUndo(wishId) {
      return canUndoLocally(wishId);
    },
    setPreferLocal(on) {
      if (on) localStorage.setItem(MODE_KEY, 'local');
      else localStorage.removeItem(MODE_KEY);
    },

    async init(route) {
      const config = getSharedConfig();
      const lib = global.supabase && global.supabase.createClient;
      mode = 'local';
      if (!config) return { mode, ready: true };
      if (!lib || !global.WishboardCloud) {
        return { mode, ready: false, error: 'The shared board library did not load, so this browser is using device-only storage.' };
      }
      cloudAvailable = true;
      const preferLocal = localStorage.getItem(MODE_KEY) === 'local' && !wantsCloud(route);
      if (preferLocal) return { mode, ready: true, preferLocal: true };

      const client = global.supabase.createClient(config.url, config.key, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' },
      });
      cloud = global.WishboardCloud.createCloud(client);
      let authError = route && route.authError ? route.authError : null;
      try {
        await cloud.handleRedirect(route || {});
      } catch (err) {
        authError = err.message;
      }
      try {
        await cloud.version();
      } catch (err) {
        if (err.updateNeeded && await cloud.legacyAvailable()) {
          mode = 'legacy';
          return { mode, ready: true, error: global.WishboardCloud.UPDATE_NEEDED };
        }
        console.warn('Shared board is not ready, using this device only.', err);
        cloud = null;
        cloudAvailable = false;
        return { mode: 'local', ready: false, error: err.message };
      }
      mode = 'cloud';
      await this.refreshSession();
      return { mode, ready: true, authError };
    },

    async refreshSession(preferredBoardId) {
      if (!cloud) return;
      user = await cloud.getUser();
      boards = user ? await cloud.myBoards() : [];
      isAdmin = false;
      if (user && !cloud.isAnonymous(user)) {
        // Only used to show a link. The server checks again on every call.
        try {
          isAdmin = await cloud.isAdmin();
        } catch (err) {
          isAdmin = false;
        }
      }
      this.selectBoard(pickBoard(boards, preferredBoardId));
    },

    selectBoard(next) {
      if (unsubscribeFn) {
        unsubscribeFn();
        unsubscribeFn = null;
      }
      board = next || null;
      if (board) localStorage.setItem(BOARD_KEY, board.board_id);
    },

    async signOut() {
      this.selectBoard(null);
      if (cloud) await cloud.signOut();
      user = null;
      boards = [];
      isAdmin = false;
      localStorage.removeItem(BOARD_KEY);
    },

    async createBoard(name, parentName) {
      const res = await cloud.createBoard(name, parentName);
      await this.refreshSession(res.board_id);
      return res;
    },
    async joinBoard(code, role, firstName) {
      await cloud.ensureSession();
      const res = await cloud.joinBoard(code, role, firstName);
      await this.refreshSession(res.board_id);
      return res;
    },
    async claimBoard(code, displayName) {
      const res = await cloud.claimBoard(code, displayName);
      await this.refreshSession(res.board_id);
      return res;
    },

    getParentToken() {
      if (mode !== 'local') return null;
      return sessionStorage.getItem(PARENT_TOKEN_KEY);
    },
    setParentToken(token) {
      if (token) sessionStorage.setItem(PARENT_TOKEN_KEY, token);
      else sessionStorage.removeItem(PARENT_TOKEN_KEY);
    },

    async loadWishes() {
      if (mode === 'legacy') return cloud.legacyWishes();
      if (mode === 'cloud') return board ? cloud.wishes(board.board_id) : [];
      return localApi.loadWishes();
    },
    async addWish(data, existing, options) {
      const bypass = options && options.bypassCooldown;
      const blocked = bypass ? null : cooldownError('wish');
      if (blocked) throw new Error(blocked);
      let wish;
      if (mode === 'local') {
        wish = await localApi.addWish(data, existing);
      } else {
        const id = await requireCloud().addWish(board.board_id, data);
        wish = Object.assign({ id }, data);
      }
      if (!bypass) stampCooldown('wish');
      return wish;
    },
    async grantWish(wishId, grantedBy, note) {
      const blocked = cooldownError('grant');
      if (blocked) throw new Error(blocked);
      let token = uid();
      if (mode !== 'local') {
        token = await requireCloud().grantWish(wishId, grantedBy, note);
      } else {
        rememberMyGrant(wishId, token);
      }
      stampCooldown('grant');
      return token;
    },
    async undoGrant(wishId) {
      if (mode !== 'local') {
        await requireCloud().undoGrant(wishId);
        return;
      }
      forgetMyGrant(wishId, tokenForWish(wishId));
    },
    async deleteWish(wishId, parentToken, existing) {
      if (mode !== 'local') {
        await requireCloud().deleteWish(wishId);
        return existing.filter((w) => w.id !== wishId);
      }
      const next = global.WishboardOps.deleteWishFromList(existing, wishId);
      await localApi.saveWishes(next);
      return next;
    },
    async hideWish(wishId, hidden, parentToken, existing) {
      if (mode !== 'local') await requireCloud().setHidden(wishId, hidden);
      const next = existing.map((w) => (w.id === wishId ? Object.assign({}, w, { hidden }) : w));
      if (mode === 'local') await localApi.saveWishes(next);
      return next;
    },
    async updateWish(wishId, data, parentToken, existing) {
      if (mode !== 'local') {
        await requireCloud().updateWish(wishId, data);
        return existing;
      }
      const next = global.WishboardOps.updateWishInList(existing, wishId, data);
      await localApi.saveWishes(next);
      return next;
    },
    async clearWishes() {
      if (mode !== 'local') {
        await requireCloud().clearWishes(board.board_id);
        return [];
      }
      const next = global.WishboardOps.clearWishList();
      await localApi.saveWishes(next);
      return next;
    },
    async markReceived(wishId, received, parentToken, existing) {
      const receivedAt = received ? new Date().toISOString() : null;
      if (mode !== 'local') await requireCloud().markReceived(wishId, received);
      const next = existing.map((w) => (w.id === wishId ? Object.assign({}, w, { received, receivedAt }) : w));
      if (mode === 'local') await localApi.saveWishes(next);
      return next;
    },
    async setPublic(wishId, share) {
      await requireCloud().setPublic(wishId, share);
    },
    async reviewPublic(wishId, approve) {
      await requireCloud().reviewPublic(wishId, approve);
    },
    async saveLocal(list) {
      if (mode === 'local') await localApi.saveWishes(list);
    },
    async hasPin() {
      return mode === 'local' ? localApi.hasPin() : false;
    },
    async setPin(pin) {
      const token = await localApi.setPin(pin);
      this.setParentToken(token);
      return token;
    },
    async unlock(pin) {
      const token = await localApi.unlock(pin);
      this.setParentToken(token);
      return token;
    },
    async changePin(pin) {
      await localApi.changePin(pin);
    },
    subscribe(onChange) {
      if (mode !== 'cloud' || !board || unsubscribeFn) return;
      try {
        unsubscribeFn = cloud.subscribe(board.board_id, onChange);
      } catch (err) {
        console.warn('Live updates are off for now.', err);
      }
    },
    unsubscribe() {
      if (unsubscribeFn) {
        unsubscribeFn();
        unsubscribeFn = null;
      }
    },
  };

  global.WishboardStore = Store;
})(window);
