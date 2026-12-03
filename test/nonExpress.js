const assert = require('assert');
const hbs = require('..');
const H = require('./helpers');

describe('non-express', () => {
  describe('viewsDir', () => {
    const dirname = __dirname + '/views/viewsDir';

    it('should use viewsDir options', (done) => {
      const render = hbs.create().express3({
        viewsDir: dirname,
        restrictLayoutsTo: dirname,
      });
      const locals = H.createLocals('express3', dirname);

      render(dirname + '/sub/directive.hbs', locals, (err, html) => {
        assert.equal('<vd>directive</vd>', H.stripWs(html));
        done();
      });
    });

    it('should work with layoutsDir', (done) => {
      const render = hbs.create().express3({
        viewsDir: dirname,
        layoutsDir: dirname + '/layouts',
        restrictLayoutsTo: dirname,
      });
      const locals = H.createLocals('express3', dirname, { layout: 'default.hbs' });

      render(dirname + '/sub/lay.hbs', locals, (err, html) => {
        assert.equal('<vd>lay</vd>', H.stripWs(html));
        done();
      });
    });

    it('should fall back to viewsDir when locals have no settings', (done) => {
      const render = hbs.create().express3({
        viewsDir: dirname,
        layoutsDir: dirname + '/layouts',
        restrictLayoutsTo: dirname,
      });

      render(dirname + '/sub/lay.hbs', { layout: 'default.hbs' }, (err, html) => {
        if (err) return done(err);
        assert.equal('<vd>lay</vd>', H.stripWs(html));
        done();
      });
    });
  });
});
