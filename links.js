'use strict';

// Pure helpers for share links, hash routes and auth redirects. No DOM access,
// so they run in Node unit tests too.
(function (root) {
  const SHARE_CODE_RE = /^[A-Za-z0-9_-]{16,64}$/;

  function parseParams(text) {
    const out = {};
    String(text || '')
      .replace(/^[#?]/, '')
      .split('&')
      .filter(Boolean)
      .forEach((pair) => {
        const i = pair.indexOf('=');
        const key = decodeURIComponent((i < 0 ? pair : pair.slice(0, i)).replace(/\+/g, ' '));
        const value = i < 0 ? '' : decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '));
        if (key) out[key] = value;
      });
    return out;
  }

  // Reads a location-like { hash, search } into one route object.
  function parseRoute(loc) {
    const hash = parseParams(loc && loc.hash);
    const query = parseParams(loc && loc.search);
    const route = { view: 'board' };

    if (hash.error || hash.error_code || query.error || query.error_code) {
      const src = hash.error || hash.error_code ? hash : query;
      route.authError = friendlyAuthError(src.error_code || src.error, src.error_description);
    }
    if (hash.access_token) route.authTokens = true;
    if (query.code) route.authCode = query.code;
    if (query.token_hash) {
      route.tokenHash = query.token_hash;
      route.tokenType = query.type || 'email';
    }

    if ('join' in hash) {
      route.view = 'join';
      route.joinCode = normalizeShareCode(hash.join);
    } else if ('community' in hash) {
      route.view = 'community';
    } else if ('admin' in hash) {
      route.view = 'admin';
    } else if ('claim' in hash) {
      route.view = 'claim';
    } else if ('family' in hash) {
      route.view = 'gate';
    }
    return route;
  }

  function friendlyAuthError(code, description) {
    const c = String(code || '').toLowerCase();
    if (c.includes('otp_expired') || c.includes('expired')) {
      return 'That sign-in link has expired or was already used. Please ask for a new one.';
    }
    if (c.includes('access_denied')) {
      return 'That sign-in link did not work. Please ask for a new one.';
    }
    const text = String(description || '').trim();
    return text ? 'Sign-in did not work: ' + text : 'Sign-in did not work. Please try again.';
  }

  // Accepts a bare code or a full share link and returns just the code, or ''.
  function normalizeShareCode(input) {
    let text = String(input || '').trim();
    if (!text) return '';
    const at = text.indexOf('#');
    if (at >= 0) {
      const params = parseParams(text.slice(at));
      if (params.join) text = params.join;
    }
    text = text.replace(/\s+/g, '');
    return SHARE_CODE_RE.test(text) ? text : '';
  }

  // Claim codes are 32 hex characters, often typed with dashes or spaces.
  function normalizeClaimCode(input) {
    const hex = String(input || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    return hex.length === 32 ? hex : '';
  }

  function siteBase(loc) {
    const origin = (loc && loc.origin) || '';
    const path = ((loc && loc.pathname) || '/').replace(/index\.html$/, '');
    return origin + path;
  }

  function buildShareLink(loc, code) {
    return siteBase(loc) + '#join=' + encodeURIComponent(code);
  }

  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
  }

  const api = {
    parseParams,
    parseRoute,
    friendlyAuthError,
    normalizeShareCode,
    normalizeClaimCode,
    siteBase,
    buildShareLink,
    isValidEmail,
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  root.WishboardLinks = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
