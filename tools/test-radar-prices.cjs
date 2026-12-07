'use strict';
const assert = require('node:assert/strict');
const {parsePrice} = require('./radar/prices.cjs');
const {items} = require('../source/data/radar/prices.json');

const list = (...rows) => '<ul>' + rows.map(row=>'<li>'+row+'</li>').join('') + '</ul>';
assert.equal(parsePrice(list('ChatGPT Plus Rp&nbsp;349ribu','ChatGPT Plus Rp&nbsp;3,499juta'),'ChatGPT Plus','id'),349000);
assert.equal(parsePrice(list('Claude Pro - Monthly Rp 349ribu','Claude Pro - Annual Rp 3,999juta'),'Claude Pro','id'),349000);
assert.equal(parsePrice(list('Perplexity Pro Rp 3,499juta','Perplexity Pro Rp 349ribu'),'Perplexity Pro','id'),349000);
assert.equal(parsePrice(list('ChatGPT Plus $19.99'),'ChatGPT Plus','us'),19.99);
assert.equal(parsePrice(list('ChatGPT Plus Rp 349.000'),'ChatGPT Plus','id'),349000);
assert.throws(()=>parsePrice(list('ChatGPT Plus Rp 349ribu','ChatGPT Plus Rp 500ribu'),'ChatGPT Plus','id'));
assert(items.filter(item=>item.currency==='IDR'&&item.local<=1000).every(item=>item.review));
console.log('App Store IDR compact amounts, ambiguous billing and legacy quote review verified.');
