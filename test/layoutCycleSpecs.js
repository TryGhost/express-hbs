var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var hbs = require('..');
var H = require('./helpers');

// Cycle errors list real paths, so resolve any symlinks above the fixtures.
var root = fs.realpathSync(path.join(__dirname, 'views', 'layoutCycle'));

function file(name) {
  return path.join(root, name);
}

describe('layout cycles', function () {
  // A regression would never call back; fail the test instead of hanging the suite.
  this.timeout(5000);

  function setup(options) {
    var hb = hbs.create();
    var render = hb.express3(Object.assign({ restrictLayoutsTo: root }, options));
    return { hb: hb, render: render };
  }

  function expectCycle(render, filename, locals, layouts, message, done) {
    var start = Date.now();
    render(file(filename), locals, function (err, html) {
      try {
        var elapsed = Date.now() - start;
        assert.ok(err, 'expected an error, got ' + html);
        assert.equal(err.code, 'LAYOUT_CYCLE');
        assert.deepEqual(err.layouts, layouts.map(file));
        assert.equal(err.message, 'Recursive layout inheritance: ' + message);
        assert.ok(elapsed < 1000, 'took ' + elapsed + 'ms');
      } catch (e) {
        return done(e);
      }
      done();
    });
  }

  [false, true].forEach(function (cache) {
    describe(cache ? 'with cache' : 'without cache', function () {
      it('fails on a layout that declares itself as its parent', function (done) {
        var t = setup();
        expectCycle(
          t.render,
          'self/index.hbs',
          { cache: cache },
          ['self/default.hbs', 'self/default.hbs'],
          'default.hbs → default.hbs',
          done,
        );
      });

      it('fails on an indirect cycle and lists it in order', function (done) {
        var t = setup();
        expectCycle(
          t.render,
          'indirect/index.hbs',
          { cache: cache },
          ['indirect/a.hbs', 'indirect/b.hbs', 'indirect/a.hbs'],
          'a.hbs → b.hbs → a.hbs',
          done,
        );
      });

      it('fails on a template that declares itself as its layout', function (done) {
        var t = setup();
        expectCycle(
          t.render,
          'selfPage/index.hbs',
          { cache: cache },
          ['selfPage/index.hbs', 'selfPage/index.hbs'],
          'index.hbs → index.hbs',
          done,
        );
      });

      it('fails on a layout chain that leads back to the template', function (done) {
        var t = setup();
        expectCycle(
          t.render,
          'nested/index.hbs',
          { cache: cache },
          ['nested/index.hbs', 'nested/layouts/base.hbs', 'nested/index.hbs'],
          'index.hbs → layouts/base.hbs → index.hbs',
          done,
        );
      });

      it('treats default, ./default and default.hbs as the same file', function (done) {
        var t = setup();
        expectCycle(
          t.render,
          'spellings/index.hbs',
          { cache: cache },
          ['spellings/default.hbs', 'spellings/base.hbs', 'spellings/default.hbs'],
          'default.hbs → base.hbs → default.hbs',
          done,
        );
      });

      it('fails on a cyclic default layout', function (done) {
        var t = setup({ defaultLayout: file('self/default.hbs') });
        expectCycle(
          t.render,
          'self/plain.hbs',
          { cache: cache },
          ['self/default.hbs', 'self/default.hbs'],
          'default.hbs → default.hbs',
          done,
        );
      });

      it('fails on a cyclic layout passed as a render option', function (done) {
        var t = setup({ viewsDir: root });
        expectCycle(
          t.render,
          'self/plain.hbs',
          { cache: cache, layout: 'indirect/a' },
          ['indirect/a.hbs', 'indirect/b.hbs', 'indirect/a.hbs'],
          'a.hbs → b.hbs → a.hbs',
          done,
        );
      });

      describe('through a symlink', function () {
        var dir;

        // `next` links back to its own directory, so every hop reaches the same file
        // through a new path: index.hbs, next/index.hbs, next/next/index.hbs, ...
        before(function () {
          dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'express-hbs-cycle-')));
          fs.writeFileSync(path.join(dir, 'index.hbs'), '{{!< ./next/index}}\n<main>home</main>\n');
          fs.writeFileSync(path.join(dir, 'page.hbs'), '{{!< ./next/layout}}\n<main>page</main>\n');
          fs.writeFileSync(
            path.join(dir, 'layout.hbs'),
            '{{!< ./next/layout}}\n<b>{{{body}}}</b>\n',
          );
          fs.symlinkSync(dir, path.join(dir, 'next'), 'dir');
        });

        after(function () {
          fs.rmSync(dir, { recursive: true, force: true });
        });

        function expectSymlinkCycle(filename, layouts, message, done) {
          var render = hbs.create().express3({ restrictLayoutsTo: dir });
          var start = Date.now();
          render(path.join(dir, filename), { cache: cache }, function (err, html) {
            try {
              var elapsed = Date.now() - start;
              assert.ok(err, 'expected an error, got ' + html);
              assert.equal(err.code, 'LAYOUT_CYCLE');
              assert.deepEqual(
                err.layouts,
                layouts.map(function (name) {
                  return path.join(dir, name);
                }),
              );
              assert.equal(err.message, 'Recursive layout inheritance: ' + message);
              assert.ok(elapsed < 1000, 'took ' + elapsed + 'ms');
            } catch (e) {
              return done(e);
            }
            done();
          });
        }

        it('fails on a template that reaches itself', function (done) {
          expectSymlinkCycle(
            'index.hbs',
            ['index.hbs', 'index.hbs'],
            'index.hbs → index.hbs',
            done,
          );
        });

        it('fails on a layout that reaches itself', function (done) {
          expectSymlinkCycle(
            'page.hbs',
            ['layout.hbs', 'layout.hbs'],
            'layout.hbs → layout.hbs',
            done,
          );
        });
      });

      it('renders a valid three-level chain', function (done) {
        var t = setup();
        t.render(file('chain/page.hbs'), { cache: cache }, function (err, html) {
          if (err) return done(err);
          assert.equal(H.stripWs(html), '<html><article><main>page</main></article></html>');
          done();
        });
      });

      it('renders a valid chain for concurrent renders on one instance', function (done) {
        var t = setup();
        var pending = 3;
        for (var i = 0; i < 3; i++) {
          t.render(file('chain/page.hbs'), { cache: cache }, function (err, html) {
            if (err) return done(err);
            assert.equal(H.stripWs(html), '<html><article><main>page</main></article></html>');
            if (--pending === 0) done();
          });
        }
      });
    });
  });

  it('caches nothing from a failed chain and still renders valid templates', function (done) {
    var t = setup();
    t.render(file('spellings/index.hbs'), { cache: true }, function (err) {
      try {
        assert.equal(err && err.code, 'LAYOUT_CYCLE');
        Object.keys(t.hb.cache).forEach(function (key) {
          // Only the page template itself may be cached, never a layout stack.
          assert.ok(!Array.isArray(t.hb.cache[key]), 'cached layouts for ' + key);
        });
        assert.ok(!t.hb.cache['layout:' + file('spellings/default.hbs')]);
        assert.ok(!t.hb.cache['layout:' + file('spellings/base.hbs')]);
      } catch (e) {
        return done(e);
      }

      t.render(file('chain/page.hbs'), { cache: true }, function (err, html) {
        if (err) return done(err);
        assert.equal(H.stripWs(html), '<html><article><main>page</main></article></html>');
        assert.ok(Array.isArray(t.hb.cache['layout:' + file('chain/post.hbs')]));
        assert.ok(Array.isArray(t.hb.cache['layout:' + file('chain/default.hbs')]));

        // The failing template still fails on a later render.
        t.render(file('spellings/index.hbs'), { cache: true }, function (err) {
          assert.equal(err && err.code, 'LAYOUT_CYCLE');
          done();
        });
      });
    });
  });

  it('caches a file used as both a page and a layout separately', function (done) {
    var t = setup();
    var post = '<html><article></article></html>';
    var page = '<html><article><main>page</main></article></html>';
    // post.hbs is cached as a page first, then as a layout, then rendered as a page again.
    t.render(file('chain/post.hbs'), { cache: true }, function (err, html) {
      if (err) return done(err);
      assert.equal(H.stripWs(html), post);
      t.render(file('chain/page.hbs'), { cache: true }, function (err, html) {
        if (err) return done(err);
        assert.equal(H.stripWs(html), page);
        t.render(file('chain/post.hbs'), { cache: true }, function (err, html) {
          if (err) return done(err);
          assert.equal(H.stripWs(html), post);
          done();
        });
      });
    });
  });

  it('checks restrictLayoutsTo before detecting the cycle', function (done) {
    var t = setup({ restrictLayoutsTo: file('chain') });
    t.render(file('self/index.hbs'), {}, function (err) {
      assert.ok(err);
      assert.equal(err.code, undefined);
      assert.ok(/does not reside in/.test(err.message), err.message);
      done();
    });
  });

  it('keeps the public cacheLayout(layoutFile, useCache, cb) signature', function (done) {
    var t = setup();
    t.hb.cacheLayout(file('chain/post'), false, function (err, layouts) {
      if (err) return done(err);
      assert.equal(layouts.length, 2);
      t.hb.cacheLayout(file('self/default'), false, function (err) {
        assert.equal(err && err.code, 'LAYOUT_CYCLE');
        done();
      });
    });
  });
});
