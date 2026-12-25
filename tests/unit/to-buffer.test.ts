// The browser build swaps the npm package `to-buffer` for a small stand-in: it must agree with it.
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const ours = require('../../src/lib/git/to-buffer.cjs') as (d: unknown, enc?: string) => Uint8Array;
const theirs = require('to-buffer') as typeof ours;

describe('to-buffer stand-in', () => {
  const bytes = new Uint8Array([0, 1, 127, 128, 255, 9, 10]);
  it.each([
    ['text', 'blob 12\0grüße ☕', 'utf8'],
    ['empty text', '', 'utf8'],
    ['hex text', '00ff10', 'hex'],
    ['bytes', bytes],
    ['part of a larger buffer', bytes.subarray(2, 5)],
    ['a view', new DataView(bytes.buffer, 1, 3)],
    ['16-bit numbers', new Uint16Array([1, 65535])],
    ['no bytes', new Uint8Array(0)],
    ['a list', [1, 2, 255]],
  ] as [string, unknown, string?][])('%s', (_, data, enc) => {
    expect([...ours(data, enc)]).toEqual([...theirs(data, enc)]);
  });
  it.each([[null], [undefined], [12], [{ length: 3 }], [{ length: -100 }], [[256]], [[1.5]], [['a']]])('refuses %j like the original', (data) => {
    expect(() => theirs(data)).toThrow();
    expect(() => ours(data)).toThrow();
  });
});
