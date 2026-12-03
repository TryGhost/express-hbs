'use strict';

const assert = require('assert');
const Handlebars = require('handlebars');
const hbs = require('..');
const H = require('./helpers');
const asyncCompiler = require('../lib/async-compiler');

const delay = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

describe("asyncHelpers: 'native'", () => {
  const dirname = __dirname + '/views/nativeAsync';

  function create() {
    const hb = hbs.create();
    hb.express4({ viewsDir: dirname, asyncHelpers: 'native' });
    hb.registerHelper('later', (value) => delay(1, value));
    return hb;
  }

  const compile = (hb, source) => hb.handlebars.compile(source);

  function render(hb, file, locals, cb) {
    const engine = hb.express4({ viewsDir: dirname, asyncHelpers: 'native' });
    engine(dirname + '/' + file, H.createLocals('express4', dirname, locals), cb);
  }

  describe('configuration', () => {
    it('lets Handlebars report an invalid precompiled template', () => {
      assert.throws(() => create().handlebars.template({}), /Unknown template object: object/);
    });

    it("defaults to 'legacy' and rejects unknown values", () => {
      const hb = hbs.create();
      hb.express4();
      assert.equal(hb._options.asyncHelpers, 'legacy');
      for (const value of ['Native', true, null, 1]) {
        assert.throws(
          () => hbs.create().express4({ asyncHelpers: value }),
          /asyncHelpers must be 'legacy' or 'native'/,
        );
      }
    });

    it('refuses Handlebars versions other than 4.7.x, leaving the instance unchanged', () => {
      const hb = hbs.create();
      hb.handlebars.VERSION = '4.8.0';
      assert.throws(
        () => hb.express4({ asyncHelpers: 'native' }),
        /supports Handlebars 4\.7\.x, not 4\.8\.0/,
      );
      assert.equal(hb._options, undefined);
      assert.ok(!asyncCompiler.isInstalled(hb.handlebars));
    });

    it('refuses the handlebars option', () => {
      const env = Handlebars.create();
      assert.throws(
        () => hbs.create().express4({ handlebars: env, asyncHelpers: 'native' }),
        /handlebars option is not supported with asyncHelpers: 'native'/,
      );
      assert.ok(!asyncCompiler.isInstalled(env));
    });

    it('refuses legacy mode on a Handlebars environment set up for native mode', () => {
      const hb = hbs.create();
      hb.express4({ asyncHelpers: 'native' });
      assert.throws(() => hb.express4({ asyncHelpers: 'legacy' }), /Use a separate instance/);
      assert.throws(
        () => hbs.create().express4({ handlebars: hb.handlebars }),
        /Use a separate instance/,
      );
      // A separate instance is unaffected.
      hbs.create().express4({ asyncHelpers: 'legacy' });
    });

    it('refuses native mode on a Handlebars environment another instance shares', () => {
      const a = hbs.create();
      const b = hbs.create();
      b.express4({ handlebars: a.handlebars });
      for (const hb of [a, b]) {
        assert.throws(() => hb.express4({ asyncHelpers: 'native' }), /Use a separate instance/);
      }
      assert.ok(!asyncCompiler.isInstalled(a.handlebars));
      assert.equal(b._options.asyncHelpers, 'legacy');
      // An instance can switch its own environment to native mode, and change its cap.
      const hb = hbs.create();
      hb.express4();
      hb.express4({ asyncHelpers: 'native', maxAsyncDepth: 5 });
      hb.express4({ asyncHelpers: 'native', maxAsyncDepth: 6 });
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

    it('renders inline partials that contain async helpers', async () => {
      const hb = create();
      const source =
        '{{#*inline "item"}}<{{later this}}>{{/inline}}{{#each items}}{{> item}}{{/each}}';
      assert.equal(await compile(hb, source)({ items: ['a', 'b'] }), '<a><b>');
    });

    it('keeps inline partials in scope for blocks that render later', async () => {
      const hb = create();
      hb.registerHelper('afterAwait', async function (options) {
        await delay(1);
        return options.fn(this);
      });
      hb.registerPartial('x', 'G');
      const source =
        '{{#*inline "y"}}<{{later "y"}}>{{/inline}}' +
        '{{#if (later true)}}{{> y}}{{/if}}{{#afterAwait}}{{> y}}{{/afterAwait}}|' +
        // An inline partial defined in a block shadows "x" in that block only.
        '{{#if (later true)}}{{#*inline "x"}}I{{/inline}}{{> x}}{{/if}}' +
        '{{#afterAwait}}{{> x}}{{/afterAwait}}{{> x}}';
      assert.equal(await compile(hb, source)({}), '<y><y>|IGG');
    });

    it('keeps inline partials in scope for the block of a partial that renders later', async () => {
      const hb = create();
      hb.registerPartial('card', '[{{> @partial-block}}|{{name}}]');
      const source =
        '{{#*inline "y"}}Y{{/inline}}' +
        '{{#> card (later this)}}{{> y}}{{/card}}{{#> card this}}{{> y}}{{/card}}';
      assert.equal(await compile(hb, source)({ name: 'n' }), '[Y|n][Y|n]');
    });

    it('keeps inline partials in scope for a partial block that an async helper renders', async () => {
      const hb = create();
      hb.registerPartial('card', '[{{#if (later true)}}{{> @partial-block}}{{/if}}]');
      // The block is passed on through a second partial before it renders.
      hb.registerPartial('outer', '({{#> card}}{{> @partial-block}}{{/card}})');
      const source =
        '{{#*inline "y"}}Y{{/inline}}{{#> card this}}{{> y}}{{/card}}{{#> outer}}{{> y}}{{/outer}}';
      assert.equal(await compile(hb, source)({}), '[Y]([Y])');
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

    it('keeps inline partials in scope for an async block helper that waits for its argument', async () => {
      const hb = create();
      hb.registerHelper('block', async function (value, options) {
        await delay(5);
        return options.fn(this);
      });
      const source = '{{#*inline "x"}}X{{/inline}}{{#block (later true)}}{{> x}}{{/block}}';
      assert.equal(await compile(hb, source)({}), 'X');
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
        assert.equal(err && err.message, 'content failed');
        done();
      });
    });

    it('joins and maps a SafeString wrapping async block output', async () => {
      const hb = create();
      hb.registerHelper('wrap', (options) =>
        hbs.joinOutput(['[', new hbs.SafeString(options.fn()), ']']),
      );
      hb.registerHelper('upper', (options) =>
        hbs.mapOutput(new hbs.SafeString(options.fn()), (s) => s.toUpperCase()),
      );
      const source = '{{#wrap}}{{later "a"}}{{/wrap}}{{#upper}}{{later "b"}}{{/upper}}';
      assert.equal(await compile(hb, source)({}), '[a]B');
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

  describe('partial depth', () => {
    function setup(maxAsyncDepth) {
      const hb = hbs.create();
      hb.express4({ viewsDir: dirname, asyncHelpers: 'native', maxAsyncDepth });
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

    const source =
      '{{#each items}}{{@key}}={{later this}}{{#if @first}}^{{/if}}{{#if @last}}${{/if}};{{else}}empty{{/each}}';

    [
      ['arrays', ['a', 'b'], '0=a^;1=b$;'],
      ['objects', { x: 'a', y: 'b' }, 'x=a^;y=b$;'],
      ['iterables', new Set(['a', 'b']), '0=a^;1=b$;'],
      // Like the built-in each, holes in sparse arrays are skipped.
      ['sparse arrays', Object.assign([], { 0: 'a', 2: 'c' }), '0=a^;2=c$;'],
      // Not empty by its length, so no inverse block.
      ['arrays of holes', Object.assign([], { length: 2 }), ''],
      ['empty arrays', [], 'empty'],
      ['missing values', undefined, 'empty'],
    ].forEach(([name, items, expected]) => {
      it(`iterates ${name}`, async () => {
        assert.equal(await compile(create(), source)({ items }), expected);
      });
    });

    it('passes block param paths like the built-in each with trackIds', () => {
      const hb = create();
      const template = hb.handlebars.compile(
        '{{#each rows as |row|}}{{#with row.name}}{{this}}{{/with}}{{/each}}',
        { trackIds: true },
      );
      assert.equal(template({ rows: [{ name: 'a' }, { name: 'b' }] }), 'ab');
    });

    it('calls a function context and iterates its result', async () => {
      const context = { items: () => ['a'] };
      assert.equal(await compile(create(), source)(context), '0=a^$;');
    });

    it('keeps the output of an array its block empties, like the built-in each', () => {
      const run = (env) => {
        const items = [1];
        env.registerHelper('clear', () => {
          items.length = 0;
          return 'X';
        });
        return env.compile('{{#each items}}{{clear}}{{else}}empty{{/each}}')({ items });
      };
      assert.equal(run(Handlebars.create()), 'X');
      assert.equal(run(create().handlebars), 'X');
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

    it('closes an iterator when its block throws', () => {
      const hb = create();
      hb.registerHelper('boom', () => {
        throw new Error('boom');
      });
      let closed = false;
      function* items() {
        try {
          yield 'a';
          yield 'b';
        } finally {
          closed = true;
        }
      }
      assert.throws(
        () => compile(hb, '{{#each items}}{{boom}}{{/each}}')({ items: items() }),
        /boom/,
      );
      assert.ok(closed);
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
        hb.express4({ viewsDir: dirname, asyncHelpers: 'native', maxAsyncDepth });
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

    it('keeps the render of abandoned work when the template is rendered again', async () => {
      const { hb } = setup();
      const signals = [];
      hb.registerHelper('signal', (value, options) => {
        signals.push(options.signal);
        return '';
      });
      // The block loses the race and is abandoned while it waits for slow, so the first
      // render resolves, and the second starts, before the block's helper runs.
      hb.registerHelper('race', function (options) {
        return Promise.race([options.fn(this), delay(1, 'fallback')]);
      });
      const template = compile(hb, '{{#race}}{{signal (slow 1)}}{{/race}}{{#if f}}{{fail}}{{/if}}');
      assert.equal(await template({}), 'fallback');
      await assert.rejects(Promise.resolve(template({ f: true })), /boom/);
      await delay(20);
      // Only the first render's block ran its helper, with its own signal.
      assert.equal(signals.length, 1);
      assert.equal(signals[0].aborted, false);
    });

    it('keeps the helpers of abandoned work when the template is rendered again', async () => {
      const { hb } = setup();
      const calls = [];
      // The block renders after an await, but the fallback wins the race first, so the
      // first render resolves while its block has yet to run.
      hb.registerHelper('race', function (options) {
        const block = delay(5).then(() => options.fn(this));
        return Promise.race([block, delay(1, 'fallback')]);
      });
      const template = compile(hb, '{{#race}}{{who}}{{/race}}');
      const withWho = (name) => ({
        helpers: {
          who: () => {
            calls.push(name);
            return name;
          },
        },
      });
      assert.equal(await template({}, withWho('first')), 'fallback');
      assert.equal(await template({}, withWho('second')), 'fallback');
      await delay(20);
      assert.deepEqual(calls.sort(), ['first', 'second']);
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

    it('keeps inline partials in scope', async () => {
      const hb = create();
      registerKept(hb);
      const source = '{{#*inline "x"}}IN{{/inline}}{{#kept}}[{{> x}}]{{/kept}}';
      assert.equal(await compile(hb, source)({}), '[IN]');
    });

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
      const hb = hbs.create();
      hb.express4({ viewsDir: dirname, asyncHelpers: 'native', maxAsyncDepth: 8 });
      registerKept(hb);
      hb.registerPartial('loop', '{{#kept}}x{{> loop}}{{/kept}}');
      await assert.rejects(Promise.resolve(compile(hb, '{{> loop}}')({})), {
        code: asyncCompiler.DEPTH_CODE,
      });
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

    it('resolves a SafeString wrapping async block output', async () => {
      const hb = create();
      hb.registerHelper('wrap', function (options) {
        return new hb.SafeString(options.fn(this));
      });
      const source = '{{#wrap}}<b>{{/wrap}}|{{#wrap}}<{{later "x"}}>{{/wrap}}';
      assert.equal(await compile(hb, source)({}), '<b>|<x>');
    });

    it('lets mapOutput transform async block output', async () => {
      const hb = create();
      hb.registerHelper('length', function (options) {
        return hb.mapOutput(options.fn(this), (html) => html.length);
      });
      assert.equal(await compile(hb, '{{#length}}{{later "abc"}}{{/length}}')({}), '3');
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
