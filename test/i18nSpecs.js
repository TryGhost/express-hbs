const request = require('supertest');
const assert = require('assert');
const hbs = require('..');

describe('i18n', () => {
  let app;

  beforeEach(() => {
    const apper = require('./apps/i18n');
    app = apper.create(hbs.create());
  });

  it('should render en', (done) => {
    request(app)
      .get('/')
      .set('Cookie', 'locale=en')
      .end((req, res) => {
        const expected =
          '<span id="text">text to test</span>\n<br>\n<span class="each">1 cat</span><span class="each">2 cats</span>';
        assert.equal(res.text, expected);
        done();
      });
  });

  it('should render fr', (done) => {
    request(app)
      .get('/')
      .set('Cookie', 'locale=fr')
      .end((req, res) => {
        const expected =
          '<span id="text">Texte à tester</span>\n<br>\n<span class="chaque">1 chat</span><span class="chaque">2 chats</span>';
        assert.equal(res.text, expected);
        done();
      });
  });
});
