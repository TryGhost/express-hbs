'use strict';
// pnpm add express express-hbs

function create(hbs, env) {
  if (env) process.env.NODE_ENV = env;

  const express = require('express');
  const app = express();
  const fs = require('fs');
  const fp = require('path');

  function relative(path) {
    return fp.join(__dirname, path);
  }

  const viewsDir = relative('views');

  app.use(express.static(relative('public')));

  // Hook in express-hbs and tell it where known directories reside
  app.engine(
    'hbs',
    hbs.express4({
      partialsDir: [relative('views/partials'), relative('views/partials-other')],
      defaultLayout: relative('views/layout/default.hbs'),
      restrictLayoutsTo: viewsDir,
    }),
  );
  app.set('view engine', 'hbs');
  app.set('views', viewsDir);

  // Register sync helper
  hbs.registerHelper('link', (text, options) => {
    const attrs = [];
    for (let prop in options.hash) {
      attrs.push(prop + '="' + options.hash[prop] + '"');
    }
    return new hbs.SafeString('<a ' + attrs.join(' ') + '>' + text + '</a>');
  });

  // Register Async helpers
  hbs.registerAsyncHelper('readFile', (filename, cb) => {
    fs.readFile(fp.join(viewsDir, filename), 'utf8', (err, content) => {
      if (err) console.error(err);
      cb(new hbs.SafeString(content));
    });
  });

  const fruits = [{ name: 'apple' }, { name: 'orange' }, { name: 'pear' }];

  const veggies = [{ name: 'asparagus' }, { name: 'carrot' }, { name: 'spinach' }];

  app.get('/', (req, res) => {
    res.render('index', {
      title: 'express-hbs example',
    });
  });

  app.get('/replace', (req, res) => {
    res.render('replace', {
      title: 'express-hbs example',
    });
  });

  app.get('/fruits', (req, res) => {
    res.render('fruits/index', {
      title: 'My favorite fruits',
      fruits: fruits,
    });
  });

  app.get('/fruits/:name', (req, res) => {
    res.render('fruits/details', {
      fruit: req.params.name,
    });
  });

  app.get('/veggies', (req, res) => {
    res.render('veggies', {
      title: 'My favorite veggies',
      veggies: veggies,
      layout: 'layout/veggie',
    });
  });

  app.get('/veggies/:name', (req, res) => {
    res.render('veggies/details', {
      veggie: req.params.name,
      layout: 'layout/veggie-details',
    });
  });

  return app;
}

if (require.main === module) {
  const hbs = require('..');
  const app = create(hbs);
  app.listen(3000);
  console.log('Express server listening on port 3000');
} else {
  exports.create = create;
}
