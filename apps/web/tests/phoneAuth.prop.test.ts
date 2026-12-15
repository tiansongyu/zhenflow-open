import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isValidChinaPhone,
  isValidOtpCode,
  normalizeChinaPhone,
  normalizeOtpCode,
} from '../src/lib/phoneAuth.ts';

test('normalizeChinaPhone accepts 11-digit, +86, 86, and spaced/hyphenated formats', () => {
  assert.equal(normalizeChinaPhone('13800138000'), '13800138000');
  assert.equal(normalizeChinaPhone('+86 138-0013-8000'), '13800138000');
  assert.equal(normalizeChinaPhone('8613800138000'), '13800138000');
  assert.equal(isValidChinaPhone('138 0013 8000'), true);
});

test('normalizeChinaPhone rejects invalid prefixes, lengths, or characters', () => {
  assert.equal(normalizeChinaPhone(''), null);
  assert.equal(normalizeChinaPhone('12345678901'), null);
  assert.equal(normalizeChinaPhone('1380013800'), null);
  assert.equal(normalizeChinaPhone('138001380009'), null);
  assert.equal(normalizeChinaPhone('1380013800a'), null);
  assert.equal(isValidChinaPhone('10086'), false);
});

test('normalizeOtpCode strips non-digits and clamps to 6 digits', () => {
  assert.equal(normalizeOtpCode('23-88 88'), '238888');
  assert.equal(normalizeOtpCode('1234567890'), '123456');
  assert.equal(isValidOtpCode('238888'), true);
  assert.equal(isValidOtpCode('23888'), false);
  assert.equal(isValidOtpCode('23888a'), false);
});
