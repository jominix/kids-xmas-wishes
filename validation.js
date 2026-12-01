'use strict';

(function (root) {
  const LIMITS = {
    nameMax: 20,
    wishMax: 140,
    whyMax: 220,
    ageMin: 1,
    ageMax: 17,
    noteMax: 160,
    granterMax: 30,
    pinMin: 4,
    pinMax: 8,
  };

  const AVATARS = ['🎄', '🎁', '⭐', '❄️', '🎅', '🦌', '⛄', '🔔', '🍪', '🧸', '🦄', '🦊', '🐧', '🐻', '🎀', '🌟', '🍭', '🕊️'];

  const NAME_BLOCKS = [
    'street', 'st.', 'road', 'rd.', 'avenue', 'ave.', 'ave ', 'school', 'college',
    'address', 'suburb', 'postcode', 'zip', 'phone', 'email', 'http', 'www', '@',
  ];

  const PROFANITY = (typeof atob === 'function'
    ? atob('YXJzZSxhc3Nob2xlLGJhc3RhcmQsYml0Y2gsYm9sbG9ja3MsYnVsbHNoaXQsY3JhcCxjdW50LGRhbW4sZGljayxkaWNraGVhZCxmYWcsZmFnZ290LGZ1Y2ssZnVja2VyLGZ1Y2tpbmcsZ29kZGFtbixtb3RoZXJmdWNrZXIsbmlnZ2VyLG5pZ2dhLHBpc3MscHVzc3ksc2hpdCxzaGl0dHksc2x1dCx0d2F0LHdhbmssd2Fua2VyLHdob3Jl')
    : Buffer.from('YXJzZSxhc3Nob2xlLGJhc3RhcmQsYml0Y2gsYm9sbG9ja3MsYnVsbHNoaXQsY3JhcCxjdW50LGRhbW4sZGljayxkaWNraGVhZCxmYWcsZmFnZ290LGZ1Y2ssZnVja2VyLGZ1Y2tpbmcsZ29kZGFtbixtb3RoZXJmdWNrZXIsbmlnZ2VyLG5pZ2dhLHBpc3MscHVzc3ksc2hpdCxzaGl0dHksc2x1dCx0d2F0LHdhbmssd2Fua2VyLHdob3Jl', 'base64').toString('utf8')
  ).split(',');

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normalizeForFilter(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[@0]/g, 'o')
      .replace(/[1!]/g, 'i')
      .replace(/[$5]/g, 's')
      .replace(/3/g, 'e')
      .replace(/7/g, 't')
      .replace(/[^a-z0-9\s']/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function findProfanity(text) {
    const norm = normalizeForFilter(text);
    if (!norm) return null;
    for (const word of PROFANITY) {
      const re = new RegExp('(?:^|\\s)' + escapeRegExp(word) + '(?:s|es|ed|ing)?(?:$|\\s)', 'i');
      if (re.test(norm)) return word;
    }
    return null;
  }

  function hasBlockedNameContent(name) {
    const lower = name.toLowerCase();
    return NAME_BLOCKS.some((bit) => lower.includes(bit));
  }

  function validateName(name) {
    const trimmed = String(name || '').trim();
    if (!trimmed) return 'Please add a first name or nickname.';
    if (trimmed.length > LIMITS.nameMax) return 'Please keep the name to ' + LIMITS.nameMax + ' characters.';
    if (!/^[A-Za-z][A-Za-z\s'\-]*$/.test(trimmed)) {
      return 'Please use letters only in the name, with an optional hyphen or apostrophe.';
    }
    const words = trimmed.split(/\s+/);
    if (words.length > 2) {
      return 'Please use a first name or nickname only, not a full name.';
    }
    if (hasBlockedNameContent(trimmed)) {
      return 'Please do not enter a surname, address, school, or contact details.';
    }
    return null;
  }

  function validateWishFields({ name, age, wish, why }) {
    const nameErr = validateName(name);
    if (nameErr) return nameErr;
    if (age !== '' && age != null) {
      const n = Number(age);
      if (!Number.isInteger(n) || n < LIMITS.ageMin || n > LIMITS.ageMax) {
        return 'Age, if you add one, should be a number from ' + LIMITS.ageMin + ' to ' + LIMITS.ageMax + '.';
      }
    }
    const wishText = String(wish || '').trim();
    if (!wishText) return 'Please write the gift you wish for.';
    if (wishText.length > LIMITS.wishMax) return 'Please shorten the wish a little.';
    const whyText = String(why || '').trim();
    if (whyText.length > LIMITS.whyMax) return 'Please shorten the reason a little.';
    const bad = findProfanity([name, wishText, whyText].join(' '));
    if (bad) return 'Let us keep this wish list kind and festive. Please try different words.';
    return null;
  }

  function normalizeWishInput(data) {
    const err = validateWishFields(data);
    if (err) throw new Error(err);
    const avatar = AVATARS.includes(data.avatar) ? data.avatar : '🎄';
    return {
      name: String(data.name || '').trim(),
      age: data.age === '' || data.age == null ? null : Number(data.age),
      wish: String(data.wish || '').trim(),
      why: String(data.why || '').trim() || '',
      avatar,
    };
  }

  const api = {
    LIMITS,
    AVATARS,
    validateName,
    validateWishFields,
    findProfanity,
    normalizeForFilter,
    normalizeWishInput,
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.WishboardValidation = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
