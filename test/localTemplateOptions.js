'use strict';
const assert = require('assert');
const path = require('path');
const hbs = require('..');
const H = require('./helpers');

describe('local template options', () => {
  const dirname = path.join(__dirname, 'localTemplateOptions');

  describe('express3', () => {
    it('merges res.locals._templateOptions with the self._templateOptions', (done) => {
      const instance = hbs.create();
      const render = instance.express3({
        restrictLayoutsTo: dirname,
      });
      instance.updateTemplateOptions({
        data: {
          greeting: 'Hello,',
          firstName: 'Freddy',
          lastName: 'Krueger',
        },
      });

      const locals = H.createLocals('express3', dirname, {
        _templateOptions: {
          data: {
            lastName: 'Mercury',
          },
        },
      });

      render(path.join(dirname, 'template.hbs'), locals, (err, html) => {
        assert.ifError(err);
        assert.strictEqual(H.stripWs(html), H.stripWs('Hello, Freddy Mercury'));
        done(err);
      });
    });

    it('removes _templateOptions from the locals data', (done) => {
      const instance = hbs.create();
      const render = instance.express3({
        restrictLayoutsTo: dirname,
      });
      instance.updateTemplateOptions({
        data: {
          greeting: 'Hello,',
          firstName: 'Freddy',
          lastName: 'Krueger',
        },
      });

      const locals = H.createLocals('express3', dirname, {
        _templateOptions: {
          data: {
            lastName: 'Mercury',
          },
        },
      });

      render(path.join(dirname, 'data-access-template.hbs'), locals, (err, html) => {
        assert.ifError(err);
        assert.strictEqual(H.stripWs(html), H.stripWs(''));
        done(err);
      });
    });
  });

  describe('express4', () => {
    it('merges res.locals._templateOptions with the self._templateOptions', (done) => {
      const instance = hbs.create();
      const render = instance.express4({
        restrictLayoutsTo: dirname,
      });
      instance.updateTemplateOptions({
        data: {
          greeting: 'Hello,',
          firstName: 'Freddy',
          lastName: 'Krueger',
        },
      });

      const locals = H.createLocals('express4', dirname, {
        _templateOptions: {
          data: {
            lastName: 'Mercury',
          },
        },
      });

      render(path.join(dirname, 'template.hbs'), locals, (err, html) => {
        assert.ifError(err);
        assert.strictEqual(H.stripWs(html), H.stripWs('Hello, Freddy Mercury'));
        done(err);
      });
    });

    it('removes _templateOptions from the locals data', (done) => {
      const instance = hbs.create();
      const render = instance.express3({
        restrictLayoutsTo: dirname,
      });
      instance.updateTemplateOptions({
        data: {
          greeting: 'Hello,',
          firstName: 'Freddy',
          lastName: 'Krueger',
        },
      });

      const locals = H.createLocals('express3', dirname, {
        _templateOptions: {
          data: {
            lastName: 'Mercury',
          },
        },
      });

      render(path.join(dirname, 'data-access-template.hbs'), locals, (err, html) => {
        assert.ifError(err);
        assert.strictEqual(H.stripWs(html), H.stripWs(''));
        done(err);
      });
    });
  });
});
