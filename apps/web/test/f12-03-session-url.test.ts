// F12-03 credentials in the address bar (WU-274): a token or TOTP code passed by URL is read once and then
// removed from the visible address, leaving every other parameter in place.
import assert from 'node:assert/strict';
import test from 'node:test';
import { stripCredentialsFromSearch } from '../src/lib/sessionUrl.ts';

test('F12-03 token and code query parameters are removed and the other parameters are kept', () => {
  assert.equal(stripCredentialsFromSearch('?token=abc&offline=1'), '?offline=1');
  assert.equal(stripCredentialsFromSearch('?code=123456&remote=h1&token=a%2Bb&token=again'), '?remote=h1');
  assert.equal(stripCredentialsFromSearch('?token=only'), '');
  assert.equal(stripCredentialsFromSearch(''), '');
  assert.equal(stripCredentialsFromSearch('?theme=a', '#frag'), '?theme=a#frag', 'the hash is passed through untouched');
  assert.equal(stripCredentialsFromSearch('?theme=a', '#token=not-a-param'), '?theme=a#token=not-a-param', 'a token inside the hash is not a query parameter');
});
