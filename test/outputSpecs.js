'use strict';

const assert = require('assert');
const hbs = require('..');
const H = require('./helpers');

// Run every spec against both async helper engines.
['placeholders', 'native'].forEach((mode) => {
  const createHbs = () => hbs.create({ asyncHelpers: mode });

  describe(`${mode} engine:`, () => {
    describe('joinOutput and awaited block output', function () {
      const dirname = __dirname + '/views/blockOutput';

      function setup() {
        const hb = createHbs();
        hb.registerPromiseHelper(
          'later',
          (value) => new Promise((resolve) => setTimeout(() => resolve(value), 1)),
        );
        // Regular functions: Handlebars calls helpers with the template context as `this`.
        hb.registerHelper('repeat', function (times, options) {
          const parts = [];
          for (let i = 0; i < times; i++) {
            parts.push(options.fn(this, { data: { ...options.data, index: i } }));
          }
          return hb.joinOutput(parts);
        });
        // A helper that needs its block output as a string awaits it.
        hb.registerPromiseHelper('trimmed', async function (options) {
          return (await options.fn(this)).trim();
        });
        return hb;
      }

      function render(hb, file, cb) {
        const engine = hb.express4({ viewsDir: dirname });
        engine(dirname + '/' + file, H.createLocals('express4', dirname, {}), (err, html) => {
          cb(err, html && html.trim());
        });
      }

      it('joins strings, SafeStrings and numbers, rendering null and undefined as empty', function () {
        const hb = createHbs();
        assert.equal(hb.joinOutput(['a', new hb.SafeString('<b>'), null, undefined, 1]), 'a<b>1');
        assert.equal(hb.joinOutput([]), '');
      });

      it('leaves values that only look like SafeStrings alone', function () {
        const hb = createHbs();
        const value = {
          toString: () => 'ok',
          get toHTML() {
            throw new Error('read toHTML');
          },
        };
        assert.equal(hb.joinOutput([value]), 'ok');
      });

      it("converts a value whose string getter throws as it is, as long as it isn't a SafeString", function () {
        const hb = createHbs();
        const value = {
          get string() {
            throw new Error('getter');
          },
          toString: () => 'v',
        };
        assert.equal(hb.joinOutput(['a', value]), 'av');
      });

      it('works when destructured from the module', function () {
        const { joinOutput } = hbs;
        assert.equal(joinOutput(['a', 'b']), 'ab');
      });

      it('joins block output that contains async helpers', function (done) {
        render(setup(), 'repeat.hbs', (err, html) => {
          if (err) return done(err);
          assert.equal(html, '<0><1><2>');
          done();
        });
      });

      it('awaits block output that contains async helpers in a promise helper', function (done) {
        render(setup(), 'trim.hbs', (err, html) => {
          if (err) return done(err);
          assert.equal(html, '[x]');
          done();
        });
      });

      it('nests block helpers that join and await async output', function (done) {
        render(setup(), 'nested.hbs', (err, html) => {
          if (err) return done(err);
          assert.equal(html, 'nn;nn;');
          done();
        });
      });
    });
  });
});
