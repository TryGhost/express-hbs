const assert = require('assert');
const hbs = require('..');
const path = require('path');
const H = require('./helpers');
const fs = require('fs');

describe('options', () => {
  const dirname = path.join(__dirname, 'views/beautify');

  it('should pretty print HTML', (done) => {
    const hb = hbs.create();
    const render = hb.express3({ beautify: true, restrictLayoutsTo: dirname });
    const locals = H.createLocals('express3', dirname, {});

    render(dirname + '/index.hbs', locals, (err, html) => {
      assert.ifError(err);
      const expected = fs.readFileSync(dirname + '/expected.hbs', 'utf8');
      assert.equal(html.trim(), expected.trim());
      done();
    });
  });
});
