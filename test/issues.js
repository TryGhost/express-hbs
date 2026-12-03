'use strict';
const assert = require('assert');
const hbs = require('..');
const path = require('path');
const H = require('./helpers');

describe('issue-22 template', () => {
  const dirname = path.join(__dirname, 'issues/22');

  it('should use multiple layouts with caching', (done) => {
    const render = hbs.create().express3({
      restrictLayoutsTo: dirname,
    });
    const locals1 = H.createLocals('express3', dirname, { layout: 'layout1', cache: true });
    const locals2 = H.createLocals('express3', dirname, { layout: 'layout2', cache: true });

    render(dirname + '/template.hbs', locals1, (err, html) => {
      assert.ifError(err);
      assert.equal('<layout1>template</layout1>', H.stripWs(html));
      render(dirname + '/template.hbs', locals2, (err, html) => {
        assert.ifError(err);
        assert.equal('<layout2>template</layout2>', H.stripWs(html));
        done();
      });
    });
  });
});

describe('issue-23', () => {
  const dirname = path.join(__dirname, 'issues/23');

  it('should not pass an empty or missing partial to handlebars', (done) => {
    const render = hbs.create().express3({
      partialsDir: [dirname + '/partials'],
      restrictLayoutsTo: dirname,
    });

    function check(err, html) {
      assert.ifError(err);
      assert.equal('<html>Hello</html>', H.stripWs(html));
      done();
    }
    const result = render(
      dirname + '/index.hbs',
      { cache: true, settings: { views: dirname + '/views' } },
      check,
    );
  });

  it('should handle empty string', (done) => {
    const render = hbs.create().express3({
      partialsDir: [dirname + '/partials'],
      restrictLayoutsTo: dirname,
    });

    function check(err, html) {
      assert.ifError(err);
      assert.equal('', H.stripWs(html));
      done();
    }
    const result = render(
      dirname + '/empty.hbs',
      { cache: true, settings: { views: dirname + '/views' } },
      check,
    );
  });

  it('should register empty partial', (done) => {
    const hb = hbs.create();
    const render = hb.express3({
      partialsDir: [dirname + '/partials'],
      restrictLayoutsTo: dirname,
    });
    hb.handlebars.registerPartial('emptyPartial', '');

    let pass = 0;
    function check(err, html) {
      pass++;
      assert.ifError(err);
      assert.equal('foo', H.stripWs(html));
      if (pass < 3) {
        doIt();
      } else {
        done();
      }
    }
    function doIt() {
      render(
        dirname + '/emptyPartial.hbs',
        { cache: true, settings: { views: dirname + '/views' } },
        check,
      );
    }
    doIt();
  });

  it('should register partial that results in empty string (comment)', (done) => {
    const hb = hbs.create();
    const render = hb.express3({
      partialsDir: [dirname + '/partials'],
      restrictLayoutsTo: dirname,
    });
    // this fails
    //hb.handlebars.registerPartial('emptyComment', '{{! just a comment}}');
    hb.registerPartial('emptyComment', '{{! just a comment}}');

    let pass = 0;
    function check(err, html) {
      pass++;
      assert.ifError(err);
      assert.equal('foo', H.stripWs(html));
      if (pass < 3) {
        doIt();
      } else {
        done();
      }
    }
    function doIt() {
      render(
        dirname + '/emptyComment.hbs',
        { cache: true, settings: { views: dirname + '/views' } },
        check,
      );
    }
    doIt();
  });
});

describe('issue-21', () => {
  const dirname = path.join(__dirname, 'issues/21');
  const render = hbs.create().express3({
    layoutsDir: dirname + '/views/layouts',
    restrictLayoutsTo: dirname,
  });

  it('should allow specifying layouts without the parent dir', (done) => {
    function check(err, html) {
      assert.ifError(err);
      assert.equal('<html>index</html>', H.stripWs(html));
      done();
    }

    const options = { cache: true, layout: 'default', settings: { views: dirname + '/views' } };
    const result = render(dirname + '/views/index.hbs', options, check);
  });

  it('should allow specifying layouts without the parent dir in a sub view', (done) => {
    function check(err, html) {
      assert.ifError(err);
      assert.equal('<html>sub</html>', H.stripWs(html));
      done();
    }

    const options = { cache: true, layout: 'default', settings: { views: dirname + '/views' } };
    const result = render(dirname + '/views/sub/sub.hbs', options, check);
  });

  it('should treat layouts that start with "." relative to template', (done) => {
    function check(err, html) {
      assert.ifError(err);
      assert.equal('<relative>sub</relative>', H.stripWs(html));
      done();
    }

    const options = {
      cache: true,
      layout: './relativeLayout',
      settings: { views: dirname + '/views' },
    };
    const result = render(dirname + '/views/sub/sub.hbs', options, check);
  });

  it('should allow layouts in subfolders', (done) => {
    function check(err, html) {
      assert.ifError(err);
      assert.equal('<sub>useLayoutInDir</sub>', H.stripWs(html));
      done();
    }

    const options = { cache: true, layout: 'sub/child', settings: { views: dirname + '/views' } };
    const result = render(dirname + '/views/useLayoutInDir.hbs', options, check);
  });

  it('should treat layouts relative to views directory if layoutsDir is not passed', (done) => {
    const dirname = path.join(__dirname, 'issues/21');
    const render = hbs.create().express3({
      restrictLayoutsTo: dirname,
    });

    function check(err, html) {
      assert.ifError(err);
      assert.equal('<sub>sub</sub>', H.stripWs(html));
      done();
    }

    const options = {
      cache: true,
      layout: 'layouts/sub/child',
      settings: { views: dirname + '/views' },
    };
    const result = render(dirname + '/views/sub/sub.hbs', options, check);
  });
});

describe('issue-49', () => {
  const dirname = path.join(__dirname, 'issues/49');

  it('should report filename with error', (done) => {
    const hb = hbs.create();
    const render = hb.express3({
      restrictLayoutsTo: dirname,
    });
    const locals = H.createLocals('express3', dirname, {});
    render(dirname + '/error.hbs', locals, (err, html) => {
      assert(err.stack.indexOf('[error.hbs]') > 0);
      done();
    });
  });

  it('should report relative filename with error', (done) => {
    const hb = hbs.create();
    const render = hb.express3({
      restrictLayoutsTo: dirname,
    });
    const locals = H.createLocals('express3', dirname, {});
    render(dirname + '/front/error.hbs', locals, (err, html) => {
      assert(err.stack.indexOf('[front/error.hbs]') > 0);
      done();
    });
  });

  it('should report filename with partial error', (done) => {
    const hb = hbs.create();
    const render = hb.express3({
      partialsDir: dirname + '/partials',
      restrictLayoutsTo: dirname,
    });
    const locals = H.createLocals('express3', dirname, {});
    render(dirname + '/partial.hbs', locals, (err, html) => {
      assert(err.stack.indexOf('[partial.hbs]') > 0);
      done();
    });
  });

  it('should report filename with layout error', (done) => {
    const hb = hbs.create();
    const render = hb.express3({
      partialsDir: dirname + '/partials',
      restrictLayoutsTo: dirname,
    });
    const locals = H.createLocals('express3', dirname, {});
    render(dirname + '/index.hbs', locals, (err, html) => {
      assert(err.stack.indexOf('[layouts/default.hbs]') > 0);
      done();
    });
  });
});

describe('issue-53', () => {
  const dirname = path.join(__dirname, 'issues/53');

  it('should use block with async helpers', (done) => {
    const hb = hbs.create();
    let res = 0;
    hb.registerAsyncHelper('weird', (_, resultcb) => {
      setTimeout(() => {
        resultcb(++res);
      }, 1);
    });
    const render = hb.express3({
      restrictLayoutsTo: dirname,
    });
    const locals = H.createLocals('express3', dirname, {});
    render(dirname + '/index.hbs', locals, (err, html) => {
      assert.ifError(err);
      assert.ok(html.indexOf('__aSyNcId_') < 0);
      done();
    });
  });
});

describe('issue-59', () => {
  const dirname = __dirname + '/issues/59';
  it('should escape or not', (done) => {
    const hb = hbs.create();

    function async(s, cb) {
      cb('<strong>' + s + '</strong>');
    }

    hb.registerAsyncHelper('async', async);

    const render = hb.express3({
      viewsDir: dirname,
      restrictLayoutsTo: dirname,
    });
    const locals = H.createLocals('express3', dirname);

    render(dirname + '/index.hbs', locals, (err, html) => {
      assert.equal(H.stripWs(html), '&lt;strong&gt;foo&lt;/strong&gt;<strong>foo</strong>');
      done();
    });
  });
  it('should not escape SafeString', (done) => {
    const hb = hbs.create();

    function async(s, cb) {
      cb(new hb.SafeString('<em>' + s + '</em>'));
    }

    hb.registerAsyncHelper('async', async);

    const render = hb.express3({
      viewsDir: dirname,
      restrictLayoutsTo: dirname,
    });
    const locals = H.createLocals('express3', dirname);

    render(dirname + '/index.hbs', locals, (err, html) => {
      assert.equal(H.stripWs(html), '<em>foo</em><em>foo</em>');
      done();
    });
  });
});

describe('issue-73', () => {
  const dirname = path.join(__dirname, 'issues/73');
  it('should allow compile options', (done) => {
    const hb = hbs.create();
    const render = hb.express3({
      viewsDir: dirname,
      partialsDir: dirname + '/partials',
      restrictLayoutsTo: dirname,
      onCompile: (eh, source, filename) => {
        let options;
        if (filename && filename.indexOf('partials')) {
          options = { preventIndent: true };
        }
        return eh.handlebars.compile(source, options);
      },
    });

    const locals = H.createLocals('express3', dirname);
    render(dirname + '/index.hbs', locals, (err, html) => {
      if (err) return console.log('error', err);

      assert.ifError(err);
      assert.ok(html.match(/^Hello/m));
      assert.ok(html.match(/^second line/m));
      done();
    });
  });
});

describe('issue-62', () => {
  const dirname = path.join(__dirname, 'issues/62');

  it('should provide options for async helpers', (done) => {
    const hb = hbs.create();

    function async(c, o, cb) {
      if (o.hash.type === 'em') {
        cb('<em>' + c + '</em>');
      } else {
        cb('<strong>' + c + '</strong>');
      }
    }

    hb.registerAsyncHelper('async', async);

    const render = hb.express3({
      viewsDir: dirname,
      restrictLayoutsTo: dirname,
    });
    const locals = H.createLocals('express3', dirname);

    render(dirname + '/basic.hbs', locals, (err, html) => {
      assert.equal(H.stripWs(html), '&lt;strong&gt;foo&lt;/strong&gt;&lt;em&gt;foo&lt;/em&gt;');
      done();
    });
  });

  it('should allow for block async helpers', (done) => {
    const hb = hbs.create();

    function async(c, o, cb) {
      this.output = c;

      if (o.hash.inverse === 'true') {
        cb(o.inverse(this));
      } else {
        cb(o.fn(this));
      }
    }

    hb.registerAsyncHelper('async', async);

    const render = hb.express3({
      viewsDir: dirname,
      restrictLayoutsTo: dirname,
    });
    const locals = H.createLocals('express3', dirname);

    render(dirname + '/block.hbs', locals, (err, html) => {
      assert.equal(H.stripWs(html), '<p>GoodbyeWorld</p><p>HelloHandlebars</p>');
      done();
    });
  });
});

describe('issue-76', () => {
  const dirname = path.join(__dirname, 'issues/76');

  it('should allow cachePartials to be called independently of render', (done) => {
    const hb = hbs.create();

    const render = hb.express3({
      partialsDir: dirname,
      restrictLayoutsTo: dirname,
    });

    hb.cachePartials((err) => {
      assert.ifError(err);
      assert.ok(true);
      done();
    });
  });
});

describe('issue-84', () => {
  const dirname = path.join(__dirname, 'issues/84');

  it('should render deeply nested partials', (done) => {
    const render = hbs.create().express3({
      partialsDir: [dirname + '/partials'],
      restrictLayoutsTo: dirname,
    });

    function check(err, html) {
      if (err) {
        done(err);
      }
      assert.equal('<div>Testing3levelsdown</div>', H.stripWs(html));
      done();
    }

    render(dirname + '/index.hbs', { cache: true, settings: { views: dirname + '/views' } }, check);
  });
});

describe('issue-144', () => {
  const dirname = path.join(__dirname, 'issues/144');

  it("should repalce with async helpers even special string like $'", (done) => {
    const hb = hbs.create();
    hb.registerAsyncHelper('special_string', (_, resultcb) => {
      setTimeout(() => {
        resultcb(new hbs.SafeString("<p><code>'$example$'</code> abcd</p>"));
      }, 1);
    });
    const render = hb.express3({
      restrictLayoutsTo: dirname,
    });
    const locals = H.createLocals('express3', dirname, {});
    render(dirname + '/index.hbs', locals, (err, html) => {
      assert.equal("<div><p><code>'$example$'</code> abcd</p></div>\n", html);
      done();
    });
  });
});

describe('issue-153', () => {
  const dirname = path.join(__dirname, 'issues/153');
  it('should concat contentFor blocks with newline', (done) => {
    const check = (err, html) => {
      if (err) {
        done(err);
      }
      assert.equal('1\n2', html.trim());
      done();
    };
    const hb = hbs.create();
    const render = hb.express3({
      restrictLayoutsTo: dirname,
    });
    const locals = H.createLocals('express3', dirname, {});
    render(dirname + '/index.hbs', locals, check);
  });
});
