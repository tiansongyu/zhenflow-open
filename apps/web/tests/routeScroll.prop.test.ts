import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldResetScrollOnRouteChange } from '../src/lib/routeScroll.ts';

test('opening a movie detail or watch page always resets scroll to top', () => {
  assert.equal(shouldResetScrollOnRouteChange('/', '/media/m1', 'PUSH'), true);
  assert.equal(shouldResetScrollOnRouteChange('/discover', '/media/m1', 'PUSH'), true);
  assert.equal(shouldResetScrollOnRouteChange('/media/m1', '/media/m2', 'PUSH'), true);
  assert.equal(shouldResetScrollOnRouteChange('/media/m2', '/media/m1', 'POP'), true);
  assert.equal(shouldResetScrollOnRouteChange('/media/m1', '/watch/item-1', 'PUSH'), true);
  assert.equal(shouldResetScrollOnRouteChange('/watch/item-2', '/watch/item-1', 'POP'), true);
});

test('returning to /discover via POP preserves DiscoverPage scroll restoration', () => {
  assert.equal(shouldResetScrollOnRouteChange('/media/m1', '/discover', 'POP'), false);
  assert.equal(shouldResetScrollOnRouteChange('/', '/discover', 'PUSH'), true);
  assert.equal(shouldResetScrollOnRouteChange('/media/m1', '/discover', 'PUSH'), true);
});

test('same-pathname query updates do not force scroll reset', () => {
  assert.equal(shouldResetScrollOnRouteChange('/discover', '/discover', 'REPLACE'), false);
  assert.equal(shouldResetScrollOnRouteChange('/search', '/search', 'PUSH'), false);
  assert.equal(shouldResetScrollOnRouteChange('/media/m1', '/media/m1', 'REPLACE'), false);
});
