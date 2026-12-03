const request = require('supertest');
const assert = require('assert');
const hbs = require('..');

describe('express-hbs', () => {
  describe('defaults', () => {
    let app;

    beforeEach(() => {
      const example = require('../example/app');
      app = example.create(hbs.create());
    });

    it('should render using default layout', (done) => {
      request(app)
        .get('/')
        .expect(/DEFAULT LAYOUT/, done);
    });

    it('should render layout declared in markup', (done) => {
      request(app)
        .get('/fruits')
        .expect(/DECLARATIVE LAYOUT/, done);
    });

    it('should render nested declarative layouts correctly', (done) => {
      request(app)
        .get('/fruits/apple')
        .expect(/DECLARATIVE LAYOUT/)
        .expect(/NESTED LAYOUT/, done);
    });

    it('should render layout specified as locals', (done) => {
      request(app)
        .get('/veggies')
        .expect(/PROGRAMMATIC LAYOUT/, done);
    });

    it('should render nested layouts correctly when first layout is specified as locals', (done) => {
      request(app)
        .get('/veggies/carrot')
        .expect(/PROGRAMMATIC LAYOUT/)
        .expect(/NESTED LAYOUT/, done);
    });

    it('should render partial', (done) => {
      request(app)
        .get('/veggies')
        .expect(/jquery\.js/)
        .expect(/Other partial/, done);
    });

    it('should render sub partial', (done) => {
      request(app)
        .get('/veggies')
        .expect(/just a comment/, done);
    });

    it('should render block', (done) => {
      request(app)
        .get('/')
        .expect(/color: blue/, done);
    });

    it('should render block default content', (done) => {
      request(app)
        .get('/')
        .expect(/Default block content/, done);
    });

    it('should render block content instead of default content when contentFor is declared', (done) => {
      request(app)
        .get('/replace')
        .expect(/Non-default block content/, done);
    });

    it('should replace {{body}}', (done) => {
      request(app)
        .get('/')
        .expect(/Vegetables/, done);
    });
  });

  describe('instances', () => {
    it('should create isolated instances', () => {
      const hbs2 = hbs.create();
      const hbs3 = hbs.create();

      assert(hbs !== hbs2 && hbs !== hbs3 && hbs2 !== hbs3);
    });
  });

  describe('compile', () => {
    it('should pad a template that ends with its only closing tag', () => {
      const hb = hbs.create();
      hb.onCompile = (exhbs, source) => {
        return source;
      };
      assert.equal(hb.compile('{{! comment }}'), '{{! comment }} ');
    });

    it('should not pad a one-character template', () => {
      const hb = hbs.create();
      hb.onCompile = (exhbs, source) => {
        return source;
      };
      assert.equal(hb.compile('x'), 'x');
      assert.equal(hb.compile(''), '');
    });
  });
});
