'use stirct';

const request = require('supertest');
const assert = require('assert');
const hbs = require('..');
const asyncApp = require('./apps/async');
const resolver = require('../lib/resolver');
const H = require('./helpers');

function makeUserRequest(app, user, cb) {
  request(app)
    .get('/')
    .set('Cookie', 'user=' + user)
    .end((err, res) => {
      if (err) cb(err);
      if (res.text.search('Hello, ' + user) <= 0) {
        return cb(new Error('Wrong template send for user ' + user + ': ' + res.text), user);
      }
      return cb(null, user, res.text);
    });
}

function requestAll(app, users, cb) {
  const status = {};
  for (let i = 0; i < users.length; i++) {
    status[users[i]] = 'Pending';
    makeUserRequest(app, users[i], (err, user) => {
      if (err) {
        status[user] = 'Error: ' + err.message;
      } else {
        status[user] = 'Completed';
      }
    });
  }
  const checkTimer = setInterval(() => {
    for (let i = 0; i < users.length; i++) {
      if (status[users[i]] === 'Pending') {
        return;
      }
    }
    clearInterval(checkTimer);
    cb(status);
  }, 100);
}

// Run every spec against both async helper engines.
['legacy', 'native'].forEach((mode) => {
  const createHbs = () => hbs.create({ asyncHelpers: mode });

  // The error message a failed render reports. Native mode prefixes errors from async
  // helpers with the template's file name, as both modes do for synchronous errors.
  const asyncError = (file, message) => (mode === 'native' ? `[${file}] ${message}` : message);

  describe(`${mode} engine:`, () => {
    describe('async', () => {
      it('should render all async helpers', (done) => {
        const app = asyncApp.create(createHbs(), 'production');
        requestAll(app, ['jt', 'anna', 'joe', 'jeff', 'jane'], (results) => {
          assert.equal(results.jt, 'Completed');
          assert.equal(results.anna, 'Completed');
          assert.equal(results.joe, 'Completed');
          assert.equal(results.jeff, 'Completed');
          assert.equal(results.jane, 'Completed');
          done();
        });
      });

      it('should render nested async helpers', (done) => {
        const app = asyncApp.create(createHbs(), 'production');
        makeUserRequest(app, 'jt', (err, user, results) => {
          if (err) {
            return done(err);
          }
          assert.equal(false, resolver.hasResolvers(results));
          assert.equal(-1, results.search('This should not show!'));
          done();
        });
      });

      describe('literal async id prefix in data', () => {
        const dirname = __dirname + '/views/asyncPrefix';

        function createRender() {
          const hb = createHbs();
          hb.registerAsyncHelper('async', (s, cb) => {
            setTimeout(() => {
              cb(new hb.SafeString('async-' + s));
            }, 1);
          });
          return hb.express4({ viewsDir: dirname });
        }

        function renderValue(file, locals, cb) {
          const render = createRender();
          render(dirname + '/' + file, H.createLocals('express4', dirname, locals), cb);
        }

        it('renders prefix text in the middle of data verbatim', (done) => {
          renderValue('body.hbs', { body: 'x __aSyNcId__ y' }, (err, html) => {
            if (err) return done(err);
            assert.equal(html.trim(), 'hello x __aSyNcId__ y');
            done();
          });
        });

        [
          '__aSyNcId__',
          '__aSyNcId__ start',
          'middle __aSyNcId__ text',
          '__aSyNcId__<_abcdefgh__',
          'x __aSyNcId__<_abcdefgh__ y',
        ].forEach((value) => {
          it('renders ' + JSON.stringify(value) + ' escaped and unescaped', (done) => {
            renderValue('index.hbs', { value: value }, (err, html) => {
              if (err) return done(err);
              const escaped = hbs.Utils.escapeExpression(value);
              assert.equal(html.trim(), 'hello ' + escaped + '|' + value + '|async-a');
              done();
            });
          });
        });

        it('renders prefix text in data alongside nested async helpers', (done) => {
          const app = asyncApp.create(createHbs(), 'production');
          request(app)
            .get('/')
            .set('Cookie', 'user=__aSyNcId__')
            .end((err, res) => {
              if (err) return done(err);
              assert.notEqual(res.text.indexOf('Hello, __aSyNcId__'), -1);
              assert.notEqual(res.text.indexOf('This should welcome __aSyNcId__.'), -1);
              assert.notEqual(res.text.indexOf('Title 1 Comment 1'), -1);
              assert.equal(res.text.indexOf('This should not show!'), -1);
              done();
            });
        });
      });
    });

    describe('registerPromiseHelper', () => {
      const dirname = __dirname + '/views/promiseHelpers';

      function render(hb, file, locals, cb) {
        const engine = hb.express4({ viewsDir: dirname });
        engine(dirname + '/' + file, H.createLocals('express4', dirname, locals), (err, html) => {
          cb(err, html && html.trim());
        });
      }

      function delay(value) {
        return new Promise((resolve) => {
          setTimeout(() => {
            resolve(value);
          }, 1);
        });
      }

      it('renders resolved promises, plain values, and empty output for null/undefined', (done) => {
        const hb = createHbs();
        hb.registerPromiseHelper('later', async (name) => {
          await delay();
          return 'hi ' + name;
        });
        hb.registerPromiseHelper('plain', () => {
          return 42;
        });
        hb.registerPromiseHelper('nothing', async () => {});
        render(hb, 'output.hbs', { name: 'ann' }, (err, html) => {
          if (err) return done(err);
          assert.equal(html, 'hi ann|42||');
          done();
        });
      });

      it('escapes strings in {{ }} but not in {{{ }}}, and never escapes SafeString', (done) => {
        const hb = createHbs();
        hb.registerPromiseHelper('html', () => {
          return delay('<b>&</b>');
        });
        hb.registerPromiseHelper('safe', () => {
          return delay(new hb.SafeString('<i>safe</i>'));
        });
        render(hb, 'escape.hbs', {}, (err, html) => {
          if (err) return done(err);
          assert.equal(html, '&lt;b&gt;&amp;&lt;/b&gt;|<b>&</b>|<i>safe</i>|<i>safe</i>');
          done();
        });
      });

      it('resolves nested promise helpers inside block output', (done) => {
        const hb = createHbs();
        hb.registerPromiseHelper('outer', async function (options) {
          await delay();
          return new hb.SafeString(options.fn(this));
        });
        hb.registerPromiseHelper('inner', async (value) => {
          await delay();
          return 'in-' + value;
        });
        render(hb, 'nested.hbs', {}, (err, html) => {
          if (err) return done(err);
          assert.equal(html, '[in-x|in-y]');
          done();
        });
      });

      it('calls the helper with the template context as `this`', (done) => {
        const hb = createHbs();
        hb.registerPromiseHelper('whoami', async function () {
          return this.name;
        });
        render(hb, 'context.hbs', { user: { name: 'joe' } }, (err, html) => {
          if (err) return done(err);
          assert.equal(html, 'joe');
          done();
        });
      });

      it('passes params and options like a sync helper', (done) => {
        const hb = createHbs();
        hb.registerPromiseHelper('join', async (a, b, options) => {
          return [a, b].join(options.hash.sep);
        });
        hb.registerPromiseHelper('noParams', async (options) => {
          return options.name;
        });
        render(hb, 'params.hbs', {}, (err, html) => {
          if (err) return done(err);
          assert.equal(html, 'a-b|noParams');
          done();
        });
      });

      it('fails the render when the promise rejects', (done) => {
        const hb = createHbs();
        hb.registerPromiseHelper('ok', () => {
          return delay('fine');
        });
        hb.registerPromiseHelper('fail', async () => {
          await delay();
          throw new Error('rejected');
        });
        render(hb, 'error.hbs', {}, (err, html) => {
          assert.equal(err && err.message, asyncError('error.hbs', 'rejected'));
          assert.equal(html, undefined);
          done();
        });
      });

      [undefined, null, 0, '', false].forEach((reason) => {
        it('fails the render when the promise rejects with ' + String(reason), (done) => {
          const hb = createHbs();
          hb.registerPromiseHelper('ok', () => {
            return 'fine';
          });
          hb.registerPromiseHelper('fail', () => {
            return Promise.reject(reason);
          });
          render(hb, 'error.hbs', {}, (err, html) => {
            assert.ok(err instanceof Error);
            assert.equal(
              err.message,
              asyncError('error.hbs', 'Async helper failed with ' + String(reason)),
            );
            assert.equal(html, undefined);
            done();
          });
        });
      });

      it('fails the render when the helper throws synchronously', (done) => {
        const hb = createHbs();
        hb.registerPromiseHelper('ok', () => {
          return 'fine';
        });
        hb.registerPromiseHelper('fail', () => {
          throw new Error('thrown');
        });
        render(hb, 'error.hbs', {}, (err) => {
          assert.equal(err && err.message, asyncError('error.hbs', 'thrown'));
          done();
        });
      });

      // The legacy engine evaluates subexpressions and block conditions before async
      // helpers resolve, so they see the (truthy) placeholder id. The native engine
      // waits for the value.
      it(
        mode === 'legacy'
          ? 'does not resolve before subexpressions or block conditions see the value'
          : 'resolves the value before subexpressions or block conditions see it',
        (done) => {
          const hb = createHbs();
          hb.registerPromiseHelper('enabled', async () => {
            return false;
          });
          hb.registerHelper('kind', (value) => {
            return typeof value;
          });
          render(hb, 'subexpression.hbs', {}, (err, html) => {
            if (err) return done(err);
            assert.equal(html, mode === 'legacy' ? 'yes|string' : 'no|boolean');
            done();
          });
        },
      );

      if (mode === 'legacy') {
        it('throws when no resolver cache is available', () => {
          const hb = createHbs();
          hb.registerPromiseHelper('later', () => {
            return 'x';
          });
          assert.throws(() => {
            hb.handlebars.compile('{{later}}')({});
          }, /Could not find resolver cache in async helper later/);
        });
      }

      it('fails the render when a callback helper throws a falsy value', (done) => {
        const hb = createHbs();
        hb.registerAsyncHelper('legacy', () => {
          throw undefined;
        });
        render(hb, 'legacy.hbs', {}, (err) => {
          assert.ok(err instanceof Error);
          assert.equal(err.message, asyncError('legacy.hbs', 'Async helper failed with undefined'));
          done();
        });
      });

      [undefined, null, 0, ''].forEach((value) => {
        it(`fails the render when a helper throws ${JSON.stringify(value) ?? 'undefined'}`, (done) => {
          const hb = createHbs();
          hb.registerHelper('legacy', () => {
            throw value;
          });
          render(hb, 'legacy.hbs', {}, (err, html) => {
            assert.ok(err instanceof Error);
            assert.equal(err.message, `[legacy.hbs] Template render failed with ${String(value)}`);
            assert.equal(html, undefined);
            done();
          });
        });
      });

      it("reports an error thrown by several templates with each one's file name", async () => {
        const failures = [
          (err) => () => {
            throw err;
          },
        ];
        // Native mode also waits for a rejected promise.
        if (mode === 'native') failures.push((err) => () => Promise.reject(err));
        for (const fail of failures) {
          const cached = new Error('cached failure');
          const hb = createHbs();
          hb.registerHelper('legacy', fail(cached));
          const reported = [];
          for (const file of ['legacy.hbs', 'legacyAgain.hbs', 'legacy.hbs', 'legacyAgain.hbs']) {
            reported.push(await new Promise((resolve) => render(hb, file, {}, resolve)));
          }
          // The first file's error is reported as it is and never changed again; the
          // other file gets a copy.
          assert.deepEqual(
            reported.map((err) => [err === cached, err.message]),
            [
              [true, '[legacy.hbs] cached failure'],
              [false, '[legacyAgain.hbs] cached failure'],
              [true, '[legacy.hbs] cached failure'],
              [false, '[legacyAgain.hbs] cached failure'],
            ],
          );
          // A message changed since is the error's own again, and prefixed.
          cached.message = 'changed';
          const err = await new Promise((resolve) => render(hb, 'legacyAgain.hbs', {}, resolve));
          assert.equal(err, cached);
          assert.equal(err.message, '[legacyAgain.hbs] changed');
        }
      });

      // Why this is a separate method: callback-style async helpers are often `async`
      // functions whose returned promise settles (to undefined) before `cb` is called.
      // registerAsyncHelper must keep ignoring that promise or those helpers would
      // silently render nothing.
      it('leaves registerAsyncHelper ignoring the promise an async callback helper returns', (done) => {
        const hb = createHbs();
        let returned;
        hb.registerAsyncHelper('legacy', (value, cb) => {
          returned = (async () => {
            setTimeout(() => {
              cb('cb-' + value);
            }, 5);
          })();
          return returned;
        });
        render(hb, 'legacy.hbs', {}, (err, html) => {
          if (err) return done(err);
          assert.equal(html, 'cb-x');
          returned.then((value) => {
            assert.equal(value, undefined);
            done();
          }, done);
        });
      });
    });

    describe('maxAsyncDepth', () => {
      const dirname = __dirname + '/views/asyncDepth';

      function delay() {
        return new Promise((resolve) => {
          setTimeout(resolve, 1);
        });
      }

      // Registers `nest` (an async block helper that renders its block after a timer, like
      // a helper doing I/O), `leaf` (an inline async helper), and the partials below.
      // `calls.nest` counts how many times `nest` has started.
      const kinds = {
        registerAsyncHelper: (hb, calls) => {
          hb.registerAsyncHelper('nest', function (options, cb) {
            calls.nest++;
            setTimeout(() => {
              cb(new hb.SafeString(options.fn(this)));
            }, 1);
          });
          hb.registerAsyncHelper('leaf', (value, cb) => {
            setTimeout(() => {
              cb('leaf-' + value);
            }, 1);
          });
        },
        registerPromiseHelper: (hb, calls) => {
          hb.registerPromiseHelper('nest', async function (options) {
            calls.nest++;
            await delay();
            return new hb.SafeString(options.fn(this));
          });
          hb.registerPromiseHelper('leaf', async (value) => {
            await delay();
            return 'leaf-' + value;
          });
        },
      };

      function setup(kind, engineOptions) {
        const hb = createHbs();
        const calls = { nest: 0 };
        kinds[kind](hb, calls);
        // `level` nests one `nest` helper per object in the `next` chain.
        hb.registerPartial(
          'level',
          '{{#nest}}[{{#if next}}{{> level next}}{{else}}x{{/if}}]{{/nest}}',
        );
        // `card` includes itself inside an async helper, so it never stops nesting.
        hb.registerPartial('card', '{{#nest}}card {{> card}}{{/nest}}');
        const engine = hb.express4(Object.assign({ viewsDir: dirname }, engineOptions));
        return {
          hb: hb,
          calls: calls,
          render: (file, locals, cb) => {
            locals = H.createLocals('express4', dirname, locals);
            engine(dirname + '/' + file, locals, (err, html) => {
              cb(err, html && html.trim(), locals);
            });
          },
        };
      }

      // Mocha fails the run on unhandled rejections; take them over while a test checks for them.
      let restoreUnhandled = null;
      function captureUnhandled() {
        const unhandled = [];
        function onUnhandled(reason) {
          unhandled.push(reason);
        }
        const mochaListeners = process.listeners('unhandledRejection');
        process.removeAllListeners('unhandledRejection');
        process.on('unhandledRejection', onUnhandled);
        // Restores only this capture, once: a late call from a test that already timed
        // out must not undo a later test's capture.
        let restored = false;
        const restore = () => {
          if (restored) return;
          restored = true;
          if (restoreUnhandled === restore) restoreUnhandled = null;
          process.removeListener('unhandledRejection', onUnhandled);
          mochaListeners.forEach((listener) => {
            process.on('unhandledRejection', listener);
          });
        };
        restoreUnhandled = restore;
        return { unhandled, restore };
      }

      // Also restores Mocha's listeners when a test times out before restoring them.
      afterEach(() => restoreUnhandled && restoreUnhandled());

      function chain(depth) {
        let node = null;
        for (let i = 0; i < depth; i++) {
          node = { next: node };
        }
        return node;
      }

      function expected(depth) {
        return '['.repeat(depth) + 'x' + ']'.repeat(depth);
      }

      it('defaults to 32 and rejects invalid values at configure time', () => {
        const hb = createHbs();
        hb.express4();
        assert.equal(hb._options.maxAsyncDepth, 32);
        hb.express4({ maxAsyncDepth: Infinity });
        assert.equal(hb._options.maxAsyncDepth, Infinity);

        [-1, 1.5, NaN, '3', null, -Infinity].forEach((value) => {
          assert.throws(() => {
            createHbs().express4({ maxAsyncDepth: value });
          }, /maxAsyncDepth must be a non-negative integer or Infinity/);
        });
      });

      Object.keys(kinds).forEach((kind) => {
        describe(kind, () => {
          it('fails fast on a partial that includes itself inside an async helper', function (done) {
            this.timeout(5000);
            const t = setup(kind);
            const start = Date.now();
            t.render('recursive.hbs', {}, (err, html, locals) => {
              const elapsed = Date.now() - start;
              assert.ok(err, 'expected an error, got ' + html);
              assert.equal(err.code, 'ASYNC_HELPER_DEPTH_EXCEEDED');
              assert.equal(err.maxAsyncDepth, 32);
              assert.equal(err.depth, 33);
              assert.ok(err.message.indexOf('recursive.hbs') >= 0, err.message);
              assert.ok(err.message.indexOf('includes itself') >= 0, err.message);
              assert.ok(elapsed < 1000, 'took ' + elapsed + 'ms');
              assert.deepEqual(Object.keys(locals.resolverCache), []);

              // Helpers already in flight settle, but start no further async work.
              setTimeout(() => {
                const settled = t.calls.nest;
                setTimeout(() => {
                  assert.equal(t.calls.nest, settled);
                  assert.deepEqual(Object.keys(locals.resolverCache), []);
                  done();
                }, 50);
              }, 20);
            });
          });

          it('renders wide fan-out with the default cap', (done) => {
            const t = setup(kind);
            const items = [];
            for (let i = 0; i < 120; i++) items.push(i);
            t.render('fanout.hbs', { items: items }, (err, html) => {
              if (err) return done(err);
              assert.equal(t.calls.nest, 240);
              assert.equal(
                html,
                items
                  .map((i) => {
                    return 'leaf-' + i;
                  })
                  .join(''),
              );
              done();
            });
          });

          it('renders nesting exactly at the cap', (done) => {
            const t = setup(kind, { maxAsyncDepth: 3 });
            t.render('chain.hbs', { chain: chain(3) }, (err, html) => {
              if (err) return done(err);
              assert.equal(html, expected(3));
              done();
            });
          });

          it('fails one level past the cap', (done) => {
            const t = setup(kind, { maxAsyncDepth: 3 });
            t.render('chain.hbs', { chain: chain(4) }, (err) => {
              assert.ok(err);
              assert.equal(err.code, 'ASYNC_HELPER_DEPTH_EXCEEDED');
              assert.equal(err.maxAsyncDepth, 3);
              assert.equal(err.depth, 4);
              assert.ok(err.message.indexOf('more than 3 levels deep') >= 0, err.message);
              done();
            });
          });

          [0, Infinity].forEach((value) => {
            it('disables the cap with ' + value, (done) => {
              const t = setup(kind, { maxAsyncDepth: value });
              t.render('chain.hbs', { chain: chain(40) }, (err, html) => {
                if (err) return done(err);
                assert.equal(html, expected(40));
                done();
              });
            });
          });

          // A sync helper can repeat one async placeholder; that is still one level deep.
          it('counts a repeated placeholder as one level', (done) => {
            const t = setup(kind);
            t.hb.registerHelper('repeat', (value, times) => {
              return new t.hb.SafeString(value.repeat(times));
            });
            t.render('repeat.hbs', {}, (err, html) => {
              if (err) return done(err);
              assert.equal(html, 'leaf-x'.repeat(40));
              done();
            });
          });

          // contentFor renders once and {{{block}}} returns the same string each time, so a
          // layout that uses a block twice repeats its placeholders. That is one level deep.
          it('counts a block used twice in a layout as one level', (done) => {
            const t = setup(kind, { maxAsyncDepth: 1 });
            t.render('blockPage.hbs', {}, (err, html) => {
              if (err) return done(err);
              assert.equal(html, 'leaf-m|page|leaf-m');
              done();
            });
          });

          it('does not leave a rejection unhandled when the cap closes the cache', (done) => {
            const t = setup(kind, { maxAsyncDepth: 1 });
            const capture = captureUnhandled();
            t.hb.registerAsyncHelper('boom', () => {
              throw new Error('inner failure');
            });
            t.render('boom.hbs', {}, (err) => {
              setTimeout(() => {
                capture.restore();
                try {
                  assert.ok(err);
                  assert.equal(err.code, 'ASYNC_HELPER_DEPTH_EXCEEDED');
                  assert.ok(err.message.indexOf('more than 1 level deep') >= 0, err.message);
                  assert.deepEqual(capture.unhandled, []);
                } catch (e) {
                  return done(e);
                }
                done();
              }, 20);
            });
          });

          // The inner helper throws while `slow` keeps the pass waiting across timer ticks,
          // before the next done() attaches a handler to the inner promise.
          it('reports a helper failure without an unhandled rejection while others are pending', (done) => {
            const t = setup(kind);
            const capture = captureUnhandled();
            t.hb.registerAsyncHelper('boom', () => {
              throw new Error('inner failure');
            });
            t.hb.registerAsyncHelper('slow', (options, cb) => {
              setTimeout(() => {
                cb('slow');
              }, 30);
            });
            t.render('boomSlow.hbs', {}, (err) => {
              setTimeout(() => {
                capture.restore();
                try {
                  assert.ok(err);
                  assert.equal(err.message, asyncError('boomSlow.hbs', 'inner failure'));
                  assert.deepEqual(capture.unhandled, []);
                } catch (e) {
                  return done(e);
                }
                done();
              }, 20);
            });
          });

          it('does not share the depth count between concurrent renders', (done) => {
            const t = setup(kind, { maxAsyncDepth: 3 });
            let pending = 5;
            for (let i = 0; i < 5; i++) {
              t.render('chain.hbs', { chain: chain(3) }, (err, html) => {
                if (err) return done(err);
                assert.equal(html, expected(3));
                if (--pending === 0) done();
              });
            }
          });
        });
      });
    });
  });
});
