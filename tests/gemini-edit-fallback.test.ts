/**
 * New relay groups added with protocol "auto" point at /v1 and are probed via
 * Images first. Gemini-only edit models (nano-banana-3 / nano-banana-pro) can
 * reject /images/edits with a specific upstream message and should then fall
 * back to native generateContent without user reconfiguration.
 */
import assert from 'node:assert/strict'
import { shouldFallbackFromImagesEditForNano } from '../src/engine.ts'
import { upstreamEditReferenceLimit } from '../src/edit-reference-policy.ts'

const mismatch = new Error('Gemini image editing is not supported by the images edits endpoint (request id: test)（HTTP 500 · https://relay.example/v1/images/edits）')
const otherError = new Error('Invalid API key（HTTP 401）')
const autoChannel = { apiUrlFull: false, protocol: 'auto' }
const baseRequest = { mode: 'edit', model: 'nano-banana-3', upstream: 'nano-banana-3' }

assert.equal(shouldFallbackFromImagesEditForNano(autoChannel, baseRequest, mismatch), true)
assert.equal(shouldFallbackFromImagesEditForNano({ apiUrlFull: false }, baseRequest, mismatch), true, 'undefined protocol is auto')
assert.equal(shouldFallbackFromImagesEditForNano(autoChannel, { ...baseRequest, model: 'nano-banana-pro', upstream: 'nano-banana-pro' }, mismatch), true)
assert.equal(shouldFallbackFromImagesEditForNano(autoChannel, { ...baseRequest, mode: 'text' }, mismatch), false, 'only edit mode')
assert.equal(shouldFallbackFromImagesEditForNano(autoChannel, baseRequest, otherError), false, 'only the specific endpoint mismatch')
assert.equal(shouldFallbackFromImagesEditForNano({ apiUrlFull: false, protocol: 'images' }, baseRequest, mismatch), false, 'explicit images preference is respected')
assert.equal(shouldFallbackFromImagesEditForNano({ apiUrlFull: true, protocol: 'auto' }, baseRequest, mismatch), false, 'a full explicit URL is never rewritten')
assert.equal(shouldFallbackFromImagesEditForNano(autoChannel, { ...baseRequest, model: 'gpt-image-2.6-sunburst', upstream: 'gpt-image-2.6-sunburst' }, mismatch), false, 'other model families never fall back')

// Auto-protocol Nano Banana 3/Pro edits may fall back to native Gemini, so
// their native multi-reference limit applies; old Nano Banana 2.x Images
// channels keep the conservative single-reference limit.
assert.equal(upstreamEditReferenceLimit('nano-banana-3', { protocol: 'auto', apiUrlFull: false }), 14)
assert.equal(upstreamEditReferenceLimit('nano-banana-pro', { protocol: 'auto', apiUrlFull: false }), 14)
assert.equal(upstreamEditReferenceLimit('nano-banana-2.1', { protocol: 'auto', apiUrlFull: false }), 1)
assert.equal(upstreamEditReferenceLimit('nano-banana-pro', { protocol: 'images', apiUrlFull: false }), 1)
assert.equal(upstreamEditReferenceLimit('nano-banana-pro', { protocol: 'gemini', apiUrlFull: false }), 14)
assert.equal(upstreamEditReferenceLimit('nano-banana-3', { protocol: 'gemini', apiUrlFull: false }), 14)
assert.equal(upstreamEditReferenceLimit('nano-banana-pro', { protocol: 'auto', apiUrlFull: true }), 1)

console.log('gemini-edit-fallback.test.ts: all Gemini edit fallback tests passed')
