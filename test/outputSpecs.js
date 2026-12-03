'use strict';

const assert = require('assert');
const hbs = require('..');
const H = require('./helpers');

// Run every spec against both async helper engines.
['legacy', 'native'].forEach((mode) => {
  // An instance whose engine uses `mode` unless a test sets asyncHelpers itself.
  function createHbs() {
    const hb = hbs.create();
    const express4 = hb.express4;
    hb.express3 = hb.express4 = (options) => express4.call(hb, { asyncHelpers: mode, ...options });
    return hb;
  }

  describe(`${mode} engine:`, () => {
    describe('joinOutput and mapOutput', function () {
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
        hb.registerHelper('trimmed', function (options) {
          return hb.mapOutput(options.fn(this), (html) => html.trim());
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
        assert.equal(
          hb.mapOutput(value, (html) => html),
          'ok',
        );
      });

      it('applies a function to output and returns its result', function () {
        const hb = createHbs();
        assert.equal(
          hb.mapOutput('  x  ', (html) => html.trim()),
          'x',
        );
        assert.equal(
          hb.mapOutput(new hb.SafeString('<b>'), (html) => typeof html + ':' + html),
          'string:<b>',
        );
        assert.equal(
          hb.mapOutput(undefined, (html) => html.length),
          0,
        );
      });

      it('works when destructured from the module', function () {
        const { joinOutput, mapOutput } = hbs;
        assert.equal(joinOutput(['a', 'b']), 'ab');
        assert.equal(
          mapOutput('a', (html) => html + '!'),
          'a!',
        );
      });

      it('joins block output that contains async helpers', function (done) {
        render(setup(), 'repeat.hbs', (err, html) => {
          if (err) return done(err);
          assert.equal(html, '<0><1><2>');
          done();
        });
      });

      it('maps block output that contains async helpers', function (done) {
        render(setup(), 'trim.hbs', (err, html) => {
          if (err) return done(err);
          assert.equal(html, '[x]');
          done();
        });
      });

      it('nests block helpers that join and map async output', function (done) {
        render(setup(), 'nested.hbs', (err, html) => {
          if (err) return done(err);
          assert.equal(html, 'nn;nn;');
          done();
        });
      });
    });
  });
});
