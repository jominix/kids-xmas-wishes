'use strict';

(function (global) {
  const COOLDOWN = { wish: 15000, grant: 8000 };
  const COOLDOWN_KEY = 'xmas-wishboard-cooldown-v1';
  const MY_GRANTS_KEY = 'xmas-wishboard-my-grants-v1';
  const LOCAL_WISHES = 'xmas-wishboard-wishes-v1';
  const LOCAL_PIN = 'xmas-wishboard-pin-v1';
  const PARENT_TOKEN_KEY = 'xmas-wishboard-parent-token-v1';

  let skipCooldown = false;
  let client = null;
  let mode = 'local';
  let channel = null;
  let changeTimer = null;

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

  function getSharedConfig() {
    const c = global.WISHBOARD_CONFIG || {};
    const url = String(c.supabaseUrl || '').trim();
    const key = String(c.supabaseAnonKey || '').trim();
    if (!url || !key) return null;
    if (!/^https:\/\//i.test(url) || key.length < 20) return null;
    return { url, key };
  }

  function rpcMessage(error) {
    if (isSchemaMissing(error)) {
      return 'The shared board database is not set up yet, so this browser is using device-only storage.';
    }
    const raw = (error && (error.message || error.error_description || error.details)) || 'Something went wrong.';
    return String(raw)
      .replace(/^.*rpc/i, '')
      .replace(/^[A-Z]{1,5}\d+:\s*/, '')
      .replace(/^Error:\s*/i, '')
      .trim() || 'Something went wrong.';
  }

  function isSchemaMissing(error) {
    if (!error) return false;
    const code = String(error.code || '');
    const msg = String(error.message || error.details || error.hint || '');
    return code === 'PGRST202' || code === 'PGRST205' || /Could not find the (table|function) /i.test(msg);
  }

  function isMissingFunction(error, name) {
    if (!error) return false;
    const code = String(error.code || '');
    const msg = String(error.message || error.details || error.hint || '');
    const missing = code === 'PGRST202' || /Could not find the function /i.test(msg);
    if (!missing) return false;
    if (!name) return true;
    return msg.toLowerCase().indexOf(String(name).toLowerCase()) !== -1;
  }

  function needsMigration(error) {
    return isMissingFunction(error, 'parent_update_wish')
      || isMissingFunction(error, 'parent_clear_wishes');
  }

  function throwRpc(error) {
    const message = needsMigration(error)
      ? 'Ask the grown-up to run the update in Supabase'
      : rpcMessage(error);
    const err = new Error(message);
    err.cause = error;
    throw err;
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

  const sharedApi = {
    async rpc(name, args) {
      const { data, error } = await client.rpc(name, args);
      if (error) throwRpc(error);
      return data;
    },
    async loadWishes(parentToken) {
      if (parentToken) {
        try {
          const rows = await this.rpc('parent_board', { p_token: parentToken });
          return (rows || []).map(normalizeWish);
        } catch (err) {
          if (/locked|PIN|session/i.test(err.message)) {
            sessionStorage.removeItem(PARENT_TOKEN_KEY);
            const rows = await this.rpc('list_wishes', {});
            return (rows || []).map(normalizeWish);
          }
          throw err;
        }
      }
      const rows = await this.rpc('list_wishes', {});
      return (rows || []).map(normalizeWish);
    },
    async addWish(data) {
      const row = await this.rpc('add_wish', {
        p_name: data.name.trim(),
        p_age: data.age === '' || data.age == null ? null : Number(data.age),
        p_wish: data.wish.trim(),
        p_why: (data.why || '').trim() || '',
        p_avatar: data.avatar,
      });
      return normalizeWish(row);
    },
    async grantWish(wishId, grantedBy, note) {
      const token = await this.rpc('grant_wish', {
        p_wish_id: wishId,
        p_granted_by: grantedBy,
        p_note: note,
      });
      return token;
    },
    async undoGrant(wishId, token, parentToken) {
      if (parentToken) {
        await this.rpc('parent_undo_grant', { p_token: parentToken, p_wish_id: wishId });
        return;
      }
      await this.rpc('undo_grant', { p_wish_id: wishId, p_undo_token: token });
    },
    async deleteWish(wishId, parentToken) {
      await this.rpc('parent_delete_wish', { p_token: parentToken, p_wish_id: wishId });
    },
    async hideWish(wishId, hidden, parentToken) {
      await this.rpc('parent_hide_wish', { p_token: parentToken, p_wish_id: wishId, p_hidden: hidden });
    },
    async markReceived(wishId, received, parentToken) {
      await this.rpc('parent_mark_received', { p_token: parentToken, p_wish_id: wishId, p_received: received });
    },
    async updateWish(wishId, data, parentToken) {
      const row = await this.rpc('parent_update_wish', {
        p_token: parentToken,
        p_wish_id: wishId,
        p_name: data.name.trim(),
        p_age: data.age === '' || data.age == null ? null : Number(data.age),
        p_wish: data.wish.trim(),
        p_why: (data.why || '').trim() || '',
        p_avatar: data.avatar,
      });
      return normalizeWish(row);
    },
    async clearWishes(parentToken) {
      await this.rpc('parent_clear_wishes', { p_token: parentToken });
    },
    async hasPin() {
      return Boolean(await this.rpc('has_parent_pin', {}));
    },
    async setPin(pin) {
      return this.rpc('set_parent_pin', { p_pin: pin });
    },
    async unlock(pin) {
      return this.rpc('unlock_parent', { p_pin: pin });
    },
    async changePin(pin, parentToken) {
      await this.rpc('change_parent_pin', { p_token: parentToken, p_new_pin: pin });
    },
    subscribe(onChange) {
      if (!client || channel) return;
      channel = client
        .channel('wishboard-wishes')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'wishes' }, () => {
          clearTimeout(changeTimer);
          changeTimer = setTimeout(onChange, 150);
        })
        .subscribe();
    },
    unsubscribe() {
      if (channel && client) {
        client.removeChannel(channel);
        channel = null;
      }
    },
  };

  const Store = {
    get mode() {
      return mode;
    },
    isShared() {
      return mode === 'shared';
    },
    disableCooldowns() {
      skipCooldown = true;
    },
    canUndo(wishId) {
      return canUndoLocally(wishId);
    },
    async init() {
      const config = getSharedConfig();
      const lib = global.supabase && global.supabase.createClient;
      if (config && lib) {
        try {
          client = global.supabase.createClient(config.url, config.key, {
            auth: { persistSession: false, autoRefreshToken: false },
          });
          await sharedApi.rpc('has_parent_pin', {});
          mode = 'shared';
          return { mode, ready: true };
        } catch (err) {
          console.warn('Shared board is not ready, using this device only.', err);
          mode = 'local';
          client = null;
          return { mode, ready: false, error: rpcMessage(err) };
        }
      }
      mode = 'local';
      if (config && !lib) {
        return { mode, ready: false, error: 'The shared board library did not load.' };
      }
      return { mode, ready: true };
    },
    getParentToken() {
      if (mode !== 'shared') return sessionStorage.getItem(PARENT_TOKEN_KEY) === 'local' ? 'local' : sessionStorage.getItem(PARENT_TOKEN_KEY);
      return sessionStorage.getItem(PARENT_TOKEN_KEY);
    },
    setParentToken(token) {
      if (token) sessionStorage.setItem(PARENT_TOKEN_KEY, token);
      else sessionStorage.removeItem(PARENT_TOKEN_KEY);
    },
    async loadWishes(parentToken) {
      if (mode === 'shared') return sharedApi.loadWishes(parentToken);
      return localApi.loadWishes();
    },
    async addWish(data, existing, options) {
      const bypass = options && options.bypassCooldown;
      const blocked = bypass ? null : cooldownError('wish');
      if (blocked) throw new Error(blocked);
      const wish = mode === 'shared'
        ? await sharedApi.addWish(data)
        : await localApi.addWish(data, existing);
      if (!bypass) stampCooldown('wish');
      return wish;
    },
    async grantWish(wishId, grantedBy, note) {
      const blocked = cooldownError('grant');
      if (blocked) throw new Error(blocked);
      let token = uid();
      if (mode === 'shared') {
        token = await sharedApi.grantWish(wishId, grantedBy, note);
      }
      rememberMyGrant(wishId, token);
      stampCooldown('grant');
      return token;
    },
    async undoGrant(wishId, parentToken) {
      const token = tokenForWish(wishId);
      if (mode === 'shared') {
        await sharedApi.undoGrant(wishId, token, parentToken || null);
      }
      forgetMyGrant(wishId, token);
    },
    async deleteWish(wishId, parentToken, existing) {
      if (mode === 'shared') {
        await sharedApi.deleteWish(wishId, parentToken);
        return existing.filter((w) => w.id !== wishId);
      }
      const next = global.WishboardOps.deleteWishFromList(existing, wishId);
      await localApi.saveWishes(next);
      return next;
    },
    async hideWish(wishId, hidden, parentToken, existing) {
      if (mode === 'shared') {
        await sharedApi.hideWish(wishId, hidden, parentToken);
        return existing.map((w) => (w.id === wishId ? Object.assign({}, w, { hidden }) : w));
      }
      const next = existing.map((w) => (w.id === wishId ? Object.assign({}, w, { hidden }) : w));
      await localApi.saveWishes(next);
      return next;
    },
    async updateWish(wishId, data, parentToken, existing) {
      const ops = global.WishboardOps;
      if (mode === 'shared') {
        const updated = await sharedApi.updateWish(wishId, data, parentToken);
        return existing.map((w) => (w.id === wishId ? Object.assign({}, w, updated) : w));
      }
      const next = ops.updateWishInList(existing, wishId, data);
      await localApi.saveWishes(next);
      return next;
    },
    async clearWishes(parentToken) {
      if (mode === 'shared') {
        await sharedApi.clearWishes(parentToken);
        return [];
      }
      const next = global.WishboardOps.clearWishList();
      await localApi.saveWishes(next);
      return next;
    },
    async markReceived(wishId, received, parentToken, existing) {
      const receivedAt = received ? new Date().toISOString() : null;
      if (mode === 'shared') {
        await sharedApi.markReceived(wishId, received, parentToken);
        return existing.map((w) => (w.id === wishId ? Object.assign({}, w, { received, receivedAt }) : w));
      }
      const next = existing.map((w) => (w.id === wishId ? Object.assign({}, w, { received, receivedAt }) : w));
      await localApi.saveWishes(next);
      return next;
    },
    async saveLocal(list) {
      if (mode === 'local') await localApi.saveWishes(list);
    },
    async hasPin() {
      if (mode === 'shared') return sharedApi.hasPin();
      return localApi.hasPin();
    },
    async setPin(pin) {
      const token = mode === 'shared' ? await sharedApi.setPin(pin) : await localApi.setPin(pin);
      this.setParentToken(token);
      return token;
    },
    async unlock(pin) {
      const token = mode === 'shared' ? await sharedApi.unlock(pin) : await localApi.unlock(pin);
      this.setParentToken(token);
      return token;
    },
    async changePin(pin, parentToken) {
      if (mode === 'shared') await sharedApi.changePin(pin, parentToken);
      else await localApi.changePin(pin);
    },
    subscribe(onChange) {
      if (mode === 'shared') sharedApi.subscribe(onChange);
    },
    unsubscribe() {
      sharedApi.unsubscribe();
    },
  };

  global.WishboardStore = Store;
})(window);
