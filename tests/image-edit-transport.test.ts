/**
 * Offline regression tests for explicit Images JSON edit transports.
 *
 * A local HTTP server acts as both upload host and edit gateway. No real
 * credentials or paid requests are involved. These tests pin the payload
 * shapes verified against the CoderAPI groups, the one-upload-per-task rule,
 * URL-result normalization, and the unchanged default multipart behavior.
 */
import assert from 'node:assert/strict'
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import { generateImage, ImageGenError, type UpstreamConfig } from '../src/engine.ts'
import { clearDiagnostics, listDiagnostics } from '../src/diagnostics-store.ts'
import {
  channelModelSupportsEdit,
  resolvedJsonEditTransport,
  upstreamEditReferenceLimit,
  usesJsonGenerationEdits,
} from '../src/edit-reference-policy.ts'
import { isValidReferenceUploadUrl, type GenerateRequest } from '../src/protocol.ts'

const KEY = 'test-only-image-key'
const MODEL = 'gpt-image-2.6-sunburst'
const PROMPT = 'Keep both subjects and add three navy stars.'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const DATA_URL = 'data:image/png;base64,' + PNG.toString('base64')

type Captured = { headers: IncomingHttpHeaders; raw: Buffer }
const state: {
  uploads: Captured[]
  edits: Captured[]
  downloads: Captured[]
  uploadMode: 'ok' | 'fail429' | 'bad-url' | 'signed-url'
  editResponse: 'url' | 'b64' | 'fail400'
  failEditOnce: boolean
} = {
  uploads: [],
  edits: [],
  downloads: [],
  uploadMode: 'ok',
  editResponse: 'url',
  failEditOnce: false,
}

function reset(options: Partial<Pick<typeof state, 'uploadMode' | 'editResponse' | 'failEditOnce'>> = {}): void {
  state.uploads = []
  state.edits = []
  state.downloads = []
  state.uploadMode = options.uploadMode ?? 'ok'
  state.editResponse = options.editResponse ?? 'url'
  state.failEditOnce = options.failEditOnce ?? false
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(body))
}

const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    if (path === '/image-upload/upload' && req.method === 'POST') {
      const captured = { headers: req.headers, raw: await readBody(req) }
      state.uploads.push(captured)
      if (state.uploadMode === 'fail429') {
        sendJson(res, 429, { error: { message: 'upload rate limited' } })
        return
      }
      if (state.uploadMode === 'bad-url') {
        sendJson(res, 201, { success: true, data: { url: 'http://example.com/not-a-public-reference.png' } })
        return
      }
      if (state.uploadMode === 'signed-url') {
        sendJson(res, 201, {
          success: true,
          data: { url: `http://127.0.0.1:${address.port}/public/reference-${state.uploads.length - 1}.png?Expires=123456&Signature=secret-reference-signature` },
        })
        return
      }
      sendJson(res, 201, {
        success: true,
        data: { url: `http://127.0.0.1:${address.port}/public/reference-${state.uploads.length - 1}.png`, mime_type: 'image/png' },
      })
      return
    }
    if (path === '/v1/images/edits' && req.method === 'POST') {
      const captured = { headers: req.headers, raw: await readBody(req) }
      state.edits.push(captured)
      if (state.failEditOnce && state.edits.length === 1) {
        sendJson(res, 503, { error: { message: 'temporary upstream overload' } })
        return
      }
      // The retry must reuse this task's uploaded references, not upload again.
      state.failEditOnce = false
      if (state.editResponse === 'fail400') {
        sendJson(res, 400, { error: { message: 'bad reference parameters' } })
        return
      }
      if (state.editResponse === 'b64') {
        sendJson(res, 200, { data: [{ b64_json: PNG.toString('base64') }] })
      } else {
        sendJson(res, 200, { data: [{ url: `http://127.0.0.1:${address.port}/public/result-${state.edits.length}.png` }] })
      }
      return
    }
    if (path.startsWith('/public/') && req.method === 'GET') {
      state.downloads.push({ headers: req.headers, raw: Buffer.alloc(0) })
      res.statusCode = 200
      res.setHeader('content-type', 'image/png')
      res.end(PNG)
      return
    }
    sendJson(res, 404, { error: { message: 'not found' } })
  } catch (error) {
    sendJson(res, 500, { error: { message: String(error) } })
  }
})

await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
const address = server.address()
assert.ok(address !== null && typeof address === 'object')
const origin = `http://127.0.0.1:${address.port}`
const API = `${origin}/v1`
const UPLOAD = `${origin}/image-upload/upload`

function upstream(transport?: 'json-inline' | 'json-url', uploadUrl: string | null = transport === 'json-url' ? UPLOAD : null): UpstreamConfig {
  return {
    apiUrl: API,
    apiKey: KEY,
    ...transport === undefined ? {} : { imageEditTransport: transport },
    ...uploadUrl === null ? {} : { referenceUploadUrl: uploadUrl },
  }
}

function editRequest(overrides: Partial<GenerateRequest> = {}): GenerateRequest {
  return {
    mode: 'edit',
    model: MODEL,
    upstream: MODEL,
    prompt: PROMPT,
    size: '1:1',
    quality: '1k',
    n: 1,
    detail: '',
    image: DATA_URL,
    images: [DATA_URL],
    ...overrides,
  }
}

function isCode(code: string, status?: number): (error: unknown) => boolean {
  return error => error instanceof ImageGenError && error.code === code
    && (status === undefined || error.status === status)
}

try {
  // ----- Pure policy choices -----
  const normalBase = { apiUrl: 'https://wcf.coderapi.vip/v1', apiUrlFull: false, protocol: 'auto' as const }
  const jsonUrlChannel = { ...normalBase, imageEditTransport: 'json-url' as const }
  const inlineChannel = { ...normalBase, imageEditTransport: 'json-inline' as const }
  assert.equal(resolvedJsonEditTransport(jsonUrlChannel), 'json-url')
  assert.equal(resolvedJsonEditTransport(inlineChannel), 'json-inline')
  assert.equal(resolvedJsonEditTransport({ ...normalBase, imageEditTransport: 'auto' }), undefined)
  assert.equal(resolvedJsonEditTransport({ ...jsonUrlChannel, protocol: 'gemini' }), undefined, 'only Images API channels')
  assert.equal(resolvedJsonEditTransport({ ...jsonUrlChannel, apiUrlFull: true }), undefined, 'full endpoint URL is not rewritten')
  assert.equal(resolvedJsonEditTransport({ ...jsonUrlChannel, auth: 'subscription' }), undefined)
  assert.equal(usesJsonGenerationEdits({ ...normalBase, editViaGenerations: true }), true, 'legacy toggle remains available')
  assert.equal(usesJsonGenerationEdits({ ...jsonUrlChannel, editViaGenerations: true }), false, 'explicit transport wins over the legacy switch')
  assert.equal(channelModelSupportsEdit(MODEL, jsonUrlChannel), true)
  assert.equal(upstreamEditReferenceLimit(MODEL, jsonUrlChannel), 10)
  assert.equal(upstreamEditReferenceLimit(MODEL, inlineChannel), 10)
  assert.equal(upstreamEditReferenceLimit(MODEL, { ...normalBase, editViaGenerations: true }), 1)
  assert.equal(isValidReferenceUploadUrl('https://wcf.coderapi.vip/image-upload/upload'), true)
  assert.equal(isValidReferenceUploadUrl('http://127.0.0.1:8080/upload'), true, 'loopback HTTP allowed for local relays')
  assert.equal(isValidReferenceUploadUrl(''), false, 'blank placeholder is not a saved URL')
  assert.equal(isValidReferenceUploadUrl('http://upload.example.com/file'), false, 'remote uploads require HTTPS')
  assert.equal(isValidReferenceUploadUrl('https://user:pass@upload.example.com/file'), false)
  assert.equal(isValidReferenceUploadUrl('https://upload.example.com/file#secret'), false)
  assert.equal(isValidReferenceUploadUrl('/relative/upload'), false)

  // ----- Public-URL JSON: upload once, then fan out with route params -----
  reset({ editResponse: 'url' })
  const twoImages = await generateImage(upstream('json-url'), editRequest({ n: 2 }))
  assert.equal(twoImages.images.length, 2)
  assert.equal(twoImages.images[0]?.b64, PNG.toString('base64'), 'URL result is normalized to base64')
  assert.equal(state.uploads.length, 2, 'two references uploaded once for both outputs')
  assert.equal(state.edits.length, 2, 'n=2 issues two single-image edit requests')
  assert.equal(state.downloads.length, 2, 'each URL result is downloaded once')
  const uploadNames = state.uploads.map(upload => {
    const raw = upload.raw.toString('latin1')
    assert.match(raw, /name="file"/)
    assert.equal(upload.headers.authorization, `Bearer ${KEY}`)
    return /filename="([^"]+)"/.exec(raw)?.[1]
  })
  assert.deepEqual(uploadNames, ['reference-0.png', 'reference-1.png'])
  for (const edit of state.edits) {
    assert.equal(edit.headers.authorization, `Bearer ${KEY}`)
    assert.equal(edit.headers['content-type'], 'application/json')
    assert.deepEqual(JSON.parse(edit.raw.toString('utf8')), {
      model: MODEL,
      prompt: PROMPT,
      aspect_ratio: '1:1',
      resolution: '1K',
      images: [
        { image_url: `${origin}/public/reference-0.png` },
        { image_url: `${origin}/public/reference-1.png` },
      ],
    })
  }
  assert.ok(state.downloads.every(download => download.headers.authorization === `Bearer ${KEY}`), 'same-origin result download keeps auth')

  // Even if an old channel still has the legacy switch saved, the explicit
  // transport owns /images/edits instead of being sent to /images/generations.
  reset({ editResponse: 'url' })
  const precedence = await generateImage({ ...upstream('json-url'), editViaGenerations: true }, editRequest())
  assert.equal(precedence.images.length, 1)
  assert.equal(state.uploads.length, 2)
  assert.equal(state.edits.length, 1)
  assert.equal(JSON.parse(state.edits[0]!.raw.toString('utf8')).aspect_ratio, '1:1')

  // A failed edit keeps its diagnostics useful but never exposes the public /
  // signed reference URLs in a shareable request excerpt.
  clearDiagnostics()
  reset({ uploadMode: 'signed-url', editResponse: 'fail400' })
  await assert.rejects(generateImage(upstream('json-url'), editRequest()), isCode('upstream-rejected', 400))
  const failedEdit = listDiagnostics().find(entry => entry.phase === 'generate' && entry.mode === 'edit')
  assert.ok(failedEdit?.requestExcerpt !== undefined)
  assert.match(failedEdit.requestExcerpt, /<image-url redacted>/)
  assert.equal(failedEdit.requestExcerpt.includes('secret-reference-signature'), false)
  assert.equal(failedEdit.requestExcerpt.includes('/public/reference-0.png'), false)
  assert.equal(state.edits.length, 1, 'a 400 validation response is not retried')

  // The explicit transport owns /images/edits even for a model family the
  // legacy router would normally send to a different endpoint.
  reset({ editResponse: 'b64' })
  const explicitOtherFamily = await generateImage(upstream('json-url'), editRequest({ model: 'seedream-5.0-pro', upstream: 'seedream-5.0-pro' }))
  assert.equal(explicitOtherFamily.images.length, 1)
  assert.equal(state.edits.length, 1)
  assert.equal(state.uploads.length, 2)

  // Auto values use the verified baseline; explicit tiers pass through.
  reset({ editResponse: 'url' })
  for (const [size, quality, ratio, resolution] of [
    ['auto', 'auto', '1:1', '1K'],
    ['3:4', '2k', '3:4', '2K'],
    ['16:9', '4k', '16:9', '4K'],
  ] as const) {
    const result = await generateImage(upstream('json-url'), editRequest({ size, quality }))
    assert.equal(result.images.length, 1)
    const body = JSON.parse(state.edits.at(-1)!.raw.toString('utf8')) as Record<string, unknown>
    assert.equal(body.aspect_ratio, ratio)
    assert.equal(body.resolution, resolution)
    assert.equal('size' in body, false)
    assert.equal('quality' in body, false)
    assert.equal('response_format' in body, false)
  }

  // A transient edit failure retries the same public URLs; uploads are not repeated.
  reset({ editResponse: 'url', failEditOnce: true })
  const retried = await generateImage(upstream('json-url'), editRequest())
  assert.equal(retried.images.length, 1)
  assert.equal(state.uploads.length, 2, 'retry reuses the uploaded references')
  assert.equal(state.edits.length, 2, 'one failed edit plus one retry')
  assert.deepEqual(JSON.parse(state.edits[1]!.raw.toString('utf8')), JSON.parse(state.edits[0]!.raw.toString('utf8')))

  // ----- Inline JSON: no upload host, native size/quality params -----
  reset({ editResponse: 'b64' })
  const inline = await generateImage(upstream('json-inline'), editRequest())
  assert.equal(inline.images.length, 1)
  assert.equal(inline.images[0]?.b64, PNG.toString('base64'))
  assert.equal(state.uploads.length, 0, 'inline JSON never requires a public upload')
  assert.equal(state.downloads.length, 0)
  assert.equal(state.edits.length, 1)
  assert.equal(state.edits[0]?.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(state.edits[0]!.raw.toString('utf8')), {
    model: MODEL,
    prompt: PROMPT,
    size: '1024x1024',
    quality: 'low',
    images: [{ image_url: DATA_URL }, { image_url: DATA_URL }],
  })

  // ----- Legacy default stays multipart with binary image[] fields -----
  reset({ editResponse: 'b64' })
  const legacy = await generateImage(upstream(), editRequest())
  assert.equal(legacy.images.length, 1)
  assert.equal(state.uploads.length, 0)
  assert.match(String(state.edits[0]?.headers['content-type']), /^multipart\/form-data; boundary=/)
  const formBody = state.edits[0]!.raw.toString('latin1')
  assert.equal((formBody.match(/name="image\[\]"/g) ?? []).length, 2)
  assert.equal(formBody.includes('name="images"'), false)

  // ----- Configuration and upload failures stop before paid generation -----
  reset({ editResponse: 'url' })
  await assert.rejects(generateImage(upstream('json-url', null), editRequest()), isCode('reference-upload-config'))
  await assert.rejects(generateImage(upstream('json-url', 'http://example.invalid/upload'), editRequest()), isCode('reference-upload-config'))
  assert.equal(state.uploads.length, 0)
  assert.equal(state.edits.length, 0)

  await assert.rejects(generateImage(upstream('json-url'), editRequest({ mask: DATA_URL })), isCode('mask-unsupported'))
  assert.equal(state.uploads.length, 0)
  assert.equal(state.edits.length, 0)

  reset({ uploadMode: 'fail429', editResponse: 'url' })
  await assert.rejects(generateImage(upstream('json-url'), editRequest()), isCode('reference-upload-rejected', 429))
  assert.equal(state.uploads.length, 1, 'first failed upload stops the remaining references')
  assert.equal(state.edits.length, 0, 'no paid edit request after an upload failure')

  reset({ uploadMode: 'bad-url', editResponse: 'url' })
  await assert.rejects(generateImage(upstream('json-url'), editRequest()), isCode('reference-upload-invalid'))
  assert.equal(state.uploads.length, 1)
  assert.equal(state.edits.length, 0)

  reset({ uploadMode: 'ok', editResponse: 'url' })
  const fakePng = Buffer.from('not actually a PNG image').toString('base64')
  await assert.rejects(
    generateImage(upstream('json-url'), editRequest({ image: `data:image/png;base64,${fakePng}`, images: [] })),
    isCode('reference-upload-format'),
  )
  assert.equal(state.uploads.length, 0, 'declared data-URL MIME cannot bypass byte-signature validation')
  assert.equal(state.edits.length, 0)

  console.log('image-edit-transport.test.ts: all explicit JSON edit transport tests passed')
} finally {
  server.closeAllConnections()
  await new Promise<void>(resolve => { server.close(() => { resolve() }) })
}
