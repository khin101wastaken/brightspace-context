import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeSlideStrokes} from '../companion/slide-strokes.js';

test('normalizes numeric stroke-width in nested and multi-scale groups', () => {
  const input = '<svg><g transform="scale(5)"><g transform="translate(1,2) scale(2) scale(1, 2)"><path stroke-width="2" data-stroke-width="2"/></g></g></svg>';
  const expected = '<svg><g transform="scale(5)"><g transform="translate(1,2) scale(2) scale(1, 2)"><path stroke-width="0.1" data-stroke-width="2"/></g></g></svg>';
  assert.equal(normalizeSlideStrokes(input), expected);
});

test('uses largest absolute factor for negative scale values', () => {
  const input = '<svg><g transform="scale(-20)"><rect stroke-width="2"/></g><g transform="scale(2, -15)"><line stroke-width=\'3\'/></g></svg>';
  const expected = '<svg><g transform="scale(-20)"><rect stroke-width="0.1"/></g><g transform="scale(2, -15)"><line stroke-width=\'0.2\'/></g></svg>';
  assert.equal(normalizeSlideStrokes(input), expected);
});

test('preserves normal scale, small scaled width, and non-numeric stroke-width', () => {
  const input = '<svg><g transform="scale(10)"><path stroke-width="2"/></g><g transform="scale(20)"><path stroke-width="0.5"/><circle stroke-width="2px"/></g></svg>';
  assert.equal(normalizeSlideStrokes(input), input);
});

test('handles sibling groups, extra closing tags, and self-closing groups', () => {
  const input = '<svg><g transform="scale(20)"><g transform="scale(2)"><path stroke-width="4"/></g><g transform="scale(5)"/><path stroke-width="2"/></g></g><g transform="scale(50)"/><path stroke-width="2"/></svg>';
  const expected = '<svg><g transform="scale(20)"><g transform="scale(2)"><path stroke-width="0.1"/></g><g transform="scale(5)"/><path stroke-width="0.1"/></g></g><g transform="scale(50)"/><path stroke-width="2"/></svg>';
  assert.equal(normalizeSlideStrokes(input), expected);
});

test('preserves text stroke-width and ignores non-transform scale and non-tag markup', () => {
  const input = [
    '<svg>',
    '<!-- <g transform="scale(50)"><path stroke-width="2"/></g> -->',
    '<![CDATA[<g transform="scale(50)">]]>',
    '<g data-scale="scale(50)" aria-label=\'transform="scale(50)"\'><path stroke-width="2"/></g>',
    '<g transform="scale(20)"><text stroke-width="2">scale(50)</text><tspan stroke-width="2">!</tspan></g>',
    '<g transform="scaleX(50)"><path stroke-width="2"/></g>',
    '</svg>',
  ].join('');
  assert.equal(normalizeSlideStrokes(input), input);
});
