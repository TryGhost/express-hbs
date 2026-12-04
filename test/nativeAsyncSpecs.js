'use strict';

const assert = require('assert');
const Handlebars = require('handlebars');
const hbs = require('..');
const H = require('./helpers');
const asyncCompiler = require('../lib/async-compiler');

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

describe("asyncHelpers: 'native'", () => {
  const dirname = __dirname + '/views/nativeAsync';

  function create() {
    const hb = hbs.create({ asyncHelpers: 'native' });
    hb.express4({ viewsDir: dirname });
    hb.registerHelper('later', (value) => delay(1, value));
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

    it("defaults to 'legacy' and rejects unknown values", () => {
      assert.ok(!asyncCompiler.isInstalled(hbs.handlebars));
      assert.ok(!asyncCompiler.isInstalled(hbs.create().handlebars));
      assert.ok(!asyncCompiler.isInstalled(hbs.create({}).handlebars));
      assert.ok(!asyncCompiler.isInstalled(hbs.create({ asyncHelpers: 'legacy' }).handlebars));
      assert.ok(asyncCompiler.isInstalled(hbs.create({ asyncHelpers: 'native' }).handlebars));
      for (const value of ['Native', true, null, 1, '']) {
        assert.throws(
          () => hbs.create({ asyncHelpers: value }),
          /asyncHelpers must be 'legacy' or 'native'/,
        );
      }
    });

    it('refuses options that are not an object, e.g. a mode string', () => {
      assert.ok(!asyncCompiler.isInstalled(hbs.create(null).handlebars));
      for (const value of ['native', 'legacy', true, 1]) {
        assert.throws(() => hbs.create(value), /create\(\) takes an options object/);
      }
    });

    it('is set when the instance is created, not in express4()', () => {
      for (const hb of [hbs, hbs.create(), hbs.create({ asyncHelpers: 'native' })]) {
        for (const asyncHelpers of ['legacy', 'native']) {
          assert.throws(
            () => hb.express4({ asyncHelpers }),
            /asyncHelpers is set when the instance is created/,
          );
        }
      }
      // express4() can be called again, e.g. to change the depth cap.
      const hb = hbs.create({ asyncHelpers: 'native' });
      assert.equal(asyncCompiler.install(hb.handlebars).maxAsyncDepth, 32);
      hb.express4({ maxAsyncDepth: 5 });
      hb.express4({ partialsDir: dirname, maxAsyncDepth: 6 });
      assert.equal(asyncCompiler.install(hb.handlebars).maxAsyncDepth, 6);
    });

    it('refuses Handlebars versions other than 4.7.x', () => {
      assert.throws(
        () => asyncCompiler.install({ VERSION: '4.8.0' }),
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
      assert.ok(!asyncCompiler.isInstalled(env));
    });

    it('refuses a native environment as the handlebars option of a legacy instance', () => {
      const native = hbs.create({ asyncHelpers: 'native' });
      const legacy = hbs.create();
      assert.throws(
        () => legacy.express4({ handlebars: native.handlebars }),
        /can only be used by the instance that created it/,
      );
      assert.equal(legacy._options, undefined);
    });
  });

  describe('rendering', () => {
    it('returns a string synchronously when nothing is async', () => {
      const hb = create();
      hb.registerHelper('upper', (s) => s.toUpperCase());
      const html = compile(hb, '{{#each items}}{{upper this}}{{/each}}')({ items: ['a', 'b'] });
      assert.equal(html, 'AB');
    });

    it('lets plain registerHelper helpers return promises', async () => {
      const hb = create();
      const source = '{{later "a"}}{{#if (later false)}}x{{else}}{{later "b"}}{{/if}}';
      assert.equal(await compile(hb, source)({}), 'ab');
    });

    it('runs independent async helpers concurrently', async () => {
      const hb = create();
      let running = 0;
      let maxRunning = 0;
      hb.registerHelper('slow', async (value) => {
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

    it('waits for a function partial that returns a promise', async () => {
      const hb = create();
      hb.handlebars.registerPartial('card', () => Promise.resolve('X'));
      assert.equal(await compile(hb, 'A{{> card}}B\n  {{> card}}')({}), 'AXB\n  X');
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
      hb.registerHelper('gate', () => delay(5, true));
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

    it('reuses template instances without mixing up renders', async () => {
      const hb = create();
      hb.registerHelper('gate', (ms) => delay(ms, true));
      const template = compile(hb, '{{#if (gate ms)}}{{label}}{{/if}}{{label}}');
      const label = (value) => ({ helpers: { label: () => value } });
      // A sync render and a failed render while a slow one is pending.
      const slow = template({ ms: 10 }, label('S'));
      assert.equal(compile(hb, '{{label}}')({}, label('x')), 'x');
      await assert.rejects(
        Promise.resolve(
          template({ ms: 1 }, { helpers: { label: () => Promise.reject(new Error('no')) } }),
        ),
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

    it('fails the render when a contentFor block that no layout uses fails', (done) => {
      const hb = create();
      hb.registerHelper('fail', () => Promise.reject(new Error('content failed')));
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
          hb.registerHelper('fail', () => fail(err));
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
      hb.registerHelper('fail', () => cached);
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
      hb.registerHelper('fail', () => {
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
      hb.registerHelper('fail', () => Promise.reject('content failed'));
      render(hb, 'contentFor.hbs', {}, (err) => {
        assert.equal(err, '[contentFor.hbs] content failed');
        done();
      });
    });

    [
      ['', hbs.SafeString],
      [' from another copy of Handlebars', OtherSafeString],
    ].forEach(([from, SafeString]) => {
      it(`joins and maps a SafeString${from} wrapping async block output`, async () => {
        const hb = create();
        hb.registerHelper('wrap', (options) =>
          hbs.joinOutput(['[', new SafeString(options.fn()), ']']),
        );
        hb.registerHelper('upper', (options) =>
          hbs.mapOutput(new SafeString(options.fn()), (s) => s.toUpperCase()),
        );
        const source = '{{#wrap}}{{later "a"}}{{/wrap}}{{#upper}}{{later "b"}}{{/upper}}';
        assert.equal(await compile(hb, source)({}), '[a]B');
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

    it('waits only for pending output in joinOutput and mapOutput', async () => {
      // Like output values: a promise that isn't output from a template is a value.
      const promise = Promise.resolve('p');
      assert.equal(hbs.joinOutput(['a', promise]), 'a[object Promise]');
      assert.equal(
        hbs.mapOutput(promise, (s) => s),
        '[object Promise]',
      );
      const later = compile(create(), '{{later "x"}}')({});
      assert.equal(await hbs.joinOutput([later, promise]), 'x[object Promise]');
      assert.equal(await hbs.mapOutput(later, (s) => s + '!'), 'x!');
    });
  });

  describe('inline partials', () => {
    function setup() {
      const hb = create();
      hb.registerHelper('afterAwait', async function (options) {
        await delay(1);
        return options.fn(this);
      });
      hb.registerHelper('afterArgument', async function (value, options) {
        await delay(5);
        return options.fn(this);
      });
      // Takes options.fn before its first await, as a destructuring helper does.
      hb.registerHelper('kept', async function ({ fn }) {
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
      hb.registerHelper('afterAwait', async function (options) {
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
      hb.registerHelper('own', async function (options) {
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
      for (const maxAsyncDepth of [1, 0]) {
        const hb = setup(maxAsyncDepth);
        hb.registerHelper('eager', async function (options) {
          return await options.fn(this);
        });
        hb.registerPartial('loop', 'x{{#eager}}{{> loop}}{{/eager}}');
        await assert.rejects(Promise.resolve(compile(hb, '{{> loop}}')({})), RangeError);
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
      hb.registerHelper('nested', () => compile(hb, '{{> asyncNode this}}')(chain(800)));
      const expected = '['.repeat(800) + ']'.repeat(800);
      assert.equal(await compile(hb, '{{> syncNode this}}')(chain(300)), expected);
    });

    it('keeps both depth limits whatever @data the caller passes', async () => {
      const capped = setup(1);
      const nested = '{{#afterAwait}}{{#afterAwait}}x{{/afterAwait}}{{/afterAwait}}';
      const data = { _asyncDepth: -10, _partialDepth: -1000 };
      await assert.rejects(Promise.resolve(compile(capped, nested)({}, { data })), {
        code: asyncCompiler.DEPTH_CODE,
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
      await assert.rejects(render(2), { code: asyncCompiler.DEPTH_CODE });
      assert.equal(await render(3), 'x');
    });

    it('keeps both depth limits for templates compiled with data: false', async () => {
      const noData = (hb, source) => hb.handlebars.compile(source, { data: false });

      const capped = setup(2);
      const nested =
        '{{#afterAwait}}{{#afterAwait}}{{#afterAwait}}x{{/afterAwait}}{{/afterAwait}}{{/afterAwait}}';
      await assert.rejects(Promise.resolve(noData(capped, nested)({})), {
        code: asyncCompiler.DEPTH_CODE,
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
      hb.registerHelper(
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
      hb.registerHelper('asyncIndex', async (options) => {
        const { data } = options;
        await delay(1);
        return `${data.index}${data.first ? 'f' : ''}${data.last ? 'l' : ''}`;
      });
      // Returns a promise without being an async function, reading the frame later.
      hb.registerHelper('laterKey', (options) => delay(1).then(() => options.data.key));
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
          // Native mode checks helper arguments for a `then` method.
          get: (t, key, receiver) => {
            if (key !== 'then') log.push(`get ${String(key)}`);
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
        env.registerHelper('value', value);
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
    // A value with a `then` method that never settles, and one that does.
    // oxlint-disable-next-line unicorn/no-thenable
    const stuck = { then() {}, toString: () => 'T' };
    // oxlint-disable-next-line unicorn/no-thenable
    const settles = { then: (resolve) => resolve('RESOLVED'), toString: () => 'S' };

    it('passes them to helpers and partials unchanged when another input is pending', async () => {
      const hb = create();
      hb.registerHelper('describe', (value) => (value === stuck ? 'same' : 'changed'));
      hb.handlebars.registerPartial('ctx', '{{describe this}}');
      const source = '{{describe model (later 1)}}|{{> (later "ctx") model}}';
      assert.equal(await compile(hb, source)({ model: stuck }), 'same|same');
    });

    it('renders context values with a then method like stock Handlebars', () => {
      const source =
        '{{x}}|{{{x}}}|{{#if x}}y{{/if}}|{{kind x}}|{{> p x}}|{{#with x}}{{this}}{{/with}}';
      const run = (env, x) => {
        env.registerHelper('kind', (value) => typeof value);
        env.registerPartial('p', '<{{this}}>');
        return env.compile(source)({ x });
      };
      for (const x of [stuck, settles]) {
        // Strings, not promises.
        assert.equal(run(create().handlebars, x), run(Handlebars.create(), x));
      }
    });

    it('converts output values like stock Handlebars', async () => {
      // `buffer += value` prefers valueOf.
      const value = { valueOf: () => 1, toString: () => 'S' };
      const source = '{{{v}}}|{{v}}|{{#block}}{{{v}}}{{/block}}';
      const run = (env, v) => {
        env.registerHelper('v', v);
        env.registerHelper('block', (options) => options.fn());
        return env.compile(source)({});
      };
      const expected = run(Handlebars.create(), () => value);
      assert.equal(expected, '1|1|1');
      assert.equal(await run(create().handlebars, () => delay(1, value)), expected);
    });
  });

  describe('when a render fails', () => {
    function setup() {
      const hb = create();
      const calls = [];
      hb.registerHelper('fail', async () => {
        await delay(1);
        throw new Error('boom');
      });
      hb.registerHelper('slow', (value) => delay(10, value));
      hb.registerHelper('record', (value) => {
        calls.push(value);
        return '';
      });
      hb.registerHelper('afterAwait', async function (options) {
        await delay(10);
        return options.fn(this);
      });
      hb.registerHelper('kept', async function ({ fn }) {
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
      hb.registerHelper('signal', (options) => {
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
      hb.registerHelper('started', (options) => {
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
      hb.registerHelper('signal', (options) => {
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
        hb.registerHelper('signal', (options) => {
          signals.push(options.signal);
          return '';
        });
        const joined = compile(hb, '{{signal}}');
        hb.registerHelper('failLater', async () => {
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
      other.registerHelper('signal', (options) => {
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
      hb.registerHelper('race', function (options) {
        const block = gate.then(() => options.fn(this));
        blocks.push(block);
        return Promise.race([block, 'fallback']);
      });
      hb.registerHelper('reject', () => Promise.reject(new Error('boom')));
      const template = compile(hb, '{{#race}}{{who}}{{/race}}{{#if f}}{{reject}}{{/if}}');
      const withWho = (name) => ({
        helpers: {
          who: (options) => {
            calls.push([name, options.signal.aborted]);
            return name;
          },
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
        'in a function partial',
        (hb, gate) =>
          hb.handlebars.registerPartial('fn', (context, options) =>
            gate.then(() => options.fn(context)),
          ),
      ],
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
        hb.registerHelper('wait', () => gate.then(() => true));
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
      hb.registerHelper('wait', () => gate.then(() => true));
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
      hb.registerHelper('wait', () => gate.then(() => true));
      const template = compile(hb, '{{#if (wait)}}[{{obj.inherited}}]{{/if}}');
      const obj = Object.create({ inherited: 'x' });
      const denied = template({ obj });
      const allowed = template({ obj }, { allowedProtoProperties: { inherited: true } });
      open();
      assert.equal(await allowed, '[x]');
      assert.equal(await denied, '[]');
    });

    it('keeps the prototype access settings of each render for an async helper', async () => {
      const hb = create();
      let open;
      const gate = new Promise((resolve) => (open = resolve));
      hb.registerHelper('inherited', async (obj, options) => {
        await gate;
        return options.lookupProperty(obj, 'inherited');
      });
      const template = compile(hb, '[{{inherited obj}}]');
      const obj = Object.create({ inherited: 'x' });
      const denied = template({ obj }, { allowedProtoProperties: { inherited: false } });
      const allowed = template({ obj }, { allowedProtoProperties: { inherited: true } });
      open();
      assert.equal(await denied, '[]');
      assert.equal(await allowed, '[x]');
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
      hb.registerHelper('signal', (options) => {
        signal = options.signal;
        return '';
      });
      const template = compile(hb, '{{signal}}{{record (slow "argument")}}');
      await template({}, { data: saved });
      assert.equal(signal.aborted, false);
      assert.deepEqual(calls, ['argument']);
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
      hb.registerHelper('attempt', async function (options) {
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
      hb.registerHelper('kept', async function ({ fn }) {
        await delay(1);
        return fn(this);
      });
    }

    it('gets a copy of @data', async () => {
      const hb = create();
      registerKept(hb);
      // Reuses one frame across iterations, like Handlebars' own each.
      hb.registerHelper('loop', (items, options) => {
        const data = hb.handlebars.createFrame(options.data);
        return hb.joinOutput(
          items.map((item, i) => {
            data.index = i;
            return options.fn(item, { data });
          }),
        );
      });
      const source = '{{#loop items}}{{#kept}}{{@index}}{{/kept}}{{/loop}}';
      assert.equal(await compile(hb, source)({ items: [1, 2, 3] }), '012');
    });

    it('stops at maxAsyncDepth', async () => {
      const hb = hbs.create({ asyncHelpers: 'native' });
      hb.express4({ viewsDir: dirname, maxAsyncDepth: 8 });
      registerKept(hb);
      hb.registerPartial('loop', '{{#kept}}x{{> loop}}{{/kept}}');
      await assert.rejects(Promise.resolve(compile(hb, '{{> loop}}')({})), {
        code: asyncCompiler.DEPTH_CODE,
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
      hb.registerHelper('count', (value) => {
        calls++;
        return delay(1, value);
      });
      let mapped = 0;
      blockHelper(hb, 'twice', (out) => {
        const upper = hb.mapOutput(out, (s) => {
          mapped++;
          return s.toUpperCase();
        });
        return hb.joinOutput([out, '|', upper, '|', upper, '|', out]);
      });
      assert.equal(await compile(hb, '{{#twice}}{{count "a"}}{{/twice}}')({}), 'a|A|A|a');
      assert.equal(calls, 1);
      assert.equal(mapped, 1);
    });

    it('gives the same value to every then() and every await', async () => {
      const hb = create();
      let output;
      blockHelper(hb, 'keep', (out) => (output = out));
      await compile(hb, '{{#keep}}{{later "a"}}{{/keep}}')({});
      const values = await Promise.all([output, output.then((s) => s), output]);
      assert.deepEqual(values, ['a', 'a', 'a']);
    });

    it('fails the render when a mapOutput function throws, once', async () => {
      const hb = create();
      let calls = 0;
      blockHelper(hb, 'broken', (out) => {
        const mapped = hb.mapOutput(out, () => {
          calls++;
          throw new Error('map failed');
        });
        return hb.joinOutput([mapped, mapped]);
      });
      await assert.rejects(
        Promise.resolve(compile(hb, '{{#broken}}{{later "a"}}{{/broken}}')({})),
        /map failed/,
      );
      assert.equal(calls, 1);
    });

    it('waits for output that resolves to more pending output, at any depth', async () => {
      const hb = create();
      hb.registerHelper('nest', async function (options) {
        await delay(1);
        return options.fn(this);
      });
      const source =
        '{{#nest}}1{{#nest}}2{{later "3"}}{{#nest}}{{later "4"}}5{{/nest}}{{/nest}}{{/nest}}';
      assert.equal(await compile(hb, source)({}), '12345');
    });

    it('runs a mapOutput function only when its output is used', async () => {
      const hb = create();
      let mapped = 0;
      blockHelper(hb, 'unused', (out) => {
        hb.mapOutput(out, (s) => {
          mapped++;
          return s;
        });
        return 'kept';
      });
      assert.equal(await compile(hb, '{{#unused}}{{later "a"}}{{/unused}}')({}), 'kept');
      await delay(5);
      assert.equal(mapped, 0);
    });

    it('waits for a promise a mapOutput function returns', async () => {
      const hb = create();
      blockHelper(hb, 'upper', (out) =>
        hb.mapOutput(out, async (s) => {
          await delay(1);
          return s.toUpperCase();
        }),
      );
      assert.equal(await compile(hb, '{{#upper}}b{{/upper}}')({}), 'B');
      assert.equal(await compile(hb, '{{#upper}}{{later "a"}}b{{/upper}}')({}), 'AB');
    });

    it('fails the render when a mapOutput function rejects, and reports it once', async () => {
      const hb = create();
      blockHelper(hb, 'broken', (out) =>
        hb.mapOutput(out, async () => {
          await delay(1);
          throw new Error('async map failed');
        }),
      );
      const unhandled = [];
      const onUnhandled = (reason) => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);
      try {
        await assert.rejects(
          Promise.resolve(compile(hb, '{{#broken}}{{later "a"}}{{/broken}}')({})),
          /async map failed/,
        );
        await delay(10);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
      assert.deepEqual(unhandled, []);
    });

    it('converts every joinOutput part once, also one between resolved and pending output', async () => {
      const hb = create();
      let conversions = 0;
      const part = {
        toString: () => `part${++conversions}`,
      };
      hb.registerHelper('join', async function (options) {
        const first = options.fn(this);
        await first;
        return hb.joinOutput([first, part, options.fn(this)]);
      });
      assert.equal(await compile(hb, '{{#join}}{{later "a"}}{{/join}}')({}), 'apart1a');
      assert.equal(conversions, 1);
    });

    it('does not report a failure in output that a helper discards as unhandled', async () => {
      const hb = create();
      hb.registerHelper('failLater', async () => {
        await delay(5);
        throw new Error('discarded failure');
      });
      blockHelper(hb, 'discard', (out) => {
        void hb.mapOutput(out, (s) => s);
        return 'kept';
      });
      const unhandled = [];
      const onUnhandled = (reason) => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);
      try {
        const source = '{{#discard}}{{failLater}}{{/discard}}';
        assert.equal(await compile(hb, source)({}), 'kept');
        await delay(20);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
      assert.deepEqual(unhandled, []);
    });

    it('creates no promise of its own for output that is not awaited', async () => {
      const hb = create();
      // Resolved promises: an async helper call costs its own promise and one subscription.
      hb.registerHelper('now', (value) => Promise.resolve(value));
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
      hb.registerHelper('afterAwait', async function (options) {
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
      const onUncaught = (err) => {
        restoreUncaught();
        try {
          assert.equal(err.message, 'from callback');
        } catch (e) {
          return done(e);
        }
        done();
      };
      restoreUncaught = () => {
        restoreUncaught = null;
        process.removeListener('uncaughtException', onUncaught);
        for (const listener of mochaListeners) process.on('uncaughtException', listener);
      };
      process.once('uncaughtException', onUncaught);
      render(create(), 'index.hbs', { items: ['a'] }, (err) => {
        // Only a successful async render tests the completion path.
        if (err) {
          restoreUncaught();
          return done(err);
        }
        throw new Error('from callback');
      });
    });
  });
});
