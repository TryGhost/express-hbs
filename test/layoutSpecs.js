const request = require('supertest');
const assert = require('assert');
const path = require('path');
const hbs = require('..');

function stripWs(s) {
  return s.replace(/\s+/g, '');
}

function createLocals(which, viewsDir, locals) {
  if (!locals) locals = {};
  const opts = {};
  if (which === 'express3') {
    opts.settings = {
      views: viewsDir,
    };
    opts.cache = process.env.NODE_ENV === 'production';
    opts.settings.views = viewsDir;
    for (let k in locals) {
      if (!locals.hasOwnProperty(k)) continue;
      opts[k] = locals[k];
    }
  }
  return opts;
}

describe('layouts', () => {
  let app;

  beforeEach(() => {
    const example = require('../example/app');
    app = example.create(hbs.create());
  });

  describe('layoutsDir', () => {
    let app;

    beforeEach(() => {
      app = require('../example/app-layoutsDir');
    });

    it('should render layout declared in markup', (done) => {
      request(app)
        .get('/fruits')
        .expect(/DECLARATIVE LAYOUT/, done);
    });

    it('should allow specifying layout in locals without dir', (done) => {
      request(app)
        .get('/veggies')
        .expect(/PROGRAMMATIC LAYOUT/, done);
    });

    it('should still allow specifying layout in locals with dir', (done) => {
      request(app)
        .get('/veggies/explicit-dir')
        .expect(/PROGRAMMATIC LAYOUT/, done);
    });
  });

  describe('options.layout', () => {
    const dirname = __dirname + '/views/disableLayoutDirective';

    it('should process template-specified layout without option', (done) => {
      const render = hbs.create().express3({
        restrictLayoutsTo: dirname,
      });
      const locals = createLocals('express3', dirname);

      render(dirname + '/index.hbs', locals, (err, html) => {
        assert.equal('<dld>dld</dld>', stripWs(html));
        done();
      });
    });

    it('should allow options.layout to be specified', (done) => {
      const render = hbs.create().express3({
        restrictLayoutsTo: dirname,
      });
      const locals = createLocals('express3', dirname, { layout: 'layouts/default' });

      render(dirname + '/aside.hbs', locals, (err, html) => {
        assert.equal('<dld>aside</dld>', stripWs(html));
        done();
      });
    });

    it('should error when using a layout outside of the restrictLayoutsTo', (done) => {
      const render = hbs.create().express3({
        restrictLayoutsTo: path.resolve(path.join(__dirname, '../')),
      });
      const locals = createLocals('express3', dirname, {
        layout: '/Users/egg/Code/Ghost/ghost/core/package.json',
      });

      render(dirname + '/aside.hbs', locals, (err, html) => {
        if (!err) {
          return done(new Error('We expect an error when reading'));
        }
        return done();
      });
    });

    it('should allow a layout inside a relative restrictLayoutsTo', (done) => {
      const render = hbs.create().express3({
        restrictLayoutsTo: path.relative(process.cwd(), dirname),
      });
      const locals = createLocals('express3', dirname, { layout: 'layouts/default' });

      render(dirname + '/aside.hbs', locals, (err, html) => {
        if (err) return done(err);
        assert.equal('<dld>aside</dld>', stripWs(html));
        done();
      });
    });

    it('should error when a layout is in a sibling directory sharing the restrictLayoutsTo prefix', (done) => {
      const restrictLayoutsTo = path.join(dirname, 'lay');
      const render = hbs.create().express3({
        restrictLayoutsTo: restrictLayoutsTo,
      });
      const locals = createLocals('express3', dirname, { layout: 'layouts/default' });

      render(dirname + '/aside.hbs', locals, (err) => {
        assert.ok(err, 'expected an error');
        assert.ok(
          err.message.includes('does not reside in ' + restrictLayoutsTo),
          'unexpected error: ' + err.message,
        );
        done();
      });
    });

    it('should not process template-specified layout when options.layout is falsy', (done) => {
      const render = hbs.create().express3({
        restrictLayoutsTo: dirname,
      });
      const locals = createLocals('express3', dirname, { layout: false });

      render(dirname + '/index.hbs', locals, (err, html) => {
        assert.equal('dld', stripWs(html));
        done();
      });
    });
  });
});
