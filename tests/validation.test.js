'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const validation = require('../validation.js');
const ops = require('../board-ops.js');

const { validateWishFields, validateName, normalizeWishInput, AVATARS } = validation;

function wish(overrides) {
  return Object.assign({
    name: 'Alex',
    age: 8,
    wish: 'a paper kite',
    why: 'I like to fly it',
    avatar: '⭐',
  }, overrides);
}

test('accepts a valid wish', () => {
  assert.equal(validateWishFields(wish()), null);
});

test('requires a first name or nickname', () => {
  assert.equal(validateName('   '), 'Please add a first name or nickname.');
});

test('rejects a name longer than 20 characters', () => {
  const err = validateName('A'.repeat(21));
  assert.match(err, /20 characters/);
});

test('rejects digits or symbols in the name', () => {
  assert.match(validateName('Alex2'), /letters only/);
});

test('allows a hyphen or apostrophe in the name', () => {
  assert.equal(validateName("Mary-Jane"), null);
  assert.equal(validateName("O'Connor"), null);
});

test('rejects a full name of more than two words', () => {
  assert.match(validateName('Alex Kim Lee'), /first name or nickname only/);
});

test('rejects address or school words in the name', () => {
  assert.match(validateName('Main Street'), /surname, address, school/);
  assert.match(validateName('Schoolkid'), /surname, address, school/);
});

test('rejects an age outside 1 to 17', () => {
  assert.match(validateWishFields(wish({ age: 0 })), /1 to 17/);
  assert.match(validateWishFields(wish({ age: 18 })), /1 to 17/);
  assert.match(validateWishFields(wish({ age: 7.5 })), /1 to 17/);
});

test('allows a blank age', () => {
  assert.equal(validateWishFields(wish({ age: '' })), null);
  assert.equal(validateWishFields(wish({ age: null })), null);
});

test('requires wish text and enforces length limits', () => {
  assert.equal(validateWishFields(wish({ wish: '   ' })), 'Please write the gift you wish for.');
  assert.match(validateWishFields(wish({ wish: 'x'.repeat(141) })), /shorten the wish/);
  assert.match(validateWishFields(wish({ why: 'y'.repeat(221) })), /shorten the reason/);
});

test('language filter rejects blocked words in the wish or reason', () => {
  const err = validateWishFields(wish({ wish: 'a damn bike' }));
  assert.equal(err, 'Let us keep this wish list kind and festive. Please try different words.');
  assert.equal(validateWishFields(wish({ why: 'because I am pissed off' })), err);
});

test('normalizeWishInput trims fields and falls back to the tree icon', () => {
  const out = normalizeWishInput(wish({ name: '  Sam  ', why: '  fun  ', avatar: 'not-an-icon' }));
  assert.deepEqual(out, {
    name: 'Sam',
    age: 8,
    wish: 'a paper kite',
    why: 'fun',
    avatar: '🎄',
  });
  assert.ok(AVATARS.includes('⭐'));
});

test('updateWishInList edits a wish and keeps other cards', () => {
  const list = [
    { id: 'a', name: 'Alex', age: 8, wish: 'a kite', why: '', avatar: '⭐', hidden: false, grant: { grantedBy: 'Sam' } },
    { id: 'b', name: 'Bea', age: 7, wish: 'paints', why: '', avatar: '🎀', hidden: false, grant: null },
  ];
  const next = ops.updateWishInList(list, 'a', {
    name: 'Alexa',
    age: 9,
    wish: 'a red kite',
    why: 'I lost the last one',
    avatar: '🦌',
  });
  assert.equal(next[0].name, 'Alexa');
  assert.equal(next[0].age, 9);
  assert.equal(next[0].wish, 'a red kite');
  assert.equal(next[0].why, 'I lost the last one');
  assert.equal(next[0].avatar, '🦌');
  assert.equal(next[0].grant.grantedBy, 'Sam');
  assert.equal(next[1].name, 'Bea');
});

test('updateWishInList rejects invalid edits and missing ids', () => {
  const list = [{ id: 'a', name: 'Alex', age: 8, wish: 'a kite', why: '', avatar: '⭐' }];
  assert.throws(() => ops.updateWishInList(list, 'a', wish({ name: '' })), /first name or nickname/);
  assert.throws(() => ops.updateWishInList(list, 'missing', wish()), /could not be found/);
});

test('deleteWishFromList removes one wish', () => {
  const list = [
    { id: 'a', name: 'Alex' },
    { id: 'b', name: 'Bea' },
  ];
  assert.deepEqual(ops.deleteWishFromList(list, 'a').map((w) => w.id), ['b']);
  assert.throws(() => ops.deleteWishFromList(list, 'z'), /could not be found/);
});

test('clearWishList returns an empty list', () => {
  assert.deepEqual(ops.clearWishList(), []);
});
