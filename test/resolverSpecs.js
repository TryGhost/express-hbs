'use strict';

const assert = require('assert');
const generateId = require('../lib/placeholders/generate-id');
const resolver = require('../lib/placeholders/resolver');

describe('resolver', () => {
  it('detects an unresolved helper at the start of rendered output', () => {
    assert.equal(resolver.hasResolvers('__aSyNcId__<_12345678__'), true);
  });

  it('does not report rendered output without a resolver marker', () => {
    assert.equal(resolver.hasResolvers('rendered output'), false);
  });

  it('ignores prefix text that is not a cached helper id', () => {
    const cache = { '__aSyNcId__<_abcdefgh__': Promise.resolve('') };
    assert.equal(resolver.hasResolvers('x __aSyNcId__ y', cache), false);
    assert.equal(resolver.hasResolvers('__aSyNcId__<_zzzzzzzz__', cache), false);
  });

  it('detects cached helper ids in raw and escaped form', () => {
    const cache = { '__aSyNcId__<_abcdefgh__': Promise.resolve('') };
    function escape(s) {
      return s.replace(/</g, '&lt;');
    }
    assert.equal(resolver.hasResolvers('a __aSyNcId__<_abcdefgh__ b', cache, escape), true);
    assert.equal(resolver.hasResolvers('a __aSyNcId__&lt;_abcdefgh__ b', cache, escape), true);
    assert.equal(resolver.hasResolvers('a __aSyNcId__&lt;_abcdefgh__ b', cache), false);
  });

  it('resolves asynchronous helper output with its context', (done) => {
    const cache = {};
    const id = resolver.resolve(
      cache,
      (context, callback) => {
        callback(context.value);
      },
      { value: 'resolved' },
    );

    resolver.done(cache, (err, values) => {
      assert.ifError(err);
      assert.equal(values[id], 'resolved');
      done();
    });
  });

  it('reports synchronous helper failures', (done) => {
    const cache = {};
    resolver.resolve(cache, () => {
      throw new Error('helper failed');
    });

    resolver.done(cache, (err) => {
      assert.equal(err.message, 'helper failed');
      done();
    });
  });
});

describe('generateId', () => {
  it('uses an eight-character default', () => {
    assert.match(generateId(), /^[A-Za-z_]{8}$/);
  });

  it('uses the requested length', () => {
    assert.match(generateId(16), /^[A-Za-z_]{16}$/);
  });
});
