const assert = require('assert');
const hbs = require('..');
const H = require('./helpers');

describe('helpers', () => {
  describe('sync', () => {
    const dirname = __dirname + '/views/helpers';

    function sync(s, options) {
      return new hbs.SafeString('-sync-' + s);
    }

    it('should register functions', (done) => {
      const hb = hbs.create();
      hb.registerHelper('sync', sync);
      const render = hb.express3({
        viewsDir: dirname,
        restrictLayoutsTo: dirname,
      });
      const locals = H.createLocals('express3', dirname);

      render(dirname + '/home/index.hbs', locals, (err, html) => {
        assert.equal('<default>index-sync-index</default>', H.stripWs(html));
        done();
      });
    });
  });

  describe('async', () => {
    const dirname = __dirname + '/views/helpers';
    it('should register functions', (done) => {
      const hb = hbs.create();
      function async(s, cb) {
        setTimeout(
          () => {
            cb(new hb.SafeString('-async-' + s));
          },
          Math.floor(Math.random() * 10 + 1),
        );
      }
      hb.registerAsyncHelper('async', async);

      const render = hb.express3({
        viewsDir: dirname,
        restrictLayoutsTo: dirname,
      });
      const locals = H.createLocals('express3', dirname);

      render(dirname + '/home/async.hbs', locals, (err, html) => {
        assert.equal(
          '<default>asynctemplate-async-foo-async-bar-async-bah-async-baz</default>',
          H.stripWs(html),
        );
        done();
      });
    });
  });
});
