'use strict';

var assert = require('assert');
var Handlebars = require('handlebars');
var hbs = require('..');
var H = require('./helpers');

function delay(ms, value) {
  return new Promise(function (resolve) {
    setTimeout(function () {
      resolve(value);
    }, ms);
  });
}

describe("asyncHelpers: 'native'", function () {
  var dirname = __dirname + '/views/nativeAsync';

  function create() {
    var hb = hbs.create();
    hb.express4({ viewsDir: dirname, asyncHelpers: 'native' });
    hb.registerHelper('later', function (value) {
      return delay(1, value);
    });
    return hb;
  }

  function compile(hb, source) {
    return hb.handlebars.compile(source);
  }

  function render(hb, file, locals, cb) {
    var engine = hb.express4({ viewsDir: dirname, asyncHelpers: 'native' });
    engine(dirname + '/' + file, H.createLocals('express4', dirname, locals), cb);
  }

  describe('configuration', function () {
    it("defaults to 'legacy' and rejects unknown values", function () {
      var hb = hbs.create();
      hb.express4();
      assert.equal(hb._options.asyncHelpers, 'legacy');
      ['Native', true, null, 1].forEach(function (value) {
        assert.throws(function () {
          hbs.create().express4({ asyncHelpers: value });
        }, /asyncHelpers must be 'legacy' or 'native'/);
      });
    });

    it('refuses legacy mode on a Handlebars environment set up for native mode', function () {
      var hb = hbs.create();
      hb.express4({ asyncHelpers: 'native' });
      assert.throws(function () {
        hb.express4({ asyncHelpers: 'legacy' });
      }, /Use a separate instance/);
      // A separate instance is unaffected.
      hbs.create().express4({ asyncHelpers: 'legacy' });
    });

    it('sets up a Handlebars environment passed as the handlebars option', function () {
      var env = Handlebars.create();
      var hb = hbs.create();
      hb.express4({ handlebars: env, asyncHelpers: 'native' });
      env.registerHelper('later', function (value) {
        return delay(1, value);
      });
      return env
        .compile('{{later "x"}}')({})
        .then(function (html) {
          assert.equal(html, 'x');
        });
    });
  });

  describe('rendering', function () {
    it('returns a string synchronously when nothing is async', function () {
      var hb = create();
      hb.registerHelper('upper', function (s) {
        return s.toUpperCase();
      });
      var html = compile(hb, '{{#each items}}{{upper this}}{{/each}}')({ items: ['a', 'b'] });
      assert.equal(html, 'AB');
    });

    it('lets plain registerHelper helpers return promises', function () {
      var hb = create();
      return compile(
        hb,
        '{{later "a"}}{{#if (later false)}}x{{else}}{{later "b"}}{{/if}}',
      )({}).then(function (html) {
        assert.equal(html, 'ab');
      });
    });

    it('runs independent async helpers concurrently', function () {
      var hb = create();
      var running = 0;
      var maxRunning = 0;
      hb.registerHelper('slow', function (value) {
        running++;
        maxRunning = Math.max(maxRunning, running);
        return delay(20, value).then(function (v) {
          running--;
          return v;
        });
      });
      return compile(
        hb,
        '{{slow 1}}{{#each items}}{{slow this}}{{/each}}',
      )({
        items: [2, 3, 4],
      }).then(function (html) {
        assert.equal(html, '1234');
        assert.equal(maxRunning, 4);
      });
    });

    it('renders through the engine', function (done) {
      render(create(), 'index.hbs', { items: ['a', '<'] }, function (err, html) {
        if (err) return done(err);
        assert.equal(html.trim(), 'a&lt;|<b>');
        done();
      });
    });

    it('waits for promised hash values', function () {
      var hb = create();
      hb.registerHelper('greet', function (options) {
        return options.hash.greeting + ' ' + options.hash.name;
      });
      return compile(
        hb,
        '{{greet greeting="hi" name=(later "ann")}}',
      )({}).then(function (html) {
        assert.equal(html, 'hi ann');
      });
    });

    it('renders a partial with a promised context, keeping its indentation', function () {
      var hb = create();
      hb.registerPartial('card', '<p>{{name}}</p>\n<p>{{later name}}</p>\n');
      var source = '<div>\n  {{> card (later person)}}\n</div>';
      return compile(
        hb,
        source,
      )({ person: { name: 'ann' } }).then(function (html) {
        assert.equal(html, '<div>\n  <p>ann</p>\n  <p>ann</p>\n</div>');
      });
    });

    it('renders inline partials that contain async helpers', function () {
      var hb = create();
      var source =
        '{{#*inline "item"}}<{{later this}}>{{/inline}}{{#each items}}{{> item}}{{/each}}';
      return compile(
        hb,
        source,
      )({ items: ['a', 'b'] }).then(function (html) {
        assert.equal(html, '<a><b>');
      });
    });
  });

  describe('each', function () {
    var source =
      '{{#each items}}{{@key}}={{later this}}{{#if @first}}^{{/if}}{{#if @last}}${{/if}};{{else}}empty{{/each}}';

    [
      ['arrays', ['a', 'b'], '0=a^;1=b$;'],
      ['objects', { x: 'a', y: 'b' }, 'x=a^;y=b$;'],
      ['iterables', new Set(['a', 'b']), '0=a^;1=b$;'],
      ['empty arrays', [], 'empty'],
      ['missing values', undefined, 'empty'],
    ].forEach(function (testCase) {
      it('iterates ' + testCase[0], function () {
        return Promise.resolve(compile(create(), source)({ items: testCase[1] })).then(
          function (html) {
            assert.equal(html, testCase[2]);
          },
        );
      });
    });

    it('calls a function context and iterates its result', function () {
      var context = {
        items: function () {
          return ['a'];
        },
      };
      return compile(
        create(),
        source,
      )(context).then(function (html) {
        assert.equal(html, '0=a^$;');
      });
    });
  });

  describe('block helpers', function () {
    it('freezes @data for blocks that render after the helper loop moved on', function () {
      var hb = create();
      // Reuses one frame across iterations, like Handlebars' own each.
      hb.registerHelper('loop', function (items, options) {
        var data = hb.handlebars.createFrame(options.data);
        var parts = [];
        for (var i = 0; i < items.length; i++) {
          data.index = i;
          parts.push(options.fn(items[i], { data: data }));
        }
        return hb.joinOutput(parts);
      });
      var source = '{{#loop items}}{{#if (later true)}}{{@index}}{{/if}}{{/loop}}';
      return compile(
        hb,
        source,
      )({ items: [1, 2, 3] }).then(function (html) {
        assert.equal(html, '012');
      });
    });

    it('keeps an own __proto__ key in a frozen @data frame as a plain property', function () {
      var hb = create();
      hb.registerHelper('withFrame', function (options) {
        // JSON.parse creates an own "__proto__" property instead of setting the prototype.
        var data = JSON.parse('{"__proto__": {"injected": "polluted"}}');
        return options.fn(this, { data: data });
      });
      hb.registerHelper('inspectFrame', function (value, options) {
        var data = options.data;
        return [
          Object.getPrototypeOf(data) === Object.prototype,
          Object.prototype.hasOwnProperty.call(data, '__proto__'),
          String(data.injected),
        ].join('|');
      });
      // The promised argument makes runtime.call snapshot the frame before invoking.
      var source = '{{#withFrame}}{{inspectFrame (later 1)}}{{/withFrame}}';
      return compile(
        hb,
        source,
      )({}).then(function (html) {
        assert.equal(html, 'true|true|undefined');
      });
    });

    it('fails the render when a block helper concatenates async block output', function (done) {
      var hb = create();
      hb.registerHelper('concat', function (times, options) {
        var out = '';
        for (var i = 0; i < times; i++) out += options.fn(this);
        return out;
      });
      render(hb, 'concat.hbs', {}, function (err) {
        assert.ok(err);
        assert.ok(err.message.indexOf('was used as a string') >= 0, err.message);
        assert.ok(err.message.indexOf('hbs.joinOutput') >= 0, err.message);
        done();
      });
    });

    it('still lets block helpers concatenate block output that is not async', function () {
      var hb = create();
      hb.registerHelper('concat', function (times, options) {
        var out = '';
        for (var i = 0; i < times; i++) out += options.fn(this);
        return out;
      });
      assert.equal(compile(hb, '{{#concat 2}}x{{/concat}}')({}), 'xx');
    });

    it('resolves a SafeString wrapping async block output', function () {
      var hb = create();
      hb.registerHelper('wrap', function (options) {
        return new hb.SafeString(options.fn(this));
      });
      var source = '{{#wrap}}<b>{{/wrap}}|{{#wrap}}<{{later "x"}}>{{/wrap}}';
      return compile(
        hb,
        source,
      )({}).then(function (html) {
        assert.equal(html, '<b>|<x>');
      });
    });

    it('lets mapOutput transform async block output', function () {
      var hb = create();
      hb.registerHelper('length', function (options) {
        return hb.mapOutput(options.fn(this), function (html) {
          return html.length;
        });
      });
      return compile(
        hb,
        '{{#length}}{{later "abc"}}{{/length}}',
      )({}).then(function (html) {
        assert.equal(html, '3');
      });
    });
  });

  describe('render callback', function () {
    // Mocha reports uncaught exceptions as failures; take them over for this test.
    it('lets an exception thrown by the callback surface instead of swallowing it', function (done) {
      var mochaListeners = process.listeners('uncaughtException');
      process.removeAllListeners('uncaughtException');
      function restore() {
        process.removeAllListeners('uncaughtException');
        mochaListeners.forEach(function (listener) {
          process.on('uncaughtException', listener);
        });
      }
      process.once('uncaughtException', function (err) {
        restore();
        try {
          assert.equal(err.message, 'from callback');
        } catch (e) {
          return done(e);
        }
        done();
      });
      render(create(), 'index.hbs', { items: ['a'] }, function () {
        throw new Error('from callback');
      });
    });
  });
});
