'use strict';

const assert = require('assert');
const Handlebars = require('handlebars');
const hbs = require('..');
const H = require('./helpers');
const nativeEngine = require('../lib/native');

// A SafeString class like the one in a second copy of Handlebars, which an app gets
// when its own handlebars dependency isn't deduplicated with express-hbs's.
class OtherSafeString {
  constructor(string) {
    this.string = string;
  }
  toString() {
    return '' + this.string;
  }
  toHTML() {
    return '' + this.string;
  }
}

const delay = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

// Registers `fn` on a Handlebars environment: as an async helper if it has the native
// engine, so that it may return a promise, else as it is.
function registerAsync(env, name, fn) {
  const helper = nativeEngine.isInstalled(env) ? nativeEngine.install(env).asyncHelper(fn) : fn;
  env.registerHelper(name, helper);
}

// Mocha fails the run on unhandled rejections; take them over while a test checks for them.
let restoreUnhandled = null;
function captureUnhandled() {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  const mochaListeners = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', onUnhandled);
  // Restores only this capture, once: a late call from a test that already timed out
  // must not undo a later test's capture.
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    if (restoreUnhandled === restore) restoreUnhandled = null;
    process.removeListener('unhandledRejection', onUnhandled);
    for (const listener of mochaListeners) process.on('unhandledRejection', listener);
  };
  restoreUnhandled = restore;
  return { unhandled, restore };
}

describe("asyncHelpers: 'native'", () => {
  const dirname = __dirname + '/views/nativeAsync';

  // Also restores Mocha's listeners when a test times out before restoring them.
  afterEach(() => restoreUnhandled && restoreUnhandled());

  function create() {
    const hb = hbs.create({ asyncHelpers: 'native' });
    hb.express4({ viewsDir: dirname });
    hb.registerPromiseHelper('later', (value) => delay(1, value));
    return hb;
  }

  const compile = (hb, source) => hb.handlebars.compile(source);

  function render(hb, file, locals, cb) {
    const engine = hb.express4({ viewsDir: dirname });
    engine(dirname + '/' + file, H.createLocals('express4', dirname, locals), cb);
  }

  describe('configuration', () => {
    it('lets Handlebars report an invalid precompiled template', () => {
      assert.throws(() => create().handlebars.template({}), /Unknown template object: object/);
    });

    it("renders a template's child program on its own, as stock Handlebars does", () => {
      const hb = create();
      // _child renders a block of the template without running the template itself.
      // Like stock Handlebars, it gets no helpers, only the depths it is given.
      const template = compile(hb, '{{#foo}}<{{../bar}}>{{/foo}}');
      assert.equal(template._child(0, undefined, [], [{ bar: 'baz' }])(), '<baz>');
    });

    it("defaults to 'placeholders' and rejects unknown values", () => {
      assert.ok(!nativeEngine.isInstalled(hbs.handlebars));
      assert.ok(!nativeEngine.isInstalled(hbs.create().handlebars));
      assert.ok(!nativeEngine.isInstalled(hbs.create({}).handlebars));
      assert.ok(!nativeEngine.isInstalled(hbs.create({ asyncHelpers: 'placeholders' }).handlebars));
      assert.ok(nativeEngine.isInstalled(hbs.create({ asyncHelpers: 'native' }).handlebars));
      for (const value of ['Native', true, null, 1, '']) {
        assert.throws(
          () => hbs.create({ asyncHelpers: value }),
          /asyncHelpers must be 'placeholders' or 'native'/,
        );
      }
    });

    it('refuses options that are not an object, e.g. a mode string', () => {
      assert.ok(!nativeEngine.isInstalled(hbs.create(null).handlebars));
      for (const value of ['native', 'placeholders', true, 1]) {
        assert.throws(() => hbs.create(value), /create\(\) takes an options object/);
      }
    });

    it('is set when the instance is created, not in express4()', () => {
      for (const hb of [hbs, hbs.create(), hbs.create({ asyncHelpers: 'native' })]) {
        for (const asyncHelpers of ['placeholders', 'native']) {
          assert.throws(
            () => hb.express4({ asyncHelpers }),
            /asyncHelpers is set when the instance is created/,
          );
        }
      }
      // express4() can be called again, e.g. to change the depth cap.
      const hb = hbs.create({ asyncHelpers: 'native' });
      assert.equal(nativeEngine.install(hb.handlebars).maxAsyncDepth, 32);
      hb.express4({ maxAsyncDepth: 5 });
      hb.express4({ partialsDir: dirname, maxAsyncDepth: 6 });
      assert.equal(nativeEngine.install(hb.handlebars).maxAsyncDepth, 6);
    });

    it('refuses Handlebars versions other than 4.7.x', () => {
      assert.throws(
        () => nativeEngine.install({ VERSION: '4.8.0' }),
        /supports Handlebars 4\.7\.x, not 4\.8\.0/,
      );
    });

    it('refuses the handlebars option', () => {
      const env = Handlebars.create();
      const hb = hbs.create({ asyncHelpers: 'native' });
      assert.throws(
        () => hb.express4({ handlebars: env }),
        /handlebars option is not supported with asyncHelpers: 'native'/,
      );
      assert.equal(hb._options, undefined);
      assert.ok(!nativeEngine.isInstalled(env));
    });

    it('refuses a native environment as the handlebars option of a placeholders instance', () => {
      const native = hbs.create({ asyncHelpers: 'native' });
      const placeholders = hbs.create();
      assert.throws(
        () => placeholders.express4({ handlebars: native.handlebars }),
        /can only be used by the instance that created it/,
      );
      assert.equal(placeholders._options, undefined);
    });
  });

  describe('rendering', () => {
    it('returns a string synchronously when nothing is async', () => {
      const hb = create();
      hb.registerHelper('upper', (s) => s.toUpperCase());
      const html = compile(hb, '{{#each items}}{{upper this}}{{/each}}')({ items: ['a', 'b'] });
      assert.equal(html, 'AB');
    });

    it('lets registerPromiseHelper helpers return promises', async () => {
      const hb = create();
      const source = '{{later "a"}}{{#if (later false)}}x{{else}}{{later "b"}}{{/if}}';
      assert.equal(await compile(hb, source)({}), 'ab');
    });

    it('fails the render when a registerHelper helper returns a promise', async () => {
      const hb = create();
      let settled = false;
      hb.registerHelper('wrong', () => delay(1).then(() => (settled = true)));
      hb.handlebars.registerHelper('rejects', () => Promise.reject(new Error('unhandled?')));
      for (const name of ['wrong', 'rejects']) {
        await assert.rejects(
          Promise.resolve(compile(hb, `a{{${name}}}b`)({})),
          new RegExp(
            `The helper "${name}" returned a promise, but was registered as a sync helper`,
          ),
        );
      }
      await delay(5);
      assert.ok(settled);
      // Also when it waited for its arguments first.
      await assert.rejects(
        Promise.resolve(compile(hb, '{{wrong (later 1)}}')({})),
        /"wrong" returned a promise/,
      );
    });

    it('lets an async helper freeze its copy of @data', async () => {
      const hb = create();
      hb.registerPromiseHelper('frozen', async function (options) {
        Object.freeze(options.data);
        await delay(1);
        return options.fn(this);
      });
      assert.equal(await compile(hb, '{{#frozen}}[{{later "y"}}]{{/frozen}}')({}), '[y]');
    });

    it('copies the parent of a frozen frame for async helpers', async () => {
      const hb = create();
      // A loop helper that updates one frame for every item, and renders each item
      // with a frozen frame created from it.
      hb.registerHelper('loop', function (items, options) {
        const frame = hb.handlebars.createFrame(options.data);
        const parts = items.map((item, i) => {
          frame.index = i;
          const data = Object.freeze(hb.handlebars.createFrame(frame));
          return options.fn(item, { data });
        });
        return hb.joinOutput(parts);
      });
      hb.registerPromiseHelper('parentIndex', async (options) => {
        const data = options.data;
        await delay(1);
        return data._parent.index;
      });
      const source = '{{#loop items}}{{parentIndex}}{{/loop}}';
      assert.equal(await compile(hb, source)({ items: [1, 2, 3] }), '012');
    });

    it('leaves @data that is a class instance as it is for async helpers', async () => {
      class Data {
        #a = 'PRIV';
        root = {};
        get a() {
          return this.#a;
        }
      }
      const source = '{{{readA}}}{{#B}}[{{@a}}]{{/B}}';
      const stock = Handlebars.create();
      stock.registerHelper('readA', (options) => `a=${options.data.a}`);
      stock.registerHelper('B', function (options) {
        return options.fn(this);
      });
      const hb = create();
      hb.registerPromiseHelper('readA', async (options) => `a=${options.data.a}`);
      hb.registerPromiseHelper('B', async function (options) {
        await delay(1);
        return options.fn(this);
      });
      const expected = stock.compile(source)({}, { data: new Data() });
      assert.equal(await compile(hb, source)({}, { data: new Data() }), expected);
    });

    it('gives sync helpers the data frame itself, and async helpers a copy', async () => {
      const hb = create();
      const frames = [];
      hb.registerHelper('sync', (options) => {
        frames.push(options.data);
        options.data.sync = 'S';
        return '';
      });
      hb.registerPromiseHelper('async', async (options) => {
        frames.push(options.data);
        options.data.async = 'A';
        await delay(1);
        return '';
      });
      assert.equal(await compile(hb, '{{sync}}{{async}}')({}), '');
      assert.notEqual(frames[1], frames[0]);
      assert.equal(frames[1].sync, 'S');
      assert.equal(frames[0].async, undefined);
    });

    it('runs independent async helpers concurrently', async () => {
      const hb = create();
      let running = 0;
      let maxRunning = 0;
      hb.registerPromiseHelper('slow', async (value) => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        await delay(20);
        running--;
        return value;
      });
      const source = '{{slow 1}}{{#each items}}{{slow this}}{{/each}}';
      assert.equal(await compile(hb, source)({ items: [2, 3, 4] }), '1234');
      assert.equal(maxRunning, 4);
    });

    it('renders through the engine', (done) => {
      render(create(), 'index.hbs', { items: ['a', '<'] }, (err, html) => {
        if (err) return done(err);
        assert.equal(html.trim(), 'a&lt;|<b>');
        done();
      });
    });

    it('waits for promised hash values', async () => {
      const hb = create();
      hb.registerHelper('greet', (options) => `${options.hash.greeting} ${options.hash.name}`);
      const source = '{{greet greeting="hi" name=(later "ann")}}';
      assert.equal(await compile(hb, source)({}), 'hi ann');
    });

    it('renders a partial with a promised context, keeping its indentation', async () => {
      const hb = create();
      hb.registerPartial('card', '<p>{{name}}</p>\n<p>{{later name}}</p>\n');
      const source = '<div>\n  {{> card (later person)}}\n</div>';
      assert.equal(
        await compile(hb, source)({ person: { name: 'ann' } }),
        '<div>\n  <p>ann</p>\n  <p>ann</p>\n</div>',
      );
    });

    it('treats AST and data objects given as a dynamic partial as partial names', async () => {
      // As Handlebars does since GHSA-2w6w-674q-4c4q: such a value is never compiled.
      const hb = create();
      const ast = () => ({
        type: 'Program',
        body: [{ type: 'ContentStatement', value: 'INJECTED', original: 'INJECTED' }],
        strip: {},
      });
      const withCall = Object.assign(ast(), { call: 1 });
      for (const source of ['{{> (lookup . "payload")}}', '{{> (later payload)}}']) {
        for (const payload of [ast(), withCall]) {
          await assert.rejects(
            Promise.resolve().then(() => compile(hb, source)({ payload })),
            /could not be found/,
          );
        }
      }
    });

    it("indents a template's output a function partial returns", async () => {
      const hb = create();
      const inner = compile(hb, '{{later "X"}}\nY');
      hb.handlebars.registerPartial('card', () => inner({}));
      assert.equal(await compile(hb, 'A{{> card}}B\n  {{> card}}')({}), 'AX\nYB\n  X\n  Y');
    });

    it('fails the render when a function partial returns a promise', async () => {
      const hb = create();
      // It would only get a copy of @data once it had returned, after it could have
      // kept the frame a loop goes on to change.
      let resolved = 0;
      hb.handlebars.registerPartial('fp', async (context, options) => {
        const data = options.data;
        await delay(1);
        resolved++;
        return String(data.index);
      });
      // A thenable without catch() is handled too.
      // oxlint-disable-next-line unicorn/no-thenable
      hb.handlebars.registerPartial('thenable', () => ({ then: (resolve) => resolve('x') }));
      const { unhandled, restore } = captureUnhandled();
      try {
        await assert.rejects(
          Promise.resolve(compile(hb, '{{#each items}}{{> fp}}{{/each}}')({ items: [1, 2, 3] })),
          /The partial "fp" returned a promise/,
        );
        await assert.rejects(
          Promise.resolve(compile(hb, '{{> thenable}}')({})),
          /The partial "thenable" returned a promise/,
        );
        await delay(5);
      } finally {
        restore();
      }
      assert.deepEqual(unhandled, []);
      assert.equal(resolved, 3);
    });

    it('waits for a promised dynamic partial name and promised partial hash values', async () => {
      const hb = create();
      hb.registerPartial('card', '{{post.title}}|{{kind}}');
      const source = '{{> (later "card") post=(later post) kind="k"}}';
      assert.equal(await compile(hb, source)({ post: { title: 't' } }), 't|k');
    });

    it('gives a partial with a promised context the @data of its own item', async () => {
      const hb = create();
      hb.registerPartial('row', '{{@index}}={{name}};');
      const source = '{{#each rows}}{{> row (later this)}}{{/each}}';
      assert.equal(await compile(hb, source)({ rows: [{ name: 'a' }, { name: 'b' }] }), '0=a;1=b;');
    });

    it("keeps each render's helpers for blocks that render later", async () => {
      const hb = create();
      hb.registerPromiseHelper('gate', () => delay(5, true));
      hb.registerPartial('label', '<{{label}}>');
      const template = compile(hb, '{{#if (gate)}}{{label}}/{{> label}}{{/if}}');
      // The second render starts before the first one's block renders.
      const first = template({}, { helpers: { label: () => 'A' } });
      const second = template({}, { helpers: { label: () => 'B' } });
      assert.deepEqual(await Promise.all([first, second]), ['A/<A>', 'B/<B>']);
    });

    it('supports inline partials but refuses other decorators', async () => {
      const hb = create();
      const inline = '{{#*inline "x"}}<{{later "y"}}>{{/inline}}{{> x}}';
      assert.equal(await compile(hb, inline)({}), '<y>');
      hb.handlebars.registerDecorator('brackets', (fn) => (context, options) => {
        return `[${fn(context, options)}]`;
      });
      assert.throws(
        () => compile(hb, '{{* brackets}}x')({}),
        /Decorators other than inline partials are not supported .* found "brackets"/,
      );
    });

    it('keeps overlapping renders of one template apart', async () => {
      const hb = create();
      hb.registerPromiseHelper('gate', (ms) => delay(ms, true));
      const template = compile(hb, '{{#if (gate ms)}}{{label}}{{/if}}{{label}}');
      const label = (value) => ({ helpers: { label: () => value } });
      hb.registerPromiseHelper('no', () => Promise.reject(new Error('no')));
      // A sync render and a failed render while a slow one is pending.
      const slow = template({ ms: 10 }, label('S'));
      assert.equal(compile(hb, '{{label}}')({}, label('x')), 'x');
      await assert.rejects(
        Promise.resolve(template({ ms: 1 }, { helpers: { label: hb.handlebars.helpers.no } })),
        /no/,
      );
      const fast = await template({ ms: 1 }, label('F'));
      assert.equal(fast, 'FF');
      assert.equal(await slow, 'SS');
      // Sequential renders after the pending ones resolved.
      for (const value of ['1', '2', '3']) {
        assert.equal(await template({ ms: 0 }, label(value)), value + value);
      }
    });

    it('renders the layout without waiting for the page', async () => {
      const hb = create();
      // The page's helper only resolves once the layout's has started.
      let layoutStarted;
      const layoutStart = new Promise((resolve) => (layoutStarted = resolve));
      hb.registerPromiseHelper('slow', (value) => {
        if (value === 'layout') layoutStarted();
        return value === 'page' ? layoutStart.then(() => value) : delay(1, value);
      });
      const html = await new Promise((resolve, reject) =>
        render(hb, 'withLayout.hbs', {}, (err, out) => (err ? reject(err) : resolve(out))),
      );
      assert.equal(html.trim(), '<html>layout|<p>page</p>|<aside>side</aside></html>');
    });

    it('stops the work of the page and its layouts when one of them fails', async () => {
      for (const failing of ['page', 'layout']) {
        const hb = create();
        const calls = [];
        const signals = [];
        hb.registerPromiseHelper('slow', (ms, options) => {
          signals.push(options.signal);
          return delay(ms, true);
        });
        hb.registerHelper('record', (value) => {
          calls.push(value);
          return value;
        });
        hb.registerPromiseHelper('failIn', async (where) => {
          if (where !== failing) return '';
          await delay(5);
          throw new Error(`boom in ${where}`);
        });
        const err = await new Promise((resolve) => render(hb, 'cancelPage.hbs', {}, resolve));
        assert.match(err.message, new RegExp(`boom in ${failing}`));
        await delay(40);
        assert.deepEqual(calls, [], failing);
        assert.equal(signals.length, 2);
        assert.ok(signals.every((signal) => signal === signals[0] && signal.aborted));
      }
    });

    it("fails the render with a page's error when its layout doesn't use body", (done) => {
      const hb = create();
      hb.registerPromiseHelper('slow', (value) => delay(5, value));
      hb.registerPromiseHelper('fail', () => Promise.reject(new Error('page failed')));
      render(hb, 'failingPage.hbs', {}, (err, html) => {
        assert.equal(err && err.message, '[failingPage.hbs] page failed');
        assert.equal(html, null);
        done();
      });
    });

    // The page's output is the layout's body before the layout runs, which handles its
    // rejection.
    it("doesn't leave a page's failure unhandled when its layout throws", async () => {
      const hb = create();
      hb.registerHelper('slow', () => {
        throw new Error('layout threw');
      });
      hb.registerPromiseHelper('fail', async () => {
        await delay(5);
        throw new Error('page failed');
      });
      const { unhandled, restore } = captureUnhandled();
      try {
        const err = await new Promise((resolve) => render(hb, 'failingPage.hbs', {}, resolve));
        assert.match(err.message, /layout threw/);
        await delay(20);
        assert.deepEqual(unhandled, []);
      } finally {
        restore();
      }
    });

    it('fails the render when a contentFor block that no layout uses fails', (done) => {
      const hb = create();
      hb.registerPromiseHelper('fail', () => Promise.reject(new Error('content failed')));
      render(hb, 'contentFor.hbs', {}, (err) => {
        assert.equal(err && err.message, '[contentFor.hbs] content failed');
        done();
      });
    });

    // Errors whose message can't be changed: an AbortSignal's reason and a frozen error.
    [
      ['a DOMException', () => new DOMException('timed out', 'TimeoutError'), 'timed out'],
      ['a frozen error', () => Object.freeze(new Error('frozen')), 'frozen'],
    ].forEach(([what, makeError, message]) => {
      it(`reports ${what} that a helper rejects or throws with as it is`, async () => {
        for (const fail of [
          (err) => Promise.reject(err),
          (err) => {
            throw err;
          },
        ]) {
          const hb = create();
          const err = makeError();
          hb.registerPromiseHelper('fail', () => fail(err));
          const reported = await new Promise((resolve) =>
            render(hb, 'contentFor.hbs', {}, resolve),
          );
          assert.equal(reported, err);
          assert.equal(reported.message, message);
        }
      });
    });

    it('prefixes an error that a helper rejects with on every render once', async () => {
      const hb = create();
      const cached = Promise.reject(new Error('cached failure'));
      cached.catch(() => {});
      hb.registerPromiseHelper('fail', () => cached);
      for (let i = 0; i < 3; i++) {
        const err = await new Promise((resolve) => render(hb, 'contentFor.hbs', {}, resolve));
        assert.equal(err.message, '[contentFor.hbs] cached failure');
      }
    });

    it('reports a shared error that renders fail with at once as it is, prefixed once', async () => {
      const hb = create();
      class NotFound extends Error {
        #status = 404;
        get status() {
          return this.#status;
        }
      }
      const shared = new NotFound('shared failure');
      // Both renders wait on one promise, so they fail in the same turn.
      let fail;
      const failed = new Promise((resolve, reject) => {
        fail = () => reject(shared);
      });
      let waiting = 0;
      hb.registerPromiseHelper('fail', () => {
        if (++waiting === 2) setImmediate(fail);
        return failed;
      });
      const errors = await Promise.all(
        ['contentFor.hbs', 'contentForAgain.hbs'].map(
          (file) => new Promise((resolve) => render(hb, file, {}, resolve)),
        ),
      );
      // Checked once both have been reported, as a caller that keeps them would.
      assert.equal(errors[0], shared);
      assert.equal(errors[1], shared);
      assert.equal(shared.status, 404);
      assert.match(shared.message, /^\[contentFor(Again)?\.hbs\] shared failure$/);
    });

    it('prefixes an async string rejection with the file name, as for a sync throw', (done) => {
      const hb = create();
      hb.registerPromiseHelper('fail', () => Promise.reject('content failed'));
      render(hb, 'contentFor.hbs', {}, (err) => {
        assert.equal(err, '[contentFor.hbs] content failed');
        done();
      });
    });

    [
      ['', hbs.SafeString],
      [' from another copy of Handlebars', OtherSafeString],
    ].forEach(([from, SafeString]) => {
      it(`joins a SafeString${from} wrapping async block output`, async () => {
        const hb = create();
        hb.registerHelper('wrap', (options) =>
          hbs.joinOutput(['[', new SafeString(options.fn()), ']']),
        );
        const source = '{{#wrap}}{{later "a"}}{{/wrap}}';
        assert.equal(await compile(hb, source)({}), '[a]');
      });
    });

    it('converts each joinOutput part once, including symbols', async () => {
      let conversions = 0;
      const part = {
        toString() {
          conversions++;
          return 'p';
        },
      };
      const later = compile(create(), '{{later "x"}}')({});
      assert.equal(await hbs.joinOutput([part, Symbol('s'), later]), 'pSymbol(s)x');
      assert.equal(conversions, 1);
      assert.equal(hbs.joinOutput([Symbol('s')]), 'Symbol(s)');
    });

    it('waits only for pending output in joinOutput', async () => {
      // Like output values: a promise that isn't output from a template is a value.
      const promise = Promise.resolve('p');
      assert.equal(hbs.joinOutput(['a', promise]), 'a[object Promise]');
      const later = compile(create(), '{{later "x"}}')({});
      assert.equal(await hbs.joinOutput([later, promise]), 'x[object Promise]');
    });
  });

  describe('inline partials', () => {
    function setup() {
      const hb = create();
      hb.registerPromiseHelper('afterAwait', async function (options) {
        await delay(1);
        return options.fn(this);
      });
      hb.registerPromiseHelper('afterArgument', async function (value, options) {
        await delay(5);
        return options.fn(this);
      });
      // Takes options.fn before its first await, as a destructuring helper does.
      hb.registerPromiseHelper('kept', async function ({ fn }) {
        await delay(1);
        return fn(this);
      });
      hb.registerPartial('x', 'G');
      hb.registerPartial('card', '[{{> @partial-block}}|{{name}}]');
      hb.registerPartial('asyncCard', '[{{#if (later true)}}{{> @partial-block}}{{/if}}]');
      // Passes its block on through a second partial before it renders.
      hb.registerPartial('outer', '({{#> asyncCard}}{{> @partial-block}}{{/asyncCard}})');
      return hb;
    }

    const y = '{{#*inline "y"}}<{{later "y"}}>{{/inline}}';
    // [where, source, expected]; rendered with { items: ['a', 'b'], name: 'n' }.
    [
      [
        'that contain async helpers',
        '{{#*inline "item"}}<{{later this}}>{{/inline}}{{#each items}}{{> item}}{{/each}}',
        '<a><b>',
      ],
      [
        'in blocks that render later',
        y + '{{#if (later true)}}{{> y}}{{/if}}{{#afterAwait}}{{> y}}{{/afterAwait}}',
        '<y><y>',
      ],
      [
        'in the block that defines them only',
        '{{#if (later true)}}{{#*inline "x"}}I{{/inline}}{{> x}}{{/if}}' +
          '{{#afterAwait}}{{> x}}{{/afterAwait}}{{> x}}',
        'IGG',
      ],
      [
        'in the block of a partial that renders later',
        y + '{{#> card (later this)}}{{> y}}{{/card}}{{#> card this}}{{> y}}{{/card}}',
        '[<y>|n][<y>|n]',
      ],
      [
        'in a partial block that an async helper renders',
        y + '{{#> asyncCard this}}{{> y}}{{/asyncCard}}{{#> outer}}{{> y}}{{/outer}}',
        '[<y>]([<y>])',
      ],
      [
        'in the block of an async helper that waits for its argument',
        y + '{{#afterArgument (later true)}}{{> y}}{{/afterArgument}}',
        '<y>',
      ],
      [
        'in the block of a helper that keeps options.fn before awaiting',
        y + '{{#kept}}[{{> y}}]{{/kept}}',
        '[<y>]',
      ],
    ].forEach(([where, source, expected]) => {
      it(`renders inline partials ${where}`, async () => {
        const context = { items: ['a', 'b'], name: 'n' };
        assert.equal(await compile(setup(), source)(context), expected);
      });
    });
  });

  describe('partial depth', () => {
    function setup(maxAsyncDepth) {
      const hb = hbs.create({ asyncHelpers: 'native' });
      hb.express4({ viewsDir: dirname, maxAsyncDepth });
      // setImmediate rather than a timer: some tests nest it a thousand levels deep.
      hb.registerPromiseHelper('afterAwait', async function (options) {
        await new Promise(setImmediate);
        return options.fn(this);
      });
      return hb;
    }

    it('lets a partial that includes itself overflow the stack, like stock Handlebars', () => {
      const run = (env) => {
        env.registerPartial('loop', 'x{{> loop}}');
        return () => env.compile('{{> loop}}')({});
      };
      assert.throws(run(Handlebars.create()), RangeError);
      assert.throws(run(setup().handlebars), RangeError);
    });

    it('fails a partial that includes itself through a helper that passes its own data frame', async () => {
      const hb = setup(0);
      hb.registerPromiseHelper('own', async function (options) {
        const data = options.data;
        await new Promise(setImmediate);
        return options.fn(this, { data });
      });
      hb.registerPartial('loop', '{{#own}}x{{> loop}}{{/own}}');
      await assert.rejects(Promise.resolve(compile(hb, '{{> loop}}')({})), (err) => {
        assert.equal(err.code, 'PARTIAL_DEPTH_EXCEEDED');
        return true;
      });
    });

    it('fails a partial that includes itself through an async helper', async () => {
      const hb = setup(0);
      hb.registerPartial('loop', '{{#afterAwait}}x{{> loop}}{{/afterAwait}}');
      await assert.rejects(Promise.resolve(compile(hb, '{{> loop}}')({})), (err) => {
        assert.equal(err.code, 'PARTIAL_DEPTH_EXCEEDED');
        assert.match(err.message, /more than 1024 levels deep at "loop"/);
        return true;
      });
    });

    it('fails a partial that includes itself through an async helper that renders its block before awaiting', async () => {
      // The block renders on the same stack, which overflows, as with stock Handlebars.
      // The helpers then count as nested, so a cap reports that instead.
      for (const [maxAsyncDepth, expected] of [
        [1, { code: nativeEngine.DEPTH_CODE }],
        [0, RangeError],
      ]) {
        const hb = setup(maxAsyncDepth);
        hb.registerPromiseHelper('eager', async function (options) {
          return await options.fn(this);
        });
        hb.registerPartial('loop', 'x{{#eager}}{{> loop}}{{/eager}}');
        await assert.rejects(Promise.resolve(compile(hb, '{{> loop}}')({})), expected);
      }
    });

    it('renders nested partials without async helpers synchronously, like stock Handlebars', () => {
      const node = '[{{#if next}}{{> node next}}{{/if}}]';
      let chain = {};
      // Not as deep as stock Handlebars can go: native templates use more stack per
      // level (README).
      for (let i = 1; i < 200; i++) chain = { next: chain };
      const stock = Handlebars.create();
      stock.registerPartial('node', node);
      const hb = setup(0);
      hb.registerPartial('node', node);
      const expected = stock.compile('{{> node this}}')(chain);
      assert.equal(expected, '['.repeat(200) + ']'.repeat(200));
      // A string, not a promise.
      assert.equal(compile(hb, '{{> node this}}')(chain), expected);
    });

    it('renders partials nested through async helpers to the limit', async () => {
      const hb = setup(0);
      hb.registerPartial(
        'asyncNode',
        '[{{#if next}}{{#afterAwait}}{{> asyncNode next}}{{/afterAwait}}{{/if}}]',
      );
      let chain = {};
      for (let i = 1; i < 1024; i++) chain = { next: chain };
      const expected = '['.repeat(1024) + ']'.repeat(1024);
      assert.equal(await compile(hb, '{{> asyncNode this}}')(chain), expected);
      await assert.rejects(Promise.resolve(compile(hb, '{{> asyncNode this}}')({ next: chain })), {
        code: 'PARTIAL_DEPTH_EXCEEDED',
      });
    });

    it('counts the partials of a render a helper starts from zero', async () => {
      const hb = setup(0);
      hb.registerPartial('syncNode', '{{#if next}}{{> syncNode next}}{{else}}{{nested}}{{/if}}');
      hb.registerPartial(
        'asyncNode',
        '[{{#if next}}{{#afterAwait}}{{> asyncNode next}}{{/afterAwait}}{{/if}}]',
      );
      const chain = (length) => {
        let node = {};
        for (let i = 1; i < length; i++) node = { next: node };
        return node;
      };
      // Rendered inside 300 partials of the outer render, which it doesn't join.
      hb.registerPromiseHelper('nested', () => compile(hb, '{{> asyncNode this}}')(chain(800)));
      const expected = '['.repeat(800) + ']'.repeat(800);
      assert.equal(await compile(hb, '{{> syncNode this}}')(chain(300)), expected);
    });

    it('keeps both depth limits whatever @data the caller passes', async () => {
      const capped = setup(1);
      const nested = '{{#afterAwait}}{{#afterAwait}}x{{/afterAwait}}{{/afterAwait}}';
      const data = { _asyncDepth: -10, _partialDepth: -1000 };
      await assert.rejects(Promise.resolve(compile(capped, nested)({}, { data })), {
        code: nativeEngine.DEPTH_CODE,
      });
      const uncapped = setup(0);
      uncapped.registerPartial('loop', '{{#afterAwait}}x{{> loop}}{{/afterAwait}}');
      await assert.rejects(Promise.resolve(compile(uncapped, '{{> loop}}')({}, { data })), {
        code: 'PARTIAL_DEPTH_EXCEEDED',
      });
    });

    it('counts async depth through frames that each and partials create', async () => {
      // Three levels: the outer helper, then two inside a partial inside each.
      const render = (maxAsyncDepth) => {
        const hb = setup(maxAsyncDepth);
        hb.registerPartial(
          'inner',
          '{{#afterAwait}}{{#afterAwait}}x{{/afterAwait}}{{/afterAwait}}',
        );
        const source = '{{#afterAwait}}{{#each items}}{{> inner}}{{/each}}{{/afterAwait}}';
        return Promise.resolve(compile(hb, source)({ items: [1] }));
      };
      await assert.rejects(render(2), { code: nativeEngine.DEPTH_CODE });
      assert.equal(await render(3), 'x');
    });

    it('keeps both depth limits for templates compiled with data: false', async () => {
      const noData = (hb, source) => hb.handlebars.compile(source, { data: false });

      const capped = setup(2);
      const nested =
        '{{#afterAwait}}{{#afterAwait}}{{#afterAwait}}x{{/afterAwait}}{{/afterAwait}}{{/afterAwait}}';
      await assert.rejects(Promise.resolve(noData(capped, nested)({})), {
        code: nativeEngine.DEPTH_CODE,
      });

      const uncapped = setup(0);
      uncapped.handlebars.registerPartial(
        'loop',
        noData(uncapped, '{{#afterAwait}}x{{> loop}}{{/afterAwait}}'),
      );
      await assert.rejects(Promise.resolve(noData(uncapped, '{{> loop}}')({})), {
        code: 'PARTIAL_DEPTH_EXCEEDED',
      });
    });

    it('reports the error through the render callback', (done) => {
      const hb = setup(0);
      // Through an async partial context, which the async helper cap doesn't count.
      hb.registerPromiseHelper(
        'immediate',
        (value) => new Promise((resolve) => setImmediate(resolve, value)),
      );
      hb.registerPartial('loop', 'x{{> loop (immediate this)}}');
      render(hb, 'loop.hbs', {}, (err) => {
        assert.equal(err && err.code, 'PARTIAL_DEPTH_EXCEEDED');
        done();
      });
    });
  });

  describe('each', () => {
    it('gives async helpers the @data of their own item', async () => {
      const hb = create();
      // Keeps a reference to the frame before awaiting.
      hb.registerPromiseHelper('asyncIndex', async (options) => {
        const { data } = options;
        await delay(1);
        return `${data.index}${data.first ? 'f' : ''}${data.last ? 'l' : ''}`;
      });
      // Returns a promise without being an async function, reading the frame later.
      hb.registerPromiseHelper('laterKey', (options) => delay(1).then(() => options.data.key));
      const source = '{{#each items}}{{asyncIndex}}:{{laterKey}};{{/each}}';
      assert.equal(await compile(hb, source)({ items: { a: 1, b: 2, c: 3 } }), '0f:a;1:b;2l:c;');
    });

    describe('compared with the built-in each', () => {
      // Renders `items` with stock Handlebars and with native mode, recording how
      // `each` reads it: arrays and plain objects go through a Proxy that logs property
      // reads, `in` checks and key listings, and iterators log their calls. Output,
      // errors and the log must match. `step` runs in the block for every item and may
      // change `items`.
      const source =
        '{{#each items}}{{@key}}.{{@index}}{{#if @first}}F{{/if}}{{#if @last}}L{{/if}}' +
        '={{value this}}{{step @index}};{{else}}E{{/each}}';

      function iterable(log, values, extra = {}) {
        return {
          [Symbol.iterator]() {
            log.push('iterator');
            let i = 0;
            return {
              next() {
                log.push(`next ${i}`);
                return i < values.length ? { value: values[i++], done: false } : { done: true };
              },
              get return() {
                log.push('get return');
                return extra.return;
              },
            };
          },
        };
      }

      function* generator(log) {
        try {
          yield 'a';
          yield 'b';
          yield 'c';
        } finally {
          log.push('closed');
        }
      }

      const boom = (at) => (items, index) => {
        if (index === at) throw new Error('boom');
      };

      // [name, (log) => items, step]
      const cases = [
        ['an empty array', () => []],
        ['an array', () => ['a', 'b', 'c']],
        ['a sparse array', () => Object.assign([], { 0: 'a', 2: 'c' })],
        ['an array of holes', () => Object.assign([], { length: 2 })],
        ['an array with its own forEach', () => Object.assign(['a', 'b'], { forEach: null })],
        ['an array with extra properties', () => Object.assign(['a'], { x: 'b' })],
        ['a frozen array', () => Object.freeze(['a', 'b'])],
        ['an Array subclass', () => class extends Array {}.from(['a', 'b'])],
        ['an array a block appends to', () => ['a', 'b'], (items, i) => i === 0 && items.push('z')],
        [
          'an array a block shortens',
          () => ['a', 'b', 'c'],
          (items, i) => i === 0 && (items.length = 1),
        ],
        ['an array a block empties', () => ['a'], (items) => (items.length = 0)],
        [
          'an array a block deletes from',
          () => ['a', 'b', 'c'],
          (items, i) => i === 0 && delete items[1],
        ],
        ['an array whose block throws', () => ['a', 'b'], boom(1)],
        ['an empty object', () => ({})],
        ['an object', () => ({ x: 'a', y: 'b' })],
        ['an object with numeric keys', () => ({ b: 'b', 1: 'x', 0: 'y' })],
        [
          'an object with getters',
          (log) => ({
            get x() {
              log.push('getter x');
              return 'a';
            },
            y: 'b',
          }),
        ],
        [
          'an object a block deletes from',
          () => ({ x: 'a', y: 'b', z: 'c' }),
          (items, i) => i === 0 && delete items.z,
        ],
        ['an object a block adds to', () => ({ x: 'a' }), (items) => (items.y = 'b')],
        [
          'an object with inherited keys',
          () => Object.assign(Object.create({ inherited: 'i' }), { x: 'a' }),
        ],
        ['a null-prototype object', () => Object.assign(Object.create(null), { x: 'a' })],
        ['an array-like object', () => ({ length: 1, 0: 'a' })],
        ['a Map', () => new Map([['k', 'v']])],
        ['a Set', () => new Set(['a', 'b'])],
        ['an empty Set', () => new Set()],
        ['a typed array', () => new Uint8Array([1, 2])],
        ['a generator', (log) => generator(log)],
        ['a generator whose block throws', (log) => generator(log), boom(1)],
        ['an iterable', (log) => iterable(log, ['a', 'b'])],
        ['an empty iterable', (log) => iterable(log, [])],
        [
          'an iterable whose block throws',
          (log) => iterable(log, ['a', 'b', 'c'], { return: () => log.push('return') }),
          boom(0),
        ],
        [
          'an iterable whose return throws',
          (log) =>
            iterable(log, ['a', 'b'], {
              return() {
                throw new Error('return');
              },
            }),
          boom(0),
        ],
        ['an object with a non-function iterator', () => ({ [Symbol.iterator]: 1 })],
        ['a function', () => () => ['a', 'b']],
        ['a string', () => 'ab'],
        ['zero', () => 0],
        ['a number', () => 1],
        ['true', () => true],
        ['null', () => null],
        ['undefined', () => undefined],
      ];

      const logged = (log, target) =>
        new Proxy(target, {
          get: (t, key, receiver) => {
            log.push(`get ${String(key)}`);
            return Reflect.get(t, key, receiver);
          },
          has: (t, key) => {
            log.push(`has ${String(key)}`);
            return Reflect.has(t, key);
          },
          ownKeys: (t) => {
            log.push('ownKeys');
            return Reflect.ownKeys(t);
          },
          getOwnPropertyDescriptor: (t, key) => {
            log.push(`descriptor ${String(key)}`);
            return Reflect.getOwnPropertyDescriptor(t, key);
          },
        });

      async function run(env, make, step, value) {
        const log = [];
        const target = make(log);
        const isObject = target !== null && typeof target === 'object';
        const proto = isObject && Object.getPrototypeOf(target);
        const proxied =
          isObject && (Array.isArray(target) || proto === Object.prototype || proto === null)
            ? logged(log, target)
            : target;
        registerAsync(env, 'value', value);
        env.registerHelper('step', (index) => {
          if (step) step(target, index);
          return '';
        });
        let out;
        try {
          out = await env.compile(source)({ items: proxied });
        } catch (err) {
          out = `throws ${err.message}`;
        }
        return { out, log };
      }

      const identity = (value) => value;
      for (const [name, make, step] of cases) {
        it(`renders ${name} the same`, async () => {
          const expected = await run(Handlebars.create(), make, step, identity);
          assert.deepEqual(await run(create().handlebars, make, step, identity), expected);
          // With async content in every item.
          assert.deepEqual(
            await run(create().handlebars, make, step, (value) => delay(1, value)),
            expected,
          );
        });
      }

      it('renders with trackIds the same', () => {
        const source = '{{#each rows as |row i|}}{{#with row.name}}{{this}}{{/with}}{{i}}{{/each}}';
        const context = { rows: [{ name: 'a' }, { name: 'b' }] };
        const expected = Handlebars.create().compile(source, { trackIds: true })(context);
        const actual = create().handlebars.compile(source, { trackIds: true })(context);
        assert.equal(actual, expected);
      });
    });

    it('needs an argument, like the built-in each', () => {
      assert.throws(() => compile(create(), '{{#each}}x{{/each}}')({}), {
        message: 'Must pass iterator to #each',
      });
    });

    it('advances an iterator as items render, like the built-in each', () => {
      // The block changes what the generator yields next.
      const run = (env) => {
        const state = { next: 'c' };
        env.registerHelper('swap', () => {
          state.next = 'd';
        });
        function* items() {
          yield 'a';
          yield 'b';
          yield state.next;
        }
        return env.compile('{{#each items}}{{this}}{{#if @first}}{{swap}}{{/if}}{{/each}}')({
          items: items(),
        });
      };
      const expected = run(Handlebars.create());
      assert.equal(run(create().handlebars), expected);
    });
  });

  describe('values that are not from helpers', () => {
    // A value with a `then` method that never settles, one that does, and one whose
    // `then` getter throws.
    // oxlint-disable-next-line unicorn/no-thenable
    const stuck = { then() {}, toString: () => 'T' };
    // oxlint-disable-next-line unicorn/no-thenable
    const settles = { then: (resolve) => resolve('RESOLVED'), toString: () => 'S' };
    const throwing = {
      // oxlint-disable-next-line unicorn/no-thenable
      get then() {
        throw new Error('then was read');
      },
      toString: () => 'G',
    };

    it('passes them to helpers and partials unchanged when another input is pending', async () => {
      const hb = create();
      hb.registerHelper('describe', (value) => (value === stuck ? 'same' : 'changed'));
      hb.handlebars.registerPartial('ctx', '{{describe this}}');
      const source = '{{describe model (later 1)}}|{{> (later "ctx") model}}';
      assert.equal(await compile(hb, source)({ model: stuck }), 'same|same');
    });

    it('renders context values with a then method like stock Handlebars', () => {
      const source =
        '{{x}}|{{{x}}}|{{#if x}}y{{/if}}|{{kind x}}|{{kind k=x}}|{{> p x}}|{{#with x}}{{this}}{{/with}}' +
        '|{{#each (list x)}}{{this}}{{/each}}';
      const run = (env, x) => {
        env.registerHelper('kind', (value) => typeof value);
        env.registerHelper('list', (value) => [value, value]);
        env.registerPartial('p', '<{{this}}>');
        return env.compile(source)({ x });
      };
      for (const x of [stuck, settles, throwing]) {
        // Strings, not promises.
        assert.equal(run(create().handlebars, x), run(Handlebars.create(), x));
      }
      // A helper's result is waited for if it has a `then` method, but not if reading
      // `then` throws.
      const lookup = (env) => env.compile('{{lookup . "x"}}')({ x: throwing });
      assert.equal(lookup(create().handlebars), lookup(Handlebars.create()));
    });

    it('converts output values like stock Handlebars', async () => {
      // `buffer += value` prefers valueOf.
      const value = { valueOf: () => 1, toString: () => 'S' };
      const source = '{{{v}}}|{{v}}|{{#block}}{{{v}}}{{/block}}';
      const run = (env, v) => {
        registerAsync(env, 'v', v);
        env.registerHelper('block', (options) => options.fn());
        return env.compile(source)({});
      };
      const expected = run(Handlebars.create(), () => value);
      assert.equal(expected, '1|1|1');
      assert.equal(await run(create().handlebars, () => delay(1, value)), expected);
    });
  });

  describe('when a render fails', () => {
    it('fails as soon as a block that a helper resolved to fails, without waiting for the rest', async () => {
      const hb = create();
      hb.registerPromiseHelper('wrap', async function (options) {
        await delay(1);
        return new hb.SafeString(options.fn(this));
      });
      hb.registerPromiseHelper('fail', async () => {
        await delay(1);
        throw new Error('boom');
      });
      // Released only once the render has failed, so a render that waits for it would
      // time out.
      let open;
      const gate = new Promise((resolve) => (open = resolve));
      let aborted = false;
      hb.registerPromiseHelper('slow', (options) => {
        options.signal.addEventListener('abort', () => (aborted = true));
        return gate;
      });
      try {
        await assert.rejects(
          Promise.resolve(compile(hb, '{{#wrap}}{{fail}}{{/wrap}}{{slow}}')({})),
          /boom/,
        );
        assert.ok(aborted);
      } finally {
        open('s');
      }
    });

    it('fails as soon as output fails to convert, without waiting for the rest', async () => {
      const hb = create();
      // A value that throws when converted.
      const bad = {
        toString() {
          throw new Error('boom');
        },
      };
      hb.registerHelper('joined', function (options) {
        return hb.joinOutput([options.fn(this), options.inverse(this)]);
      });
      // A SafeString of pending block output, and an escaped value whose toHTML returns
      // something that throws when converted.
      class BadSafeString extends hb.handlebars.SafeString {
        toString() {
          throw new Error('boom');
        }
      }
      hb.registerHelper('badSafe', function (options) {
        return new BadSafeString(options.fn(this));
      });
      const badHTML = { toHTML: () => bad };
      let open;
      const gate = new Promise((resolve) => (open = resolve));
      let aborted = false;
      hb.registerPromiseHelper('slow', (options) => {
        options.signal.addEventListener('abort', () => (aborted = true));
        return gate;
      });
      try {
        // An async helper's value, converted once it resolves while slow still waits.
        for (const source of [
          '{{#joined}}{{later bad}}{{else}}{{slow}}{{/joined}}',
          '{{#joined}}{{slow}}{{else}}{{{later bad}}}{{/joined}}',
          '{{slow}}{{#joined}}{{later bad}}{{/joined}}',
          // Not escaped, in the same template as slow.
          '{{{later bad}}}{{slow}}',
          '{{slow}}{{#joined}}{{{later bad}}}{{slow}}{{/joined}}',
          '{{#badSafe}}{{later "x"}}{{/badSafe}}{{slow}}',
          '{{slow}}{{#badSafe}}{{later "x"}}{{/badSafe}}',
          '{{later badHTML}}{{slow}}',
        ]) {
          aborted = false;
          const render = compile(hb, source)({ bad, badHTML });
          await assert.rejects(Promise.resolve(render), /boom/, source);
          assert.ok(aborted, source);
        }
      } finally {
        open('s');
      }
    });

    it('converts the parts joinOutput joins that are not pending straight away', async () => {
      const hb = create();
      const bad = {
        toString() {
          throw new Error('boom');
        },
      };
      let aborted = false;
      hb.registerPromiseHelper('slow', (options) => {
        options.signal.addEventListener('abort', () => (aborted = true));
        return new Promise(() => {});
      });
      // Between pending parts, the last of which only settles once the render fails.
      hb.registerHelper('joined', function (options) {
        return hb.joinOutput([options.fn(this), bad, options.inverse(this)]);
      });
      assert.throws(
        () => compile(hb, '{{#joined}}{{later "f"}}{{else}}{{slow}}{{/joined}}')({}),
        /boom/,
      );
      assert.ok(aborted);
      // Strings next to each other are joined, pending output keeps its place.
      const output = compile(hb, '{{later "a"}}')({}).output;
      assert.equal(await hb.joinOutput(['<', output, null, 1, '', output, '>']), '<a1a>');
    });

    it('settles output nested deeper than the stack', async () => {
      const hb = create();
      let output = compile(hb, '{{later "x"}}')({}).output;
      for (let i = 0; i < 20000; i++) output = hb.joinOutput(['', new hb.SafeString(output)]);
      assert.equal(await output, 'x');
    });

    // Output used twice at every level: 2^40 uses of the innermost output, which is
    // tracked once rather than once per use. It is empty, as e.g. contentFor's is.
    for (const fails of [false, true]) {
      it(`settles shared output once per node${fails ? ', when it fails' : ''}`, async () => {
        const hb = create();
        let calls = 0;
        hb.registerPromiseHelper('leaf', async () => {
          calls++;
          await delay(1);
          if (fails) throw new Error('boom');
          return '';
        });
        hb.registerHelper('repeat', function (options) {
          const out = options.fn(this);
          return hb.joinOutput([out, out]);
        });
        const levels = 40;
        const source = '{{#repeat}}'.repeat(levels) + '{{leaf}}' + '{{/repeat}}'.repeat(levels);
        const render = compile(hb, source)({});
        if (fails) await assert.rejects(render, /boom/);
        else assert.equal(await render, '');
        assert.equal(calls, 1);
      });
    }

    function setup() {
      const hb = create();
      const calls = [];
      hb.registerPromiseHelper('fail', async () => {
        await delay(1);
        throw new Error('boom');
      });
      hb.registerPromiseHelper('slow', (value) => delay(10, value));
      hb.registerHelper('record', (value) => {
        calls.push(value);
        return '';
      });
      hb.registerPromiseHelper('afterAwait', async function (options) {
        await delay(10);
        return options.fn(this);
      });
      hb.registerPromiseHelper('kept', async function ({ fn }) {
        await delay(10);
        return fn(this);
      });
      hb.registerPartial('p', '{{record "partial"}}');
      return { hb, calls };
    }

    it('starts no further work', async () => {
      const { hb, calls } = setup();
      const source =
        '{{fail}}{{record (slow "argument")}}{{record x=(slow "hash")}}' +
        '{{#afterAwait}}{{record "block"}}{{> p}}{{/afterAwait}}' +
        '{{#kept}}{{record "kept block"}}{{/kept}}{{> p (slow 1)}}';
      await assert.rejects(Promise.resolve(compile(hb, source)({})), /boom/);
      await delay(30);
      assert.deepEqual(calls, []);
    });

    it('aborts the signal helpers get, with the error', async () => {
      const { hb } = setup();
      const signals = [];
      hb.registerPromiseHelper('signal', (options) => {
        signals.push(options.signal);
        return '';
      });
      const template = compile(hb, '{{signal}}{{#afterAwait}}{{signal}}{{/afterAwait}}{{fail}}');
      await assert.rejects(Promise.resolve(template({})), (err) => {
        assert.equal(signals.length, 1);
        assert.ok(signals[0] instanceof AbortSignal);
        assert.ok(signals[0].aborted);
        assert.equal(signals[0].reason, err);
        return true;
      });
    });

    it('aborts the signal when the render throws synchronously', async () => {
      const { hb } = setup();
      let signal;
      hb.registerPromiseHelper('started', (options) => {
        signal = options.signal;
        return delay(10, 'x');
      });
      hb.registerHelper('throws', () => {
        throw new Error('sync boom');
      });
      assert.throws(
        () => compile(hb, '{{started}}{{throws}}')({}),
        (err) => {
          assert.ok(signal.aborted);
          assert.equal(signal.reason, err);
          return /sync boom/.test(err.message);
        },
      );
    });

    it('gives helpers one signal per render, shared with its partials', async () => {
      const { hb } = setup();
      const signals = [];
      hb.registerPromiseHelper('signal', (options) => {
        signals.push(options.signal);
        return '';
      });
      hb.registerPartial('signalPartial', '{{signal}}');
      // A template a helper renders with options.data joins the render.
      hb.registerHelper('nested', (options) =>
        hb.handlebars.compile('{{signal}}')({}, { data: options.data }),
      );
      const template = compile(
        hb,
        '{{signal}}{{> signalPartial}}{{#afterAwait}}{{signal}}{{/afterAwait}}{{nested}}',
      );
      await template({});
      assert.equal(signals.length, 4);
      assert.ok(signals.every((signal) => signal === signals[0]));
      assert.equal(signals[0].aborted, false);
      await template({});
      assert.notEqual(signals[4], signals[0]);
    });

    it('shares the signal with templates given @data by helpers that run later', async () => {
      for (const maxAsyncDepth of [0, 8]) {
        const { hb } = setup();
        hb.express4({ viewsDir: dirname, maxAsyncDepth });
        const signals = [];
        hb.registerPromiseHelper('signal', (options) => {
          signals.push(options.signal);
          return '';
        });
        const joined = compile(hb, '{{signal}}');
        hb.registerPromiseHelper('failLater', async () => {
          await delay(50);
          throw new Error('boom');
        });
        hb.registerHelper('nested', (...args) => joined({}, { data: args.pop().data }));
        hb.registerPartial('nestedPartial', '{{nested}}');
        // A helper that waits for its argument, one in a block an async helper renders
        // later, one in an each item inside such a block, one in a block whose
        // condition is async, and one in a partial with an async context.
        const source =
          '{{signal}}{{nested (slow 1)}}{{#afterAwait}}{{nested}}' +
          '{{#each items}}{{nested}}{{/each}}{{/afterAwait}}' +
          '{{#if (slow 1)}}{{nested}}{{/if}}{{> nestedPartial (slow 1)}}{{failLater}}';
        await assert.rejects(Promise.resolve(compile(hb, source)({ items: [1] })), /boom/);
        assert.equal(signals.length, 6, `maxAsyncDepth ${maxAsyncDepth}`);
        assert.ok(signals.every((signal) => signal === signals[0] && signal.aborted));
      }
    });

    it('does not fail a separate render that a helper starts', async () => {
      const { hb } = setup();
      const other = compile(hb, '{{#if (slow 1)}}{{slow "other-ok"}}{{/if}}');
      let side;
      hb.registerHelper('warm', () => {
        side = other({});
        return '';
      });
      await assert.rejects(Promise.resolve(compile(hb, '{{warm}}{{fail}}')({})), /boom/);
      assert.equal(await side, 'other-ok');
    });

    it("shares the signal with a template of another instance given the render's @data", async () => {
      const { hb } = setup();
      const other = create();
      const signals = [];
      other.registerPromiseHelper('signal', (options) => {
        signals.push(options.signal);
        return '';
      });
      const joined = compile(other, '{{signal}}');
      hb.registerHelper('nested', (options) => {
        joined({}, { data: options.data });
        joined({});
        return '';
      });
      await assert.rejects(Promise.resolve(compile(hb, '{{nested}}{{fail}}')({})), /boom/);
      assert.equal(signals.length, 2);
      assert.equal(signals[0].aborted, true);
      assert.equal(signals[1].aborted, false);
    });

    it('keeps the helpers and signal of abandoned work when the template is rendered again', async () => {
      const { hb } = setup();
      const calls = [];
      const blocks = [];
      let open;
      const gate = new Promise((resolve) => (open = resolve));
      // The block waits for the gate, so the fallback wins and both renders finish
      // before either block runs.
      hb.registerPromiseHelper('race', function (options) {
        const block = gate.then(() => options.fn(this));
        blocks.push(block);
        return Promise.race([block, 'fallback']);
      });
      hb.registerPromiseHelper('reject', () => Promise.reject(new Error('boom')));
      const template = compile(hb, '{{#race}}{{who}}{{/race}}{{#if f}}{{reject}}{{/if}}');
      const withWho = (name) => ({
        helpers: {
          who: nativeEngine.install(hb.handlebars).asyncHelper((options) => {
            calls.push([name, options.signal.aborted]);
            return name;
          }),
        },
      });
      assert.equal(await template({}, withWho('first')), 'fallback');
      // The second render fails before its own block runs, so only the first one's does.
      await assert.rejects(Promise.resolve(template({ f: true }, withWho('second'))), /boom/);
      open();
      await Promise.allSettled(blocks);
      assert.deepEqual(calls, [['first', false]]);
    });

    // [where the discarded work waits, how the template registers it]
    [
      ['in a block', () => {}],
      [
        'in a template partial',
        (hb) => hb.registerPartial('fn', '{{#if (wait)}}{{> @partial-block}}{{/if}}'),
      ],
    ].forEach(([where, register], i) => {
      it(`keeps the helpers of work a helper discards ${where} when the template is rendered again`, async () => {
        const hb = create();
        const calls = [];
        const blocks = [];
        let open;
        const gate = new Promise((resolve) => (open = resolve));
        hb.registerPromiseHelper('wait', () => gate.then(() => true));
        // Starts its block, then returns a string without waiting for it.
        hb.registerHelper('discard', function (options) {
          blocks.push(options.fn(this));
          return 'done';
        });
        register(hb, gate);
        const inner = i === 0 ? '{{#if (wait)}}{{who}}{{/if}}' : '{{#> fn}}{{who}}{{/fn}}';
        const template = compile(hb, `{{#discard}}${inner}{{/discard}}`);
        const withWho = (name) => ({
          helpers: {
            who: () => {
              calls.push(name);
              return name;
            },
          },
        });
        assert.equal(template({}, withWho('first')), 'done');
        assert.equal(template({}, withWho('second')), 'done');
        open();
        assert.deepEqual(await Promise.all(blocks), ['first', 'second']);
        assert.deepEqual(calls, ['first', 'second']);
      });
    });

    it('keeps the helpers of resumed work when it renders the template again', async () => {
      const hb = create();
      let open;
      const gate = new Promise((resolve) => (open = resolve));
      hb.registerPromiseHelper('wait', () => gate.then(() => true));
      // #with renders its block with the helpers on the container, after the nested
      // render has run.
      const template = compile(hb, '{{#if (wait)}}{{nest}}{{#with this}}{{who}}{{/with}}{{/if}}');
      let nested;
      const outer = template(
        {},
        {
          helpers: {
            who: () => 'outer',
            nest: () => {
              nested = template({}, { helpers: { who: () => 'inner', nest: () => '' } });
              return '';
            },
          },
        },
      );
      open();
      assert.equal(await outer, 'outer');
      assert.equal(await nested, 'inner');
    });

    it('keeps the prototype access settings of each render for work that runs later', async () => {
      const hb = create();
      let open;
      const gate = new Promise((resolve) => (open = resolve));
      hb.registerPromiseHelper('wait', () => gate.then(() => true));
      const template = compile(hb, '{{#if (wait)}}[{{obj.inherited}}]{{/if}}');
      const obj = Object.create({ inherited: 'x' });
      const denied = template({ obj });
      const allowed = template({ obj }, { allowedProtoProperties: { inherited: true } });
      open();
      assert.equal(await allowed, '[x]');
      assert.equal(await denied, '[]');
    });

    [
      ['an async helper', '[{{inherited obj}}]'],
      // A partial gets its helpers from the template that renders it, and they look
      // properties up through that template's container.
      ['an async helper in a partial', '[{{> inheritedPartial}}]'],
    ].forEach(([what, source]) => {
      it(`keeps the prototype access settings of each render for ${what}`, async () => {
        const hb = create();
        let open;
        const gate = new Promise((resolve) => (open = resolve));
        hb.registerPromiseHelper('inherited', async (obj, options) => {
          await gate;
          return options.lookupProperty(obj, 'inherited');
        });
        hb.handlebars.registerPartial('inheritedPartial', '{{inherited obj}}');
        const template = compile(hb, source);
        const obj = Object.create({ inherited: 'x' });
        const denied = template({ obj }, { allowedProtoProperties: { inherited: false } });
        const allowed = template({ obj }, { allowedProtoProperties: { inherited: true } });
        open();
        assert.equal(await denied, '[]');
        assert.equal(await allowed, '[x]');
      });
    });

    it('gives a render its own signal when it reuses @data from a failed render', async () => {
      const { hb, calls } = setup();
      let saved;
      hb.registerHelper('save', (options) => {
        saved = options.data;
        return '';
      });
      await assert.rejects(Promise.resolve(compile(hb, '{{save}}{{fail}}')({})), /boom/);
      let signal;
      hb.registerPromiseHelper('signal', (options) => {
        signal = options.signal;
        return '';
      });
      const template = compile(hb, '{{signal}}{{record (slow "argument")}}');
      await template({}, { data: saved });
      assert.equal(signal.aborted, false);
      assert.deepEqual(calls, ['argument']);
    });

    it("aborts a template a helper renders with the render's @data after its own await", async () => {
      const { hb, calls } = setup();
      let signal;
      hb.registerPromiseHelper('signal', (options) => {
        signal = options.signal;
        return '';
      });
      // The render fails while the nested template waits for its argument.
      hb.registerPromiseHelper('failLater', async () => {
        await delay(15);
        throw new Error('boom');
      });
      hb.registerPromiseHelper('slower', (value) => delay(30, value));
      const inner = compile(hb, '{{signal}}{{record (slower "nested")}}');
      hb.registerPromiseHelper('nest', async (options) => {
        await delay(5);
        return inner({}, { data: options.data });
      });
      await assert.rejects(Promise.resolve(compile(hb, '{{nest}}{{failLater}}')({})), /boom/);
      await delay(40);
      assert.equal(signal.aborted, true);
      assert.deepEqual(calls, []);
    });

    it('shares the signal with templates a helper renders when @data from a finished render is reused', async () => {
      const { hb } = setup();
      let saved;
      hb.registerPromiseHelper('save', async (options) => {
        saved = options.data;
        await delay(1);
      });
      await compile(hb, '{{save}}')({});
      const signals = [];
      hb.registerPromiseHelper('signal', (options) => {
        signals.push(options.signal);
        return '';
      });
      const inner = compile(hb, '{{signal}}');
      hb.registerHelper('nest', (options) => inner({}, { data: options.data }));
      await compile(hb, '{{signal}}{{nest}}')({}, { data: saved });
      assert.equal(signals.length, 2);
      assert.equal(signals[0], signals[1]);
    });

    it("passes the caller's @data to the template as stock Handlebars does", () => {
      const run = (env) => {
        env.registerHelper('write', (options) => {
          options.data.written = true;
          return Object.keys(options.data).sort().join(',');
        });
        const data = { root: {}, foo: 'a' };
        const out = env.compile('{{write}}|{{@_parent.foo}}|{{@foo}}')({}, { data });
        return [out, data.written];
      };
      const stock = run(Handlebars.create());
      const native = run(create().handlebars);
      assert.deepEqual(native, stock);
      assert.deepEqual(stock, ['foo,root,written||a', true]);
      // Without root, Handlebars wraps the caller's data in a frame of its own.
      const withoutRoot = (env) =>
        env.compile('{{@_parent.foo}}|{{@foo}}')({}, { data: { foo: 'b' } });
      assert.equal(withoutRoot(create().handlebars), withoutRoot(Handlebars.create()));
    });

    it('does not abort when a block helper catches the error', async () => {
      const { hb } = setup();
      let signal;
      hb.registerPromiseHelper('attempt', async function (options) {
        signal = options.signal;
        try {
          return await options.fn(this);
        } catch {
          return 'fallback';
        }
      });
      const source = '{{#attempt}}{{fail}}{{/attempt}}|{{later "after"}}';
      assert.equal(await compile(hb, source)({}), 'fallback|after');
      assert.equal(signal.aborted, false);
    });
  });

  describe('helpers that keep options.fn before awaiting', () => {
    // Takes options.fn before its first await, as a destructuring helper does.
    function registerKept(hb) {
      hb.registerPromiseHelper('kept', async function ({ fn }) {
        await delay(1);
        return fn(this);
      });
    }

    it('gets a copy of @data', async () => {
      const hb = create();
      registerKept(hb);
      registerLoop(hb);
      const source = '{{#loop items}}{{#kept}}{{@index}}{{/kept}}{{/loop}}';
      assert.equal(await compile(hb, source)({ items: [1, 2, 3] }), '012');
    });

    // Reuses one frame across iterations, like Handlebars' own each.
    function registerLoop(hb) {
      hb.registerHelper('loop', (items, options) => {
        const data = hb.handlebars.createFrame(options.data);
        return hb.joinOutput(
          items.map((item, i) => {
            data.index = i;
            return options.fn(item, { data });
          }),
        );
      });
    }

    it('gets a copy of @data when it keeps options.data before awaiting', async () => {
      const hb = create();
      registerLoop(hb);
      hb.registerPromiseHelper('kept', async function ({ data }) {
        await delay(1);
        return `${data._parent.index}.${data.index}`;
      });
      const source = '{{#loop outer}}{{#loop ../inner}}{{kept}} {{/loop}}{{/loop}}';
      const output = await compile(hb, source)({ outer: [1, 2], inner: [1, 2] });
      assert.equal(output, '0.0 0.1 1.0 1.1 ');
    });

    it('keeps what a sync helper writes to @data, but not what an async helper writes to its copy', async () => {
      const hb = create();
      hb.registerHelper('set', (name, value, options) => {
        options.data[name] = value;
      });
      hb.registerPromiseHelper('setLater', async (name, value, options) => {
        options.data[name] = value;
        await delay(1);
        options.data[name] = 'late';
      });
      hb.registerHelper('unset', (name, options) => {
        delete options.data[name];
      });
      const source = '{{set "a" 1}}{{setLater "b" 2}}{{@a}}{{@b}}{{unset "a"}}[{{@a}}]';
      assert.equal(await compile(hb, source)({}), '1[]');
    });

    it('shares @data writes between a helper and the blocks it renders before returning, as stock Handlebars does', async () => {
      const stock = Handlebars.create();
      const hb = create();
      for (const env of [stock, hb]) {
        env.registerHelper('set', (name, value, options) => {
          options.data[name] = value;
        });
        env.registerHelper('unset', (name, options) => {
          delete options.data[name];
        });
        env.registerHelper('setThenRender', function (options) {
          options.data.x = 'Y';
          return options.fn(this);
        });
        env.registerHelper('renderThenRead', function (options) {
          const output = options.fn(this);
          return `${output}(${options.data.a})`;
        });
        env.registerHelper('fail', () => {
          throw new Error('fail');
        });
        env.registerHelper('recover', function (options) {
          try {
            return options.fn(this);
          } catch {
            return options.inverse(this);
          }
        });
      }
      for (const source of [
        '{{#if true}}{{set "a" "X"}}{{@a}}{{/if}}[{{@a}}]',
        '{{set "a" "X"}}{{#if true}}{{unset "a"}}[{{@a}}]{{/if}}[{{@a}}]',
        '{{#setThenRender}}{{@x}}{{/setThenRender}}[{{@x}}]',
        '{{#renderThenRead}}{{set "a" "X"}}{{/renderThenRead}}',
        '{{#if true}}{{#if true}}{{set "a" "X"}}{{/if}}{{@a}}{{/if}}[{{@a}}]',
        // Writes made before a block threw are kept for the helper that catches it.
        '{{#recover}}{{#if true}}{{set "a" "X"}}{{fail}}{{/if}}{{else}}{{@a}}{{/recover}}[{{@a}}]',
        '{{#recover}}{{set "a" "X"}}{{fail}}{{else}}{{@a}}{{/recover}}[{{@a}}]',
      ]) {
        assert.equal(await compile(hb, source)({}), stock.compile(source)({}), source);
      }
    });

    // Renders `source` with stock Handlebars and native mode and compares the output.
    // `helpers` maps names to `(env, native) => helper`, so native mode can get an
    // async variant of a helper stock Handlebars runs synchronously.
    const sameAsStock = async (source, helpers, { context = {}, data, partials = {} } = {}) => {
      const outputs = [];
      for (const native of [false, true]) {
        const env = native ? create().handlebars : Handlebars.create();
        for (const [name, make] of Object.entries(helpers)) {
          const helper = make(env, native);
          if (helper.constructor.name === 'AsyncFunction') registerAsync(env, name, helper);
          else env.registerHelper(name, helper);
        }
        for (const [name, partial] of Object.entries(partials)) env.registerPartial(name, partial);
        try {
          outputs.push(await env.compile(source)(context, data && { data: data() }));
        } catch (err) {
          outputs.push(`threw ${err.message}`);
        }
      }
      assert.equal(outputs[1], outputs[0], source);
    };
    const setData = () => (name, value, options) => {
      options.data[name] = value;
    };
    const join = (native, parts) => (native ? hbs.joinOutput(parts) : parts.join(''));
    // Native helpers here are async: they await block output to use it as a string.
    const after = (native, output, fn) => (native ? Promise.resolve(output).then(fn) : fn(output));

    it('renders the blocks of an async helper with their own frame, whatever it does with options.data', async () => {
      const replace = (env, native) =>
        async function (...args) {
          const options = args[args.length - 1];
          options.data = env.createFrame(options.data);
          options.data.x = 'R';
          if (native) await delay(1);
          return options.fn(this);
        };
      const unset = (env, native) =>
        async function (options) {
          options.data = undefined;
          if (native) await delay(1);
          return options.fn(this);
        };
      // The same helpers for stock Handlebars, which can't wait for them.
      const sync = (make) => (env, native) => {
        if (native) return make(env, native);
        return function (...args) {
          const options = args[args.length - 1];
          const fn = options.fn;
          let output;
          options.fn = (...a) => (output = fn(...a));
          make(env, false).apply(this, args);
          return output;
        };
      };
      const val = (env, native) => (native ? async () => 1 : () => 1);
      const loop = (env, native) =>
        function (items, options) {
          const frame = env.createFrame(options.data);
          const parts = items.map((item, i) => {
            frame.index = i;
            return options.fn(item, { data: frame });
          });
          return join(native, parts);
        };
      await sameAsStock('{{#h}}[{{@x}}]{{/h}}', { h: sync(replace) });
      await sameAsStock('{{#h (val)}}[{{@x}}]{{/h}}', { h: sync(replace), val });
      await sameAsStock(
        '{{#loop items}}{{#h}}{{@index}}{{/h}}{{/loop}}',
        { loop, h: sync(unset) },
        { context: { items: [1, 2, 3] } },
      );
    });

    it('uses frames a helper passes to its blocks as they are, like stock Handlebars', async () => {
      // Native mode gets the helper with an await between creating the frame and
      // rendering the block with it.
      const withFrame = (makeFrame, render) => (env, native) =>
        native
          ? async function (options) {
              const frame = makeFrame(options);
              await delay(1);
              return render(native, this, options, frame);
            }
          : function (options) {
              return render(native, this, options, makeFrame(options));
            };
      const fresh = withFrame(
        (options) => ({ root: options.data.root }),
        (native, self, options, frame) =>
          after(native, options.fn(self, { data: frame }), (s) => `${s}(${frame.a})`),
      );
      const freshLoop = withFrame(
        (options) => ({ root: options.data.root, a: 0 }),
        (native, self, options, frame) => {
          const parts = [1, 2, 3].map(() => options.fn(self, { data: frame }));
          return after(native, join(native, parts), (s) => `${s}(${frame.a})`);
        },
      );
      const inc = () => (options) => {
        options.data.a += 1;
      };
      const partials = { p: '{{#h}}{{set "a" 1}}{{/h}}', q: '{{#h}}{{inc}}{{@a}}{{/h}}' };
      await sameAsStock('{{> p}}', { h: fresh, set: setData }, { partials });
      await sameAsStock('{{> q}}', { h: freshLoop, inc }, { partials });
    });

    it('gives helpers the frame itself until they return, like stock Handlebars', async () => {
      let saved;
      const helpers = {
        set: setData,
        save: () => (options) => {
          saved = options.data;
        },
        useSaved: () =>
          function (options) {
            return options.fn(this, { data: saved });
          },
        later: () => () => {
          saved.x = 1;
        },
        blk: () =>
          function (options) {
            return options.fn(this);
          },
        del: () => (name, options) => {
          delete options.data[name];
        },
        keys: () => (options) =>
          Object.keys(options.data)
            .filter((key) => key !== 'root')
            .join(','),
        hello: () => () => 'ok',
        setP: () => (name, value, options) => {
          options.data._parent[name] = value;
        },
        define: () => (options) => {
          Object.defineProperty(options.data, 'd', { value: 'D', enumerable: false });
        },
        inherit: () => (options) => {
          Object.setPrototypeOf(options.data, { inherited: 'I' });
        },
        seal: () => (options) => {
          Object.preventExtensions(options.data);
        },
        extensible: () => (options) => String(Object.isExtensible(options.data)),
      };
      const root = {};
      const nonEnumerable = () => {
        const data = { root };
        Object.defineProperty(data, 'foo', { value: 'NE', enumerable: false });
        return data;
      };
      for (const [source, data, context] of [
        ['{{save}}{{#useSaved}}{{set "x" 1}}{{/useSaved}}[{{@x}}]'],
        ['{{save}}{{later}}[{{@x}}]'],
        ['{{#blk}}[{{@foo}}]{{/blk}}', nonEnumerable],
        // A getter is neither replaced by its value nor called when nothing reads it.
        [
          '{{hello}}[{{@site.t}}]',
          () => ({
            root,
            get site() {
              return { t: 'S' };
            },
          }),
        ],
        [
          '{{hello}}',
          () => ({
            root,
            get boom() {
              throw new Error('getter ran');
            },
          }),
        ],
        ['{{#blk}}{{del "a"}}{{set "a" 1}}{{/blk}}{{keys}}', () => ({ root, a: 0, b: 0 })],
        // each updates one frame, like the built-in each.
        [
          '{{#each items}}{{setP "a" @index}}[{{@a}}]{{/each}}',
          () => ({ root, a: 'A' }),
          { items: [1, 2, 3] },
        ],
        ['{{define}}[{{@d}}]{{inherit}}{{seal}}{{extensible}}{{keys}}'],
      ]) {
        await sameAsStock(source, helpers, { data, context });
      }
    });

    it('renders with frozen @data from the caller, also after an async helper awaits', async () => {
      const hb = create();
      hb.registerPromiseHelper('later', async function (options) {
        await delay(1);
        return options.fn(this);
      });
      hb.registerHelper('keys', (options) => Object.keys(options.data).join(','));
      const data = Object.freeze({ root: Object.freeze({}), a: 'A' });
      const source = '{{#later}}{{@a}}|{{keys}}{{/later}}';
      assert.equal(await compile(hb, source)({}, { data }), 'A|root,a');
    });

    it('detaches the _parent a helper kept before awaiting', async () => {
      const hb = create();
      hb.registerPromiseHelper('later', async (options) => {
        const parent = options.data._parent;
        await delay(1);
        parent.z = 'late';
      });
      const caller = { root: {} };
      await compile(hb, '{{later}}')({}, { data: { root: {}, _parent: caller } });
      assert.equal(caller.z, undefined);
    });

    it('counts async helpers in blocks rendered before the helper returned', async () => {
      const render = (maxAsyncDepth, source) => {
        const hb = hbs.create({ asyncHelpers: 'native' });
        hb.express4({ viewsDir: dirname, maxAsyncDepth });
        hb.registerPromiseHelper('eager', async function (options) {
          return await options.fn(this);
        });
        return Promise.resolve(compile(hb, source)({}));
      };
      const two = '{{#eager}}{{#eager}}x{{/eager}}{{/eager}}';
      await assert.rejects(render(1, two), { code: nativeEngine.DEPTH_CODE, depth: 2 });
      assert.equal(await render(2, two), 'x');
      assert.equal(await render(1, '{{#eager}}x{{/eager}}{{#eager}}y{{/eager}}'), 'xy');
      // A helper that only passes its block's output on, such as if, adds no level.
      assert.equal(await render(1, '{{#if 1}}{{#eager}}x{{/eager}}{{/if}}'), 'x');
    });

    it('counts nested async helpers whether they render their blocks before or after awaiting', async () => {
      const render = (maxAsyncDepth, source) => {
        const hb = hbs.create({ asyncHelpers: 'native' });
        hb.express4({ viewsDir: dirname, maxAsyncDepth });
        hb.registerPromiseHelper('eager', async function (options) {
          return await options.fn(this);
        });
        hb.registerPromiseHelper('delayed', async function (options) {
          await Promise.resolve();
          return await options.fn(this);
        });
        hb.registerPromiseHelper('leaf', async () => 'X');
        return Promise.resolve(compile(hb, source)({}));
      };
      for (const [source, depth] of [
        ['{{#eager}}{{#delayed}}{{leaf}}{{/delayed}}{{/eager}}', 3],
        ['{{#delayed}}{{#eager}}{{leaf}}{{/eager}}{{/delayed}}', 3],
        ['{{#eager}}{{#eager}}{{leaf}}{{/eager}}{{/eager}}', 3],
        ['{{#delayed}}{{#delayed}}{{leaf}}{{/delayed}}{{/delayed}}', 3],
        ['{{#eager}}{{#delayed}}{{#eager}}{{leaf}}{{/eager}}{{/delayed}}{{/eager}}', 4],
      ]) {
        await assert.rejects(render(depth - 1, source), { code: nativeEngine.DEPTH_CODE }, source);
        assert.equal(await render(depth, source), 'X', source);
      }
    });

    it('fails every render of a block past the cap, also after catching the first failure', async () => {
      const hb = hbs.create({ asyncHelpers: 'native' });
      hb.express4({ viewsDir: dirname, maxAsyncDepth: 1 });
      const attempts = [];
      hb.registerPromiseHelper('retry', async function (options) {
        await Promise.resolve();
        for (let i = 0; i < 3; i++) {
          try {
            attempts.push(await options.fn(this));
          } catch (err) {
            attempts.push(err.code);
          }
        }
        return 'done';
      });
      hb.registerPromiseHelper('leaf', async () => 'X');
      assert.equal(await compile(hb, '{{#retry}}{{leaf}}{{/retry}}')({}), 'done');
      assert.deepEqual(attempts, Array(3).fill(nativeEngine.DEPTH_CODE));
    });

    // Past the cap the helper isn't called at all; within it, the rejection of the bare
    // thenable it returns fails the render and is handled.
    it('handles the rejection of a nested helper that returns a bare thenable', async () => {
      for (const [maxAsyncDepth, expected] of [
        [1, { code: nativeEngine.DEPTH_CODE }],
        [2, /inner/],
      ]) {
        const hb = hbs.create({ asyncHelpers: 'native' });
        hb.express4({ viewsDir: dirname, maxAsyncDepth });
        registerKept(hb);
        let calls = 0;
        hb.registerPromiseHelper('thenable', () => {
          calls++;
          const promise = Promise.reject(new Error('inner'));
          // A thenable without catch().
          // oxlint-disable-next-line unicorn/no-thenable
          return { then: (resolve, reject) => promise.then(resolve, reject) };
        });
        const { unhandled, restore } = captureUnhandled();
        try {
          const source = '{{#kept}}{{thenable}}{{/kept}}';
          await assert.rejects(Promise.resolve(compile(hb, source)({})), expected);
          await delay(5);
        } finally {
          restore();
        }
        assert.deepEqual(unhandled, [], `maxAsyncDepth ${maxAsyncDepth}`);
        assert.equal(calls, maxAsyncDepth - 1);
      }
    });

    it('counts async helpers in a partial block as nested in the helper that renders it', async () => {
      for (const [maxAsyncDepth, rejects] of [
        [1, true],
        [2, false],
      ]) {
        const hb = hbs.create({ asyncHelpers: 'native' });
        hb.express4({ viewsDir: dirname, maxAsyncDepth });
        registerKept(hb);
        hb.registerPromiseHelper('leaf', async () => 'X');
        hb.registerPartial('wrapper', '{{#kept}}{{> @partial-block}}{{/kept}}');
        const result = Promise.resolve(compile(hb, '{{#> wrapper}}{{leaf}}{{/wrapper}}')({}));
        if (rejects) await assert.rejects(result, { code: nativeEngine.DEPTH_CODE });
        else assert.equal(await result, 'X');
      }
    });

    it('holds templates of another instance that join a render to the cap of its instance', async () => {
      const setup = (maxAsyncDepth) => {
        const hb = hbs.create({ asyncHelpers: 'native' });
        hb.express4({ viewsDir: dirname, maxAsyncDepth });
        registerKept(hb);
        hb.registerPromiseHelper('leaf', async () => 'X');
        return hb;
      };
      for (const [outerCap, innerCap, rejects] of [
        [2, 32, true],
        [32, 2, false],
      ]) {
        const outer = setup(outerCap);
        const inner = compile(setup(innerCap), '{{#kept}}{{leaf}}{{/kept}}');
        outer.registerPromiseHelper('other', async (options) => {
          await delay(1);
          return inner({}, { data: options.data });
        });
        const result = Promise.resolve(compile(outer, '{{#kept}}{{other}}{{/kept}}')({}));
        if (rejects) await assert.rejects(result, { code: nativeEngine.DEPTH_CODE });
        else assert.equal(await result, 'X');
      }
    });

    it('stops at maxAsyncDepth', async () => {
      const hb = hbs.create({ asyncHelpers: 'native' });
      hb.express4({ viewsDir: dirname, maxAsyncDepth: 8 });
      registerKept(hb);
      hb.registerPartial('loop', '{{#kept}}x{{> loop}}{{/kept}}');
      await assert.rejects(Promise.resolve(compile(hb, '{{> loop}}')({})), {
        code: nativeEngine.DEPTH_CODE,
      });
    });
  });

  describe('pending output', () => {
    // A block helper that hands its block output to `use` and renders what it returns.
    function blockHelper(hb, name, use) {
      hb.registerHelper(name, function (options) {
        return use(options.fn(this));
      });
    }

    it('is awaitable block output, not a Promise, while a render returns a Promise', async () => {
      const hb = create();
      let output;
      blockHelper(hb, 'keep', (out) => (output = out));
      const result = compile(hb, '{{#keep}}{{later "a"}}{{/keep}}')({});
      assert.ok(result instanceof Promise);
      assert.ok(!(output instanceof Promise));
      assert.equal(typeof output.then, 'function');
      assert.equal(await output, 'a');
      assert.equal(await output.catch(() => 'failed'), 'a');
      let settled = false;
      assert.equal(
        await output.finally(() => {
          settled = true;
        }),
        'a',
      );
      assert.ok(settled);
      assert.equal(await Promise.all([output, Promise.resolve(output)]).then(String), 'a,a');
      assert.equal(await result, 'a');
    });

    it('resolves output used in several places once, with the same result', async () => {
      const hb = create();
      let calls = 0;
      hb.registerPromiseHelper('count', (value) => {
        calls++;
        return delay(1, value);
      });
      blockHelper(hb, 'twice', (out) => {
        const wrapped = new hb.SafeString(out);
        return hb.joinOutput([out, '|', wrapped, '|', wrapped, '|', out]);
      });
      assert.equal(await compile(hb, '{{#twice}}{{count "a"}}{{/twice}}')({}), 'a|a|a|a');
      assert.equal(calls, 1);
    });

    it('gives the same value to every then() and every await', async () => {
      const hb = create();
      let output;
      blockHelper(hb, 'keep', (out) => (output = out));
      await compile(hb, '{{#keep}}{{later "a"}}{{/keep}}')({});
      const values = await Promise.all([output, output.then((s) => s), output]);
      assert.deepEqual(values, ['a', 'a', 'a']);
    });

    it('waits for output that resolves to more pending output, at any depth', async () => {
      const hb = create();
      hb.registerPromiseHelper('nest', async function (options) {
        await delay(1);
        return options.fn(this);
      });
      const source =
        '{{#nest}}1{{#nest}}2{{later "3"}}{{#nest}}{{later "4"}}5{{/nest}}{{/nest}}{{/nest}}';
      assert.equal(await compile(hb, source)({}), '12345');
    });

    it("waits for a template's render a sync helper or function partial returns", async () => {
      const hb = create();
      const inner = compile(hb, '{{later "X"}}');
      hb.registerHelper('render', () => inner({}));
      hb.handlebars.registerPartial('fnPartial', () => inner({}));
      assert.equal(await compile(hb, '{{render}}|{{> fnPartial}}')({}), 'X|X');
    });

    it('waits for a promise a thenable an async helper returns resolves to', async () => {
      const hb = create();
      // A thenable that, unlike a Promise, fulfills with a promise.
      hb.registerPromiseHelper('thenable', (ok) => ({
        // oxlint-disable-next-line unicorn/no-thenable
        then: (resolve) => resolve(ok ? Promise.resolve('V') : Promise.reject(new Error('inner'))),
      }));
      assert.equal(await compile(hb, '{{thenable true}}')({}), 'V');
      await assert.rejects(Promise.resolve(compile(hb, '{{thenable false}}')({})), /inner/);
    });

    it('converts every joinOutput part once, also one between resolved and pending output', async () => {
      const hb = create();
      let conversions = 0;
      const part = {
        toString: () => `part${++conversions}`,
      };
      hb.registerPromiseHelper('join', async function (options) {
        const first = options.fn(this);
        await first;
        return hb.joinOutput([first, part, options.fn(this)]);
      });
      assert.equal(await compile(hb, '{{#join}}{{later "a"}}{{/join}}')({}), 'apart1a');
      assert.equal(conversions, 1);
    });

    it('does not report a failure in output that a helper discards as unhandled', async () => {
      const hb = create();
      hb.registerPromiseHelper('failLater', async () => {
        await delay(5);
        throw new Error('discarded failure');
      });
      blockHelper(hb, 'discard', (out) => {
        void hb.joinOutput([out]);
        return 'kept';
      });
      const { unhandled, restore } = captureUnhandled();
      try {
        const source = '{{#discard}}{{failLater}}{{/discard}}';
        assert.equal(await compile(hb, source)({}), 'kept');
        await delay(20);
      } finally {
        restore();
      }
      assert.deepEqual(unhandled, []);
    });

    it('creates no promise of its own for output that is not awaited', async () => {
      const hb = create();
      // Resolved promises: an async helper call costs its own promise and one subscription.
      hb.registerPromiseHelper('now', (value) => Promise.resolve(value));
      const template = compile(hb, '{{now 1}}{{{now 2}}}{{#if (now true)}}{{now 3}}{{/if}}');
      await template({});
      const { createHook } = require('async_hooks');
      let promises = 0;
      const hook = createHook({
        init(id, type) {
          if (type === 'PROMISE') promises++;
        },
      });
      hook.enable();
      let result;
      try {
        result = await template({});
      } finally {
        hook.disable();
      }
      assert.equal(result, '123');
      // 21 at the time of writing: the helpers' own promises, one subscription to each,
      // the wait for the #if argument, and the render's promise. Turning every pending
      // value into its own chain of promises, as an earlier version did, took 83.
      assert.ok(promises <= 25, `${promises} promises`);
    });
  });

  describe('block helpers', () => {
    it('freezes @data for blocks that render after the helper loop moved on', async () => {
      const hb = create();
      // Reuses one frame across iterations, like Handlebars' own each.
      hb.registerHelper('loop', (items, options) => {
        const data = hb.handlebars.createFrame(options.data);
        const parts = items.map((item, i) => {
          data.index = i;
          return options.fn(item, { data });
        });
        return hb.joinOutput(parts);
      });
      const source = '{{#loop items}}{{#if (later true)}}{{@index}}{{/if}}{{/loop}}';
      assert.equal(await compile(hb, source)({ items: [1, 2, 3] }), '012');
    });

    // An async block helper renders its block after `await`, when the loop around it has
    // moved its shared frame on to the last item.
    function registerAfterAwait(hb) {
      hb.registerPromiseHelper('afterAwait', async function (options) {
        await delay(1);
        return options.fn(this);
      });
    }

    it('gives async block helpers inside each the @data of their own item', async () => {
      const hb = create();
      registerAfterAwait(hb);
      const source =
        '{{#each items}}{{#afterAwait}}{{@index}}{{#if @first}}^{{/if}}{{#if @last}}${{/if}};{{/afterAwait}}{{/each}}';
      assert.equal(await compile(hb, source)({ items: ['a', 'b', 'c'] }), '0^;1;2$;');
    });

    it('freezes @data for async block helpers inside a loop that reuses one frame', async () => {
      const hb = create();
      registerAfterAwait(hb);
      hb.registerHelper('loop', (items, options) => {
        const data = hb.handlebars.createFrame(options.data);
        const parts = items.map((item, i) => {
          data.index = i;
          return options.fn(item, { data });
        });
        return hb.joinOutput(parts);
      });
      const source = '{{#loop items}}{{#afterAwait}}{{@index}}{{/afterAwait}}{{/loop}}';
      assert.equal(await compile(hb, source)({ items: [1, 2, 3] }), '012');
    });

    it('keeps an own __proto__ key in a frozen @data frame as a plain property', async () => {
      const hb = create();
      // Regular function: Handlebars calls helpers with the template context as `this`.
      hb.registerHelper('withFrame', function (options) {
        // JSON.parse creates an own "__proto__" property instead of setting the prototype.
        const data = JSON.parse('{"__proto__": {"injected": "polluted"}}');
        return options.fn(this, { data });
      });
      hb.registerHelper('inspectFrame', (value, { data }) =>
        [
          Object.getPrototypeOf(data) === Object.prototype,
          Object.prototype.hasOwnProperty.call(data, '__proto__'),
          String(data.injected),
        ].join('|'),
      );
      // The promised argument makes runtime.call snapshot the frame before invoking.
      const source = '{{#withFrame}}{{inspectFrame (later 1)}}{{/withFrame}}';
      assert.equal(await compile(hb, source)({}), 'true|true|undefined');
    });

    // Regular function: Handlebars calls helpers with the template context as `this`.
    function concat(times, options) {
      let out = '';
      for (let i = 0; i < times; i++) out += options.fn(this);
      return out;
    }

    it('fails the render when a block helper concatenates async block output', (done) => {
      const hb = create();
      hb.registerHelper('concat', concat);
      render(hb, 'concat.hbs', {}, (err) => {
        assert.ok(err);
        assert.ok(err.message.includes('was used as a string'), err.message);
        assert.ok(err.message.includes('hbs.joinOutput'), err.message);
        done();
      });
    });

    it('still lets block helpers concatenate block output that is not async', () => {
      const hb = create();
      hb.registerHelper('concat', concat);
      assert.equal(compile(hb, '{{#concat 2}}x{{/concat}}')({}), 'xx');
    });

    [
      ['', hbs.SafeString],
      [' from another copy of Handlebars', OtherSafeString],
    ].forEach(([from, SafeString]) => {
      it(`resolves a SafeString${from} wrapping async block output`, async () => {
        const hb = create();
        hb.registerHelper('wrap', function (options) {
          return new SafeString(options.fn(this));
        });
        const source = '{{#wrap}}<b>{{/wrap}}|{{#wrap}}<{{later "x"}}>{{/wrap}}';
        assert.equal(await compile(hb, source)({}), '<b>|<x>');
      });
    });
  });

  describe('render callback', () => {
    let restoreUncaught = null;
    // Also restores Mocha's listeners when the test times out before restoring them.
    afterEach(() => restoreUncaught && restoreUncaught());

    // Mocha reports uncaught exceptions as failures; take them over for this test.
    it('lets an exception thrown by the callback surface instead of swallowing it', (done) => {
      const mochaListeners = process.listeners('uncaughtException');
      process.removeAllListeners('uncaughtException');
      // Restores Mocha's listeners once: the callback may run after a timed-out test's
      // afterEach has restored them, and must not undo a later test's changes.
      let restored = false;
      const restore = () => {
        if (restored) return;
        restored = true;
        if (restoreUncaught === restore) restoreUncaught = null;
        process.removeListener('uncaughtException', onUncaught);
        for (const listener of mochaListeners) process.on('uncaughtException', listener);
      };
      const onUncaught = (err) => {
        restore();
        try {
          assert.equal(err.message, 'from callback');
        } catch (e) {
          return done(e);
        }
        done();
      };
      restoreUncaught = restore;
      process.once('uncaughtException', onUncaught);
      render(create(), 'index.hbs', { items: ['a'] }, (err) => {
        // The test timed out and its listeners are restored: nothing left to check.
        if (restored) return;
        // Only a successful async render tests the completion path.
        if (err) {
          restore();
          return done(err);
        }
        throw new Error('from callback');
      });
    });
  });
});
