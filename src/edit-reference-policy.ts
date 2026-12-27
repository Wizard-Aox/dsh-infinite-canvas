import { describeModel, familyIdOf, isNanoBanana3 } from './model-catalog.ts'
import { isModelScopeInference, resolveChannelProtocol, type ChannelConfig, type ImageEditTransport } from './protocol.ts'

/** Nano Banana 3 and the relay alias `nano-banana-pro` share Gemini 3-class inputs. */
function isNanoBanana3OrPro(model: string): boolean {
  return isNanoBanana3(model) || /^(?:(?:google-)?gemini-)?nano-?banana-?pro(?:[-_.]|$)/.test(familyIdOf(model))
}

export const EDIT_REFERENCE_LIMIT = 10
export const EDIT_REFERENCE_MAX_BYTES = 10 * 1024 * 1024
// 30 MiB of raw references expands to ~40 MiB of base64 in the submit JSON.
// The generate routes use a dedicated 64 MiB envelope so a mask and metadata
// still fit; the general settings routes keep their 24 MiB cap.
export const EDIT_REFERENCE_TOTAL_BYTES = 30 * 1024 * 1024
/** Highest per-model reference count exposed by the current adapters. */
export const MAX_EDIT_REFERENCES = 14
export const SUBSCRIPTION_EDIT_REFERENCE_LIMIT = 5

type EditChannel = Partial<Pick<ChannelConfig, 'apiUrl' | 'apiUrlFull' | 'protocol' | 'auth' | 'preset' | 'editViaGenerations' | 'imageEditTransport'>>

/**
 * Explicit JSON /images/edits layout for API-key channels with a normal base
 * URL. It takes precedence over the legacy editViaGenerations switch, which
 * targets a different endpoint. Protocol resolution also keeps this off for
 * Chat Completions and Gemini-native channels.
 */
export function resolvedJsonEditTransport(channel: EditChannel = {}): Exclude<ImageEditTransport, 'auto'> | undefined {
  if (channel.auth === 'subscription' || channel.apiUrlFull === true
    || resolveChannelProtocol(channel.apiUrl ?? '', channel.protocol) !== 'images') return undefined
  if (channel.imageEditTransport === 'json-inline' || channel.imageEditTransport === 'json-url') return channel.imageEditTransport
  return undefined
}

/** Only API-key Images channels can opt into the single-image JSON protocol. */
export function usesJsonGenerationEdits(channel: EditChannel = {}): boolean {
  return channel.editViaGenerations === true && resolvedJsonEditTransport(channel) === undefined && channel.auth !== 'subscription'
    && resolveChannelProtocol(channel.apiUrl ?? '', channel.protocol) === 'images'
}

export function channelModelSupportsEdit(model: string, channel: EditChannel = {}): boolean {
  return usesJsonGenerationEdits(channel)
    || resolvedJsonEditTransport(channel) !== undefined
    || resolveChannelProtocol(channel.apiUrl ?? '', channel.protocol) === 'gemini'
    || describeModel(model).supportsEdit
}

/** Adapter limits, not a promise that every compatible upstream accepts ten. */
export function upstreamEditReferenceLimit(model: string, channel: EditChannel = {}): number {
  if (channel.auth === 'subscription') return SUBSCRIPTION_EDIT_REFERENCE_LIMIT
  const protocol = resolveChannelProtocol(channel.apiUrl ?? '', channel.protocol)
  if (protocol === 'chat-completions') return EDIT_REFERENCE_LIMIT
  if (protocol === 'gemini') {
    // Gemini 3 image models (Nano Banana 3, gemini-3-pro-image, ...) take 14
    // references natively, and the Nano Banana 2.x aliases do as well; older
    // Gemini image models document three.
    const id = familyIdOf(model)
    return isNanoBanana3OrPro(model)
      || /^(?:(?:google-)?gemini-)?nano-?banana-?2(?:\.\d+)?(?:[-_.]|$)/.test(id)
      || /^gemini-3(?:\.\d+)?-(?:pro|flash)(?:-lite)?-image(?:[-_.]|$)/.test(id) ? 14 : 3
  }
  // Adapter ceiling for both explicit JSON layouts. Live probes covered two
  // references; this does not claim every compatible upstream accepts ten.
  if (resolvedJsonEditTransport(channel) !== undefined) return EDIT_REFERENCE_LIMIT
  if (usesJsonGenerationEdits(channel)) return 1 // #117 defines one string-valued image, not an array.
  if (channel.preset === 'cloudflare-workers-ai') return 1
  const { family } = describeModel(model)
  if (family === 'nanobanana') {
    // An auto-protocol channel with a /v1 base URL is probed through Images
    // first; Nano Banana 3/Pro edits transparently fall back to native Gemini
    // when the gateway rejects /images/edits, so they need the native limit.
    const autoFallback = (channel.protocol === undefined || channel.protocol === 'auto')
      && channel.apiUrlFull !== true
      && isNanoBanana3OrPro(model)
    return isNanoBanana3(model) || autoFallback ? 14 : 1
  }
  if (['grok', 'dall-e', 'cloudflare'].includes(family)) return 1
  if (!channel.apiUrlFull) {
    const url = channel.apiUrl ?? ''
    const dashscope = channel.preset === 'aliyun-dashscope-qwen' || /^https?:\/\/dashscope(?:-intl)?\.aliyuncs\.com(?:[:/]|$)/i.test(url)
    const minimax = channel.preset === 'minimax-official' || /^https?:\/\/api\.minimax(?:\.io|i\.com)(?:[:/]|$)/i.test(url)
    if (family === 'qwen' && !isModelScopeInference(url) && (!model.includes('/') || dashscope)) return 1
    if (family === 'minimax' && (!model.includes('/') || /^minimax\//i.test(model) || minimax)) return 1
  }
  return EDIT_REFERENCE_LIMIT
}
