'use strict';

const request = require('supertest');
const assert = require('assert');
const express = require('express');
const hbs = require('..');

describe('multiple directories', () => {
  let app;

  beforeEach(() => {
    app = express();
    app.engine(
      'hbs',
      hbs.express3({
        restrictLayoutsTo: './test/views/multiple',
      }),
    );
    app.set('view engine', 'hbs');
    app.get('/test1', (req, res) => {
      res.render('test1');
    });
    app.get('/test2', (req, res) => {
      res.render('test2');
    });
    app.get('/collide', (req, res) => {
      res.render('collide');
    });
    app.get('/error', (req, res) => {
      res.render('error');
    });
  });

  it('should handle single folder', (done) => {
    app.set('views', './test/views/multiple/views1');
    request(app)
      .get('/test1')
      .end((err, res) => {
        assert.ifError(err);
        const expected = '<h1>test1</h1>\n';
        assert.equal(res.text, expected);
        done();
      });
  });

  it('should handle multiple folders', (done) => {
    app.set('views', ['./test/views/multiple/views1', './test/views/multiple/views2']);
    request(app)
      .get('/test2')
      .end((err, res) => {
        assert.ifError(err);
        const expected = '<h1>test2</h1>\n';
        assert.equal(res.text, expected);
        done();
      });
  });

  describe('should handle multiple folders in specific order', () => {
    it('views1, views2', (done) => {
      app.set('views', ['./test/views/multiple/views1', './test/views/multiple/views2']);
      request(app)
        .get('/collide')
        .end((err, res) => {
          assert.ifError(err);
          const expected = '<h1>collide1</h1>\n';
          assert.equal(res.text, expected);
          done();
        });
    });

    it('views2, views1', (done) => {
      app.set('views', ['./test/views/multiple/views2', './test/views/multiple/views1']);
      request(app)
        .get('/collide')
        .end((err, res) => {
          assert.ifError(err);
          const expected = '<h1>collide2</h1>\n';
          assert.equal(res.text, expected);
          done();
        });
    });
  });

  describe('should report the filename in error', () => {
    it('should report from first folder', (done) => {
      app.set('views', ['./test/views/multiple/views1', './test/views/multiple/views2']);
      app.use((err, req, res, next) => {
        res.status(500).send(err.stack);
      });

      request(app)
        .get('/error')
        .end((err, res) => {
          assert.ifError(err);
          assert(res.error.text.indexOf('views1/error.hbs]') > 0);
          done();
        });
    });

    it('should report from second folder', (done) => {
      app.set('views', ['./test/views/multiple/views2', './test/views/multiple/views1']);
      app.use((err, req, res, next) => {
        res.status(500).send(err.stack);
      });

      request(app)
        .get('/error')
        .end((err, res) => {
          assert.ifError(err);
          assert(res.error.text.indexOf('views2/error.hbs]') > 0);
          done();
        });
    });
  });
});
