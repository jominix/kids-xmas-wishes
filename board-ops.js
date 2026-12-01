'use strict';

(function (root) {
  function validation() {
    const api = root.WishboardValidation;
    if (!api) throw new Error('Wish validation is not loaded.');
    return api;
  }

  function updateWishInList(list, wishId, data) {
    const current = (list || []).find((w) => w.id === wishId);
    if (!current) throw new Error('That wish could not be found.');
    const fields = validation().normalizeWishInput(data);
    return list.map((w) => (w.id === wishId ? Object.assign({}, w, fields) : w));
  }

  function deleteWishFromList(list, wishId) {
    const next = (list || []).filter((w) => w.id !== wishId);
    if (next.length === (list || []).length) throw new Error('That wish could not be found.');
    return next;
  }

  function clearWishList() {
    return [];
  }

  const api = {
    updateWishInList,
    deleteWishFromList,
    clearWishList,
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.WishboardOps = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
