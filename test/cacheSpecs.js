const request = require('supertest');
const path = require('path');
const rewire = require('rewire');
const assert = require('assert');
const fs = require('fs');

/**
 * Creates instance of example app using an injected version of express-hbs to track the number of times a
 * file is read. Additionally, the $NODE_ENV environment variable may be set.
 *
 * @param env
 * @returns {{app: hbs, readCounts: {}}}
 */
function createApp(env) {
  const readCounts = {};
  const hbs = rewire('../lib/hbs');
  hbs.__set__('fs', {
    readFileSync: (filename, encoding) => {
      if (typeof readCounts[filename] === 'undefined') {
        readCounts[filename] = 1;
      } else {
        readCounts[filename] += 1;
      }

      return fs.readFileSync(filename, encoding);
    },

    readFile: (filename, encoding, cb) => {
      if (typeof readCounts[filename] === 'undefined') {
        readCounts[filename] = 1;
      } else {
        readCounts[filename] += 1;
      }

      fs.readFile(filename, encoding, cb);
    },
    existsSync: (filename, encoding) => {
      return fs.existsSync(filename, encoding);
    },
  });

  // used mocked hbs in example
  const example = require('../example/app');
  const app = example.create(hbs, env);
  return { app: app, readCounts: readCounts };
}

describe('express-hbs', () => {
  describe('cache', () => {
    it('should not cache layout in `development`', (done) => {
      const mock = createApp('development');

      request(mock.app)
        .get('/')
        .end((err) => {
          assert.ifError(err);

          request(mock.app)
            .get('/')
            .expect(/DEFAULT LAYOUT/)
            .end((err) => {
              assert.ifError(err);

              const filename = path.resolve(__dirname, '../example/views/layout/default.hbs');
              assert.equal(mock.readCounts[filename], 2);
              done();
            });
        });
    });

    it('should cache layout in `production` reading file once', (done) => {
      const mock = createApp('production');

      // reads layout from fs once
      request(mock.app)
        .get('/')
        .end((err) => {
          assert.ifError(err);

          request(mock.app)
            .get('/')
            .expect(/DEFAULT LAYOUT/)
            .end((err, res) => {
              assert.ifError(err);

              const filename = path.resolve(__dirname, '../example/views/layout/default.hbs');
              assert.equal(mock.readCounts[filename], 1);
              done();
            });
        });
    });

    it('should not cache partials in `development`', (done) => {
      const mock = createApp('development');

      request(mock.app)
        .get('/veggies')
        .expect(/just a comment/)
        .end((err) => {
          assert.ifError(err);
          request(mock.app)
            .get('/veggies')
            .expect(/just a comment/)
            .end((err) => {
              assert.ifError(err);

              const filename = path.resolve(__dirname, '../example/views/partials/sub/comment.hbs');
              assert.equal(mock.readCounts[filename], 2);
              done();
            });
        });
    });

    it('should cache partials in `production', (done) => {
      const mock = createApp('production');

      request(mock.app)
        .get('/veggies')
        .expect(/just a comment/)
        .end((err) => {
          assert.ifError(err);
          request(mock.app)
            .get('/veggies')
            .expect(/just a comment/)
            .end((err) => {
              assert.ifError(err);

              const filename = path.resolve(__dirname, '../example/views/partials/sub/comment.hbs');
              assert.equal(mock.readCounts[filename], 1);
              done();
            });
        });
    });
  });
});
