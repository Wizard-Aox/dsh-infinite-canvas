/**
 * Regression tests for auto edit aspect-ratio selection.
 * Gemini's native endpoint defaults to 1:1 when aspectRatio is omitted, so
 * edit mode with size 'auto' maps the primary reference to the closest
 * supported Gemini ratio.
 */
import assert from 'node:assert/strict'
import { closestGeminiAspectRatio } from '../src/model-catalog.ts'

const cases: Array<[number, number, string]> = [
  [1536, 1024, '3:2'], // canvas three-view reference
  [1024, 1536, '2:3'],
  [1024, 1024, '1:1'],
  [1664, 2216, '3:4'], // portrait character reference
  [1376, 768, '16:9'],
  [768, 1376, '9:16'],
  [1920, 1080, '16:9'],
  [1500, 1000, '3:2'],
  [800, 1200, '2:3'],
]
for (const [width, height, expected] of cases) {
  assert.equal(closestGeminiAspectRatio(width, height), expected, `${width}x${height} -> ${expected}`)
}
assert.equal(closestGeminiAspectRatio(0, 100), undefined)
assert.equal(closestGeminiAspectRatio(100, -1), undefined)
assert.equal(closestGeminiAspectRatio(Number.NaN, 100), undefined)

console.log('aspect-ratio.test.ts: all Gemini auto aspect-ratio tests passed')
