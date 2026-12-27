const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const expressHbs = require('..');

describe('layout extensions and named blocks', function () {
  let dir;

  beforeEach(function () {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'express-hbs-'));
  });

  afterEach(function () {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function write(name, source) {
    fs.writeFileSync(path.join(dir, name), source);
  }

  function renderer(options = {}) {
    const render = expressHbs.create().express4({ restrictLayoutsTo: dir, ...options });
    return promisify(render).bind(null, path.join(dir, 'index.hbs'));
  }

  for (const name of ['constructor', 'toString', '__proto__']) {
    it(`treats an undefined ${name} block as missing`, async function () {
      write('index.hbs', `[{{block "${name}"}}]{{#block "${name}"}}fallback{{/block}}`);
      assert.equal(await renderer()({}), '[]fallback');
    });

    it(`preserves content explicitly assigned to ${name}`, async function () {
      write(
        'index.hbs',
        `{{!< base}}{{#contentFor "${name}"}}one{{/contentFor}}{{#contentFor "${name}"}}two{{/contentFor}}`,
      );
      write('base.hbs', `[{{block "${name}"}}]`);
      assert.equal(await renderer()({}), '[one\ntwo]');
    });
  }

  it('renders nested extensionless and explicit layouts with fresh blocks on cache hits', async function () {
    write('index.hbs', '{{!< inner}}{{#contentFor "title"}}{{title}}{{/contentFor}}body');
    write('inner.hbs', '{{!< outer.hbs}}[{{{body}}}]');
    write('outer.hbs', '{{block "title"}}{{{body}}}');
    const render = renderer();
    assert.equal(await render({ cache: true, title: 'First' }), 'First[body]');
    assert.equal(await render({ cache: true, title: 'Next' }), 'Next[body]');
  });

  it('uses the configured extension for default layouts', async function () {
    write('index.hbs', 'body');
    write('base.tpl', '[{{{body}}}]');
    const render = renderer({ defaultLayout: path.join(dir, 'base'), extname: '.tpl' });
    assert.equal(await render({}), '[body]');
  });

  it('accepts explicit and implicit layouts with a multi-dot extension', async function () {
    write('index.hbs', '{{!< inner.server.view.html}}body');
    write('inner.server.view.html', '{{!< outer}}[{{{body}}}]');
    write('outer.server.view.html', '({{{body}}})');
    assert.equal(await renderer({ extname: '.server.view.html' })({}), '([body])');
  });

  for (const source of ['default', 'page', 'parent', 'render option']) {
    it(`rejects a non-template ${source} layout`, async function () {
      write('data.json', '{}');
      write('index.hbs', 'body');
      const options = {};
      const locals = {};
      if (source === 'default') {
        options.defaultLayout = path.join(dir, 'data.json');
      } else if (source === 'page') {
        write('index.hbs', '{{!< data.json}}');
      } else if (source === 'parent') {
        write('index.hbs', '{{!< base}}');
        write('base.hbs', '{{!< data.json}}');
      } else {
        locals.layout = './data.json';
      }
      await assert.rejects(renderer(options)(locals), /Invalid layout extension/);
    });
  }

  it('keeps extensionless layouts inside the theme directory', async function () {
    write('index.hbs', '{{!< ../outside}}');
    await assert.rejects(renderer()({}), /does not reside/);
  });

  it('detects cycles across implicit and explicit extensions', async function () {
    write('index.hbs', '{{!< base}}');
    write('base.hbs', '{{!< index.hbs}}');
    await assert.rejects(renderer()({}), { code: 'LAYOUT_CYCLE' });
  });
});
