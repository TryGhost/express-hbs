// pnpm add express express-hbs

'use strict';

const express = require('express');
const app = express();
const hbs = require('..'); // should be `require('express-hbs')` outside of this example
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
    layoutsDir: relative('views/layout'),
    defaultLayout: relative('views/layout/default.hbs'),
    restrictLayoutsTo: relative('views/layout'),
  }),
);
app.set('view engine', 'hbs');
app.set('views', relative('views'));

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

app.get('/fruits', (req, res) => {
  res.render('fruits/index-layoutsDir', {
    title: 'My favorite fruits',
    fruits: fruits,
  });
});

app.get('/fruits/:name', (req, res) => {
  res.render('fruits/details-layoutsDir', {
    fruit: req.params.name,
  });
});

app.get('/veggies', (req, res) => {
  res.render('veggies', {
    title: 'My favorite veggies',
    veggies: veggies,
    layout: 'veggie',
  });
});

app.get('/veggies/explicit-dir', (req, res) => {
  res.render('veggies', {
    title: 'My favorite veggies',
    veggies: veggies,
    layout: relative('views/layout/veggie'),
  });
});

app.get('/veggies/:name', (req, res) => {
  res.render('veggies/details', {
    veggie: req.params.name,
    layout: 'veggie-details',
  });
});

if (require.main === module) {
  app.listen(3000);
  console.log('Express server listening on port 3000');
} else {
  module.exports = app;
}
