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
      assert.equal(await hbs.joinOutput([part, Symbol('s'), delay(1, 'x')]), 'pSymbol(s)x');
      assert.equal(conversions, 1);
      assert.equal(hbs.joinOutput([Symbol('s')]), 'Symbol(s)');
    });
  });

  describe('partial depth', () => {
    function setup(maxAsyncDepth) {
      const hb = hbs.create();
      hb.express4({ viewsDir: dirname, asyncHelpers: 'native', maxAsyncDepth });
      hb.registerHelper('afterAwait', async function (options) {
        await delay(0);
        return options.fn(this);
      });
      return hb;
    }

    it('fails a partial that includes itself instead of overflowing the stack', async () => {
      const hb = setup();
      hb.registerPartial('loop', 'x{{> loop}}');
      await assert.rejects(Promise.resolve(compile(hb, '{{> loop}}')({})), (err) => {
        assert.equal(err.code, 'PARTIAL_DEPTH_EXCEEDED');
        assert.match(err.message, /more than 128 levels deep at "loop"/);
        return true;
      });
    });

    it('fails a partial that includes itself through an async helper with no async cap', async () => {
      const hb = setup(0);
      hb.registerPartial('loop', '{{#afterAwait}}x{{> loop}}{{/afterAwait}}');
      await assert.rejects(Promise.resolve(compile(hb, '{{> loop}}')({})), {
        code: 'PARTIAL_DEPTH_EXCEEDED',
      });
    });

    it('fails a partial that includes itself through an async helper that renders its block before awaiting', async () => {
      for (const maxAsyncDepth of [1, 0]) {
        const hb = setup(maxAsyncDepth);
        hb.registerHelper('eager', async function (options) {
          return await options.fn(this);
        });
        hb.registerPartial('loop', 'x{{#eager}}{{> loop}}{{/eager}}');
        await assert.rejects(Promise.resolve(compile(hb, '{{> loop}}')({})), {
          code: 'PARTIAL_DEPTH_EXCEEDED',
        });
      }
    });

    it('renders partials nested to the limit, with and without async helpers', async () => {
      const hb = setup(0);
      hb.registerPartial('node', '[{{#if next}}{{> node next}}{{/if}}]');
      hb.registerPartial(
        'asyncNode',
        '[{{#if next}}{{#afterAwait}}{{> asyncNode next}}{{/afterAwait}}{{/if}}]',
      );
      let chain = {};
      for (let i = 1; i < 128; i++) chain = { next: chain };
      const expected = '['.repeat(128) + ']'.repeat(128);
      assert.equal(compile(hb, '{{> node this}}')(chain), expected);
      assert.equal(await compile(hb, '{{> asyncNode this}}')(chain), expected);
      await assert.rejects(Promise.resolve(compile(hb, '{{> node this}}')({ next: chain })), {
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
      uncapped.registerPartial('loop', 'x{{> loop}}');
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
      const hb = setup();
      hb.registerPartial('loop', 'x{{> loop}}');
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
