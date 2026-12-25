'use strict';
// Stands in for the npm package `to-buffer` in the browser build (astro.config.mjs). sha.js uses it to
// turn its input into a Buffer; the original brings about 6 KB (gzipped) of support for engines without
// typed arrays. Same rule as the original: anything that isn't clearly bytes or text is refused, because
// hashing a look-alike object is how CVE-2025-9288 worked.
const { Buffer } = require('buffer');

module.exports = function toBuffer(data, encoding) {
  if (typeof data === 'string') return Buffer.from(data, encoding);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (Array.isArray(data) && data.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) return Buffer.from(data);
  throw new TypeError('Only text and bytes can be hashed.');
};
