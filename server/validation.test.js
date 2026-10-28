const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeEmail, isValidEmail } = require('./validation');

test('normalizes email addresses before account lookup', () => {
  assert.equal(normalizeEmail('  Student@Campus.EDU  '), 'student@campus.edu');
});

test('normalization rejects non-string values', () => {
  assert.equal(normalizeEmail(null), '');
});

test('accepts a basic email address', () => {
  assert.equal(isValidEmail('student@campus.edu'), true);
});

test('rejects malformed email addresses', () => {
  for (const email of ['student', 'student@', '@campus.edu', 'student campus.edu']) {
    assert.equal(isValidEmail(email), false, email);
  }
});
