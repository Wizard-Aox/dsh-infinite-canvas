/**
 * dsh-imagegen — host half. Mounts the plugin's settings section (channels
 * with per-channel model catalogs on the host settings seam), the
 * /api/dsh-imagegen route family (local/profile-trusted settings bridge + presets /
 * usage / image-generation proxy that keeps every API key host-side), and a
 * system-prompt announcement. The browser half (./client) renders the sidebar
 * entry and the split-pane generation studio.
 */

import type { Context } from '@deepseek-ai/cordis'
import { readFileSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { installSettingsSectionCompat, resolveSettingsNamespaceCompat, settingsNamespaceCompat } from './settings-compat.ts'
import z from '@deepseek-ai/schemastery'
// Type-only: pulls the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
// Type-only: pulls the systemPrompt Context merge (announcement section).
import type {} from '@deepseek-ai/dsh-system-prompt'
// Type-only: pulls the human slash-command registry Context merge.
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-tools'
// The skills + agents seams are reached through `ctx.inject` and read
// structurally (see CanvasSkillServices): the host half must not import those
// packages at runtime, and this deployment does not resolve them at
// type-check time either.
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { IMAGEGEN_SETTINGS_NAMESPACE, isChannelProtocolPreference, isImageEditTransport, isSubscriptionProvider, resolveChannelProtocol, type CanvasSkillConfigApplyRequest, type CanvasSkillConfigApplyResult, type CanvasSkillConfigSaveRequest, type CanvasSkillConfigSaveResult, type CanvasSkillConfigView, type CanvasSkillInstallRequest, type CanvasSkillInstallResult, type CanvasSkillLibrary, type CanvasSkillRemoveResult, type ChannelConfig, type ModelMapping } from './protocol.ts'
import { makeRoutes, type SettingsSeam } from './routes.ts'
import type { RemoteAccessConnection } from './remote-access.ts'
import { SubscriptionManager } from './subscription/manager.ts'
import { tierOfExternalSkill } from './skills-catalog.ts'

/**
 * The concrete driver contract behind `ctx.agents`. The registry's published
 * `Agent` type only guarantees an id (the driver augmentation lives in
 * `dsh-agent-loop`), so the canvas skill runner reads the driver surface it
 * actually needs and fails loudly at runtime if a host shells out a different
 * driver without it.
 */
interface CanvasSkillAgent {
  readonly session: { deriveMessages: () => readonly unknown[]; readonly seq?: number; eventAt?: (seq: number) => unknown }
  followup: (message: { id: string; role: 'user'; content: Array<{ type: 'text'; text: string }>; source: { kind: 'plugin:dsh-imagegen' } }) => void
  whenIdle: () => Promise<void>
  /** Durable cancellation cause; `user` is the canvas cancel button. */
  cancel: (cause: { kind: 'user' }) => void
}

/**
 * Resolve one skill's configuration declaration and the view the panel renders.
 *
 * Sidecar first, built-in recipe second, nothing third — the plugin never
 * invents a configuration surface for a skill that declared none. Exported so
 * the smoke suite exercises the real lookup (sidecar parsing, recipe fallback,
 * value resolution) rather than a test double of it.
 * @param options - skill name, its library entry path, the skills root, and the
 *   live value store; `issueText` localizes an ignored declaration.
 */
export async function readCanvasSkillConfig(options: {
  name: string
  entryPath?: string
  root: string
  store: SkillConfigStore
  issueText?: (issue: SkillConfigIssue) => string
}): Promise<{ declaration?: SkillConfigDeclaration; issue?: SkillConfigIssue; view?: CanvasSkillConfigView }> {
  const candidates = [...new Set([bundleDirOf(options.entryPath), path.join(options.root, options.name)])]
    .filter((dir): dir is string => dir !== undefined)
  let declaration: SkillConfigDeclaration | undefined
  let issue: SkillConfigIssue | undefined
  for (const dir of candidates) {
    const found = await readSkillConfigFile(dir).catch(() => undefined)
    if (found === undefined) continue
    if (found.manifest === undefined) issue = found.issue ?? 'unreadable'
    else declaration = { manifest: found.manifest, source: 'skill' }
    break
  }
  if (declaration === undefined && issue === undefined) declaration = recipeFor(options.name)
  const values = declaration === undefined ? new Map<string, string>() : valuesFor(declaration, options.store, options.name)
  const view = configView(
    declaration,
    values,
    issue === undefined ? undefined : (options.issueText === undefined ? issue : options.issueText(issue)),
  )
  return {
    ...declaration === undefined ? {} : { declaration },
    ...issue === undefined ? {} : { issue },
    ...view === undefined ? {} : { view },
  }
}

/** The bundle directory a library entry points at, when it is a bundle. */
function bundleDirOf(entryPath: string | undefined): string | undefined {
  if (entryPath === undefined) return undefined
  return path.basename(entryPath).toLowerCase() === 'skill.md' ? path.dirname(entryPath) : undefined
}

/** Error text for user-facing copy (never a bare `[object Object]`). */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Structural view of the host services (skills registry, agents, presets). */
interface CanvasSkillServices {
  skills: {
    list: () => Promise<Array<{ name: string; description: string; whenToUse?: string; path?: string; invocation?: { modelInvocable?: boolean }; metadata?: Readonly<Record<string, unknown>> }>>
    get: (name: string) => Promise<{ name: string; content: string; metadata?: Readonly<Record<string, unknown>> } | undefined>
  }
  agents: {
    create: (options: {
      sessionId: string
      meta?: { cwd?: string; origin?: 'subagent'; agentPreset?: string }
      agentOptions?: { provider: string; model: string }
      signal?: AbortSignal
      setup?: (agentCtx: Context) => void | Promise<void>
    }) => Promise<{ agent: CanvasSkillAgent; dispose: () => Promise<void> }>
  }
}

/** The agent-preset roster a heavy skill joins (`ctx.agentPresets`). */
interface CanvasAgentPresets {
  /** Resolve the named preset, or the deployment default when omitted. */
  resolve: (id?: string) => Promise<{ id: string }>
  /** Compose a creating agent under that preset; resolves the composed preset. */
  mount: (agentCtx: Context, id?: string) => Promise<{ id: string }>
}

/** The deployment's default model selection (`ctx.agentDefaultModel`). */
interface CanvasDefaultModel {
  currentSelection: () => { provider?: string; model?: string }
}

/** Everything one canvas heavy run needs to compose its headless agent. */
export interface CanvasSkillAgentOptions {
  agents: CanvasSkillServices['agents']
  /** Absent on hosts that mount no preset roster (the heavy tier then refuses). */
  presets?: CanvasAgentPresets
  /** Absent on hosts that publish no default model (the heavy tier then refuses). */
  defaultModel?: CanvasDefaultModel
  /** Configured preset id; empty asks the roster for the deployment default. */
  agentPreset: string
  sessionId: string
  cwd: string
  systemPrompt: string
  signal?: AbortSignal
  /** Localizes a composition failure's copy key (the runner owns the language). */
  fail?: (key: string) => string
}

/**
 * Compose the headless agent one heavy skill run drives.
 *
 * Creating an agent is not enough to make it *useful*: on the Web surface every
 * model-facing row (tools, prompt sections) lives behind an agent preset, and a
 * model route is not implied by the request. DSH's own entry points therefore
 * always pass both — `dsh-api-session-controller` stamps `agentOptions` from the
 * deployment default and mounts the resolved preset in `setup`, and
 * `dsh-subagent` joins the parent's preset for the same reason ("a child that
 * joins no preset sees an empty tool registry and none of its parent's prompt
 * sections"). A skill pipeline that must run a CLI is exactly that case: without
 * the join the agent dies on its first step, and without the model route it has
 * nothing to think with, so the canvas fails the run up front with copy instead
 * of producing an empty result.
 * @param options - host seams plus the run's identity, workspace and skill body.
 * @returns the live agent handle narrowed to what a skill run drives.
 */
export async function createCanvasSkillAgent(options: CanvasSkillAgentOptions): Promise<SkillAgentHandle> {
  const requested = options.agentPreset.trim()
  const presetId = options.presets === undefined
    ? undefined
    : (await options.presets.resolve(requested === '' ? undefined : requested)).id
  const selection = options.defaultModel?.currentSelection()
  const provider = selection?.provider?.trim() ?? ''
  const model = selection?.model?.trim() ?? ''
  const fail = options.fail ?? (key => key)
  if (provider === '' || model === '') throw new Error(fail('canvas.skills.needModel'))
  let runtimeFailure: string | undefined
  const handle = await options.agents.create({
    sessionId: options.sessionId,
    meta: {
      cwd: options.cwd,
      origin: 'subagent',
      ...presetId === undefined ? {} : { agentPreset: presetId },
    },
    agentOptions: { provider, model },
    ...options.signal === undefined ? {} : { signal: options.signal },
    setup: async (agentCtx: Context) => {
      // The driver contains errors before whenIdle resolves; retain its reason.
      const events = agentCtx as unknown as { on: (name: string, listener: (payload: { agent?: { id?: string }; error?: unknown }) => void) => unknown }
      events.on?.('agent/error', payload => {
        if (payload.agent?.id !== options.sessionId) return
        const error = payload.error
        runtimeFailure = redactDiagnosticText(error instanceof Error ? error.message : String(error))
      })
      // Join the preset FIRST: its rows must exist before the skill body is
      // registered, so the body never shadows the composition it runs inside.
      if (options.presets !== undefined && presetId !== undefined) await options.presets.mount(agentCtx, presetId)
      agentCtx.systemPrompt.section({
        name: 'plugin:dsh-imagegen:canvas-skill',
        order: SECTION_ORDER,
        text: options.systemPrompt,
      })
    },
  })
  const agent = handle.agent
  return {
    session: agent.session,
    followup: body => {
      agent.followup({
        id: `canvas-skill-${Date.now().toString(36)}`,
        role: 'user',
        content: [{ type: 'text', text: body }],
        // Native V4 rejects the retired { kind: 'plugin', plugin } wrapper.
        source: { kind: 'plugin:dsh-imagegen' },
      })
    },
    whenIdle: async () => {
      await agent.whenIdle()
      if (runtimeFailure !== undefined) throw new Error(runtimeFailure)
    },
    // The canvas cancel button is the human asking to stop.
    cancel: () => agent.cancel({ kind: 'user' }),
    dispose: () => handle.dispose(),
  }
}

/**
 * Wrap the host skill registry for the canvas runner: only model-invocable
 * skills are offered (the canvas runs every skill through a model, so a
 * user-only slash-command skill would fail halfway), and the summary is
 * narrowed to the fields the tier heuristic reads.
 *
 * The registry alone is not enough on the Web surface. There, a preset owns
 * local discovery: `skill-filesystem` mounts into the *preset's* layer while
 * this plugin is a host-plane bundle, and an unscoped `ctx.skills.list()` reads
 * the global layer alone (the base host row is disabled — see
 * `dsh-web-app/cordis.patch.yml`). Every skill the user installs into
 * `~/.dsh/skills` would therefore be invisible to the canvas, even though the
 * skill library panel lists it. So the local library is read straight from disk
 * as a second source, and both `list` and `get` consult it — the disk source is
 * also what makes a heavy run's body load without the agent's own scope.
 *
 * The canvas is one host surface shared by every session, so it deliberately
 * offers the union: registry entries win a name collision (a deployment-level
 * provider outranks a user install), and the local scan fills the rest.
 * @param skills - the injected `ctx.skills` service.
 * @param options - `root` resolves the local skill library root; omitted (as in
 *   narrow harnesses) leaves only the registry source.
 * @returns the runner's registry seam.
 */
export function createSkillRegistryBackend(
  skills: CanvasSkillServices['skills'],
  options: { root?: () => string } = {},
): SkillRegistryBackend {
  const localRoot = (): string | undefined => options.root?.()
  const localSkills = async (): Promise<LocalSkill[]> => {
    const root = localRoot()
    if (root === undefined) return []
    return await listLocalSkills(root).catch(() => [])
  }
  return {
    list: async () => {
      const listed = await skills.list()
      const merged = new Map<string, ExternalSkillSummary>()
      for (const skill of await localSkills()) {
        merged.set(skill.name, {
          name: skill.name,
          description: skill.description,
          ...skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse },
          path: skill.path,
          source: 'filesystem',
        })
      }
      for (const summary of listed) {
        if (summary.invocation?.modelInvocable === false) continue
        merged.set(summary.name, {
          name: summary.name,
          description: summary.description,
          ...summary.whenToUse === undefined ? {} : { whenToUse: summary.whenToUse },
          ...summary.path === undefined ? {} : { path: summary.path },
          ...summary.metadata === undefined ? {} : { metadata: summary.metadata },
        })
      }
      return [...merged.values()]
    },
    get: async name => {
      const definition = await skills.get(name)
      if (definition !== undefined) {
        return {
          name: definition.name,
          content: definition.content,
          ...definition.metadata === undefined ? {} : { metadata: definition.metadata },
        }
      }
      const root = localRoot()
      const local = root === undefined ? undefined : await readLocalSkill(root, name).catch(() => undefined)
      return local === undefined ? undefined : { name: local.name, content: local.content }
    },
  }
}

/** Content type for a saved image file name (object uploads). */
function mimeOfPath(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.webp': return 'image/webp'
    case '.gif': return 'image/gif'
    default: return 'image/png'
  }
}
import { ImageGenerationRuntime, type ChannelsView, type RuntimeChannel } from './generation-runtime.ts'
import { registerAgentImageTools } from './agent-image-tools.ts'
import { registerCanvasEditingTools } from './agent-canvas-tools.ts'
import { registerEditImageCommand } from './edit-image-command.ts'
import { setImageDataRoot, imageDataRoot } from './image-storage-path.ts'
import { presetById } from './presets.ts'
import { chatComplete, type PromptEndpoint, type PromptEndpointOverride, type PromptModelConfig } from './prompt-enhancer.ts'
import { SkillRunner, setSkillTranslate, canvasSkillCopy, type SkillAgentBackend, type SkillAgentHandle, type SkillCanvasBackend, type SkillChatBackend, type SkillRegistryBackend } from './skill-runner.ts'
import { installFromArchive, installFromUrl, knownSkillUrl, listLibrary, listLocalSkills, readLocalSkill, removeSkill, SkillStoreError, skillsRoot, type LocalSkill, type LocalSkillIssue } from './skill-store.ts'
import { applySkillConfigSteps, asConfigDict, configNote, configView, missingFields, parseSkillConfigManifest, readSkillConfigFile, skillConfigKey, valuesFor, type SkillConfigDeclaration, type SkillConfigIssue, type SkillConfigStore } from './skill-config.ts'
import { recipeFor } from './skill-config-recipes.ts'
import { EDITABLE_PPT_SKILL, type ExternalSkillSummary } from './skills-catalog.ts'
import { redactDiagnosticText } from './diagnostics-store.ts'
import { PptRuntime } from './ppt-runtime.ts'
import { canvasStore } from './canvas-store.ts'
import { CanvasPresence } from './canvas-presence.ts'
import { imageGenLanguageOf, interpolate } from './locale-tables.ts'
import { effectiveDownloadTimeoutMs } from './download-timeout.ts'

/** Stable cordis plugin name. */
export const name = 'imagegen'

/** Services required before the surfaces can mount. */
export const inject = ['webServer', 'systemPrompt', 'commands']

// Internals re-exported for smoke tests and host-side debugging; the plugin
// contract only requires name / inject / Config / apply.
export { makeRoutes } from './routes.ts'
export { SubscriptionManager, vendorOf, subscriptionOauthRef } from './subscription/manager.ts'
export { generateImage, ImageGenError } from './engine.ts'
export { promptCharLimit } from './model-catalog.ts'
export { analyzeLayers, normalizeLayerPlan, MAX_LAYER_IMAGE_BYTES } from './layer-analyzer.ts'
export { ImageGenerationRuntime } from './generation-runtime.ts'
export { registerAgentImageTools, resolveAgentImageModel } from './agent-image-tools.ts'
export { CanvasPresence } from './canvas-presence.ts'
export { latestSessionImage, registerEditImageCommand } from './edit-image-command.ts'
export { appendGallery, clearGallery, listGallery, readGalleryImage, removeGallery, updateGalleryTags } from './gallery-store.ts'
export { PptProgressMonitor, pptActivity } from './ppt-progress.ts'
export { runDeckPipeline, type DeckPipelineDeps, type DeckPipelineResult } from './ppt-deck-pipeline.ts'
export { acceptDeck, inspectDeck, type DeckAcceptance, type DeckInspection, type DeckRejection } from './ppt-deck-check.ts'
export { PptTaskStore } from './ppt-task-store.ts'
export { PptRuntime } from './ppt-runtime.ts'
export { agentSessionFailure, SkillRunner, setSkillTranslate, setSkillLanguage, canvasSkillCopy } from './skill-runner.ts'
export { builtinCanvasSkills, canvasSkillCatalog, EDITABLE_PPT_SKILL, findCanvasSkill, isEditablePptSkill, mergeExternalSkills, tierOfExternalSkill } from './skills-catalog.ts'
export { extractFileText, MAX_EXTRACTED_CHARS } from './file-text.ts'
export { buildFilePreview, MAX_PREVIEW_CHARS, type FilePreviewInput } from './file-preview.ts'
export { classifySource, inspectSkillMarkdown, installableSkillName, installFromArchive, installFromUrl, isDshSkillName, isValidSkillName, KNOWN_SKILL_SOURCES, knownSkillUrl, listLibrary, listLocalSkills, parseSkillFrontmatter, readLocalSkill, removeSkill, SkillStoreError, skillsRoot, MAX_SKILL_ARCHIVE_BYTES, type LocalSkill, type LocalSkillIssue } from './skill-store.ts'
export { applySkillConfigSteps, configNote, configView, missingFields, parseSkillConfigManifest, readSkillConfigFile, resolveConfigTarget, skillConfigKey, valuesFor, PYTHON_UTF8_ENV, runCommand, type SkillConfigDeclaration, type SkillConfigIssue, type SkillConfigStore } from './skill-config.ts'
export { recipeFor, recipeNames } from './skill-config-recipes.ts'
export { isZipDirectory, readZipDirectory, readZipEntry } from './zip.ts'
export { canvasStore, isBlockedFileName, fileKindOf, MAX_CANVAS_FILE_BYTES, mimeFromFileName, safeFileName } from './canvas-store.ts'
export { clearDiagnostics, listDiagnostics, networkErrorFields, redactDiagnosticText, recordDiagnostic, DIAGNOSTIC_MAX, type DiagnosticEntry } from './diagnostics-store.ts'

/** The branded settings namespace of this plugin (the card edits it). */
export const ImageGenSettingsNamespace = settingsNamespaceCompat(IMAGEGEN_SETTINGS_NAMESPACE)

/**
 * Plugin config, validated by the same-named schemastery schema.
 *
 * Channels own the endpoint + model catalog. The API key of each channel lives
 * in `channelSecrets` (a secret dict keyed by channel id) instead of inside the
 * channel objects — dsh-settings redaction supports dict/array containers, but
 * path ops cannot reach inside arrays, so a whole-array write must never carry
 * secrets it would clobber.
 */
export interface Config {
  /** Profile-only opt-in for authenticated browser-owner remote routes. */
  remoteAccess?: 'read-only' | 'trusted-host'
  /** Master switch for the plugin (routes, prompt section). */
  enabled?: boolean
  /** Announce the plugin in every agent's system prompt. */
  announceToAgent?: boolean
  /** Allow Agents to submit and retrieve image-generation tasks. */
  allowAgentImageGeneration?: boolean
  /** Configured channels (each: name, endpoint, model catalog). */
  channels?: ChannelConfig[]
  /** Per-channel API keys, keyed by channel id. */
  channelSecrets?: Record<string, string>
  /** Channel used when a request does not name one. */
  defaultChannelId?: string
  /** Model alias selected by default for GUI, canvas and Agent generation. Empty uses the first configured model. */
  defaultModel?: string
  /** Optional OpenAI-compatible chat endpoint for prompt enhancement. */
  promptApiUrl?: string
  /** Optional secret for the prompt enhancement endpoint. */
  promptApiKey?: string
  /** Chat model used to expand short image prompts. */
  promptModel?: string
  /**
   * Image channel that backs the chat model when no custom endpoint is set.
   * Empty means "pick automatically" (the default model's channel, then the
   * default channel, then the first API-key channel).
   */
  promptChannelId?: string
  /** Local root for generated/history/gallery/canvas images. Empty keeps the default under DSH_HOME. */
  localStoragePath?: string
  /**
   * Budget for downloading one finished image from the upstream URL, in
   * seconds. Large PNGs over a slow link need more than the historical 60 s;
   * clamped to 10–600 s.
   */
  downloadTimeoutSeconds?: number
  /**
   * While the studio is open, hand the whole left column to image history: the
   * shell's brand row, New Session button and panel list step aside so the
   * history list owns the height, with `回到对话` at its top. Off keeps the
   * shell's own navigation visible beside the history.
   */
  sidebarTakeover?: boolean
  /** Sync saved images to an S3-compatible object store (COS / OSS / Qiniu S3 …). */
  storageEnabled?: boolean
  /** S3-compatible endpoint URL including the bucket (virtual-hosted or path style). */
  storageEndpoint?: string
  /** Provider region for SigV4 scope, e.g. ap-guangzhou / oss-cn-hangzhou. */
  storageRegion?: string
  /** Object key prefix, default 'dsh-imagegen'. */
  storagePrefix?: string
  /** S3 access key id. */
  storageAccessKey?: string
  /** S3 secret access key (stored redacted). */
  storageSecretKey?: string
  /** Optional host-side ImgBB credential for explicit shares. */
  shareImgBBKey?: string
  /** Upload gallery additions (default on when storage is enabled). */
  storageSyncGallery?: boolean
  /** Also upload history images. */
  storageSyncHistory?: boolean
  /* ------------------------- infinite-canvas skills ------------------------- */
  /** Master switch for canvas skills (menu, runs, produced nodes). */
  skillsEnabled?: boolean
  /** Allow heavy skills, which run a headless DSH agent (slow, token-hungry). */
  allowHeavySkills?: boolean
  /** External-skill allowlist (comma/newline separated; empty = all installed). */
  skillAllowlist?: string
  /** Working directory for heavy skill runs; empty uses `<data>/canvas/runs`. */
  skillOutputDir?: string
  /** Heavy-skill timeout in minutes (0 disables the timeout). */
  skillHeavyTimeoutMinutes?: number
  /** Headless-agent preset used for heavy runs; empty uses the host default. */
  skillAgentPreset?: string
  /* ------------------------- deck (image → PPTX) pipeline ------------------- */
  /**
   * How the image → editable PPT conversion executes. `local` drives the
   * upstream `editppt` CLI from this host process and asks the chat model only
   * for per-page judgement; `agent` keeps the headless-agent driver.
   */
  pptExecutionMode?: 'local' | 'agent'
  /** Pages rebuilt at once by the local pipeline (1-3). */
  pptConcurrency?: number
  /** Per-page budget in minutes for the local pipeline. */
  pptPageBudgetMinutes?: number
  /**
   * How much of the source page's visual layer the pipeline rebuilds.
   * `hybrid` restores measured panels/lines and photo crops, and asks the image
   * backend for a clean base when a page is artwork-dominated; `regions` never
   * spends image quota (such a page then fails with a reason instead of
   * silently shipping a text-only slide); `text` is typography only.
   */
  pptVisualMode?: 'hybrid' | 'regions' | 'text'
  /**
   * Whether the image → PPT entry is advertised anywhere. Off by default: the
   * deck pipeline needs a user-installed skill plus a vision model, and its
   * results were not good enough to show. Routes stay reachable when re-enabled.
   */
  pptModeEnabled?: boolean
  /* --------------------------- skill configuration -------------------------- */
  /**
   * Per-skill configuration values declared by `skill.config.json`, keyed
   * `<skill>/<field>` (see `docs/skill-config.md`). Non-secret values only; the
   * secret half lives in `skillConfigSecrets`.
   */
  skillConfig?: Record<string, string>
  /** Secret half of the skill configuration, stored redacted. */
  skillConfigSecrets?: Record<string, string>
  /* ----- deprecated legacy single-endpoint fields (migrated to channels) ----- */
  /** Legacy base URL; synthesized into the default channel on upgrade. */
  apiUrl?: string
  /** Legacy secret; migrated into channelSecrets on upgrade. */
  apiKey?: string
  /** Legacy allow-list; migrated into the default channel's catalog. */
  imageModels?: string[]
}

const configSchema = z.object({
  // Deliberately NONvolatile: only the host profile may grant remote authority.
  remoteAccess: z.union([z.const('read-only'), z.const('trusted-host')]).default('read-only'),
  enabled: z.boolean().default(true).volatile(),
  announceToAgent: z.boolean().default(true).volatile(),
  allowAgentImageGeneration: z.boolean().default(true).volatile(),
  channels: z.array(z.object({
    id: z.string(),
    preset: z.string().default(''),
    name: z.string().default(''),
    apiUrl: z.string().default(''),
    apiUrlFull: z.boolean().default(false),
    editViaGenerations: z.boolean().default(false),
    imageEditTransport: z.union([z.const('auto'), z.const('json-inline'), z.const('json-url')]).default('auto'),
    referenceUploadUrl: z.string().default(''),
    // Only models advertising the capability receive these preferences.
    watermark: z.boolean().default(true),
    promptExtend: z.boolean().default(true),
    extraBody: z.dict(z.any()).default({}),
    protocol: z.union([z.const('auto'), z.const('images'), z.const('chat-completions'), z.const('gemini')]).default('auto'),
    auth: z.union([z.const('api-key'), z.const('subscription')]).default('api-key'),
    subscription: z.string().default(''),
    models: z.array(z.object({
      alias: z.string(),
      id: z.string(),
    })).default([]),
  })).default([]).volatile(),
  channelSecrets: z.dict(z.string().role('secret')).default({}).volatile(),
  defaultChannelId: z.string().default('').volatile(),
  defaultModel: z.string().default('').volatile(),
  promptApiUrl: z.string().default('').volatile(),
  promptApiKey: z.string().role('secret').default('').volatile(),
  promptModel: z.string().default('').volatile(),
  promptChannelId: z.string().default('').volatile(),
  localStoragePath: z.string().default('').volatile(),
  downloadTimeoutSeconds: z.number().default(60).volatile(),
  sidebarTakeover: z.boolean().default(true).volatile(),
  storageEnabled: z.boolean().default(false).volatile(),
  storageEndpoint: z.string().default('').volatile(),
  storageRegion: z.string().default('').volatile(),
  storagePrefix: z.string().default('dsh-imagegen').volatile(),
  storageAccessKey: z.string().default('').volatile(),
  storageSecretKey: z.string().role('secret').default('').volatile(),
  shareImgBBKey: z.string().role('secret').default('').volatile(),
  storageSyncGallery: z.boolean().default(true).volatile(),
  storageSyncHistory: z.boolean().default(false).volatile(),
  skillsEnabled: z.boolean().default(true).volatile(),
  allowHeavySkills: z.boolean().default(true).volatile(),
  skillAllowlist: z.string().default('').volatile(),
  skillOutputDir: z.string().default('').volatile(),
  skillHeavyTimeoutMinutes: z.number().default(20).volatile(),
  skillAgentPreset: z.string().default('').volatile(),
  pptExecutionMode: z.union([z.const('local'), z.const('agent')]).default('local').volatile(),
  pptConcurrency: z.number().default(2).volatile(),
  pptPageBudgetMinutes: z.number().default(6).volatile(),
  pptVisualMode: z.union([z.const('hybrid'), z.const('regions'), z.const('text')]).default('hybrid').volatile(),
  pptModeEnabled: z.boolean().default(false).volatile(),
  skillConfig: z.dict(z.string()).default({}).volatile(),
  skillConfigSecrets: z.dict(z.string().role('secret')).default({}).volatile(),
  apiUrl: z.string().default('').volatile(),
  apiKey: z.string().role('secret').default('').volatile(),
  imageModels: z.array(z.string()).default([]).volatile(),
})

// The public schema type stays the plain Config shape for plugin consumers;
// the loader resolves these top-level fields to Volatile references.
export const Config: z<Config> = configSchema as unknown as z<Config>

/** One live config field exposed by schemastery's volatile resolver. */
interface VolatileValue<T> {
  get: () => T
}

/** Read a value that may be a volatile config reference. */
function unwrapVolatileValue<T>(value: unknown): T {
  if (typeof value === 'object' && value !== null && typeof (value as { get?: unknown }).get === 'function') {
    return (value as VolatileValue<T>).get()
  }
  return value as T
}

/** Detach the plain Config view from the loader's top-level volatile fields. */
function unwrapConfig(value: unknown): Config {
  if (typeof value !== 'object' || value === null) return {}
  const out: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(value)) out[key] = unwrapVolatileValue(field)
  return out as Config
}

/** Schema defaults, re-read for hand-built contexts (the loader applies them normally). */
const DEFAULT_ENABLED = true
const DEFAULT_ANNOUNCE = true
const DEFAULT_ALLOW_AGENT_IMAGE_GENERATION = true

/** Order of the announcement section within the tool-guidance band. */
const SECTION_ORDER = 150

/** Model-facing announcement: plugin presence, capabilities, and limits. */
export const IMAGEGEN_GUIDANCE = '本机已安装「无限画布」插件（dsh-infinite-canvas-xaihi，社区魔改自 dsh-imagegen）。主界面在侧边栏「无限画布」，设置在「设置 → 无限画布」。无限画布以节点工作台组织 AI 图像生成：文本节点作为提示词，图片节点作为参考图，生成配置节点决定提示词/模型/尺寸/质量/张数；任务完成后生成图片节点保留提示词来源。'

/** Append the live channel × model table and Agent tool routing guidance. */
function guidanceFor(channels: RuntimeChannel[], defaultChannelId: string, defaultModel: string, toolsEnabled = true): string {
  if (!toolsEnabled) {
    return `${IMAGEGEN_GUIDANCE} 当前设置已关闭「工具注入」，你无法调用无限画布的 canvas_* 工具；如用户需要，请让其在「设置 → 无限画布 → 通用」开启工具注入。`
  }
  const toolGuide = '可用工具（均以 canvas_ 开头，全部在宿主持久化文档上后台工作，不需要当前界面停留在无限画布，也不需要打开画布页面；可选 canvas_id 指定画布，省略时用当前打开的画布或最近更新的画布）：canvas_state 读取画布节点、连线、revision 及在线选中项；canvas_view 查看图片节点（可传 node_ids 在后台查看，或省略使用在线选中项）；canvas_add_node 创建文本/生成配置/图片/草图节点（图片可用 task_id、source_node_id 或 local_path）；canvas_update_node 修改标题、位置、宽高、文本、配置节点的提示词/模型/渠道/尺寸/质量/张数；canvas_connect 连接两个节点；canvas_generate_image 用显式提示词生成图片；canvas_edit_image 编辑图片（source_image、在线选中的 canvas_selection，或后台可用的 source_node_id）；canvas_run_config_node 以画布里的生成配置节点为准执行生图/图生图：读取该节点的 prompt/model/channel_id/size/quality/count，自动收集连入的文本节点与图片节点（第一张图作底图，其余作参考图），任务结果默认自动在配置节点右侧创建图片节点并连线；canvas_get_task / canvas_cancel_task 查询或取消任务。要按用户画布配置生成时优先用 canvas_run_config_node；要搭流程时先 canvas_add_node + canvas_connect 建好文本、图片、配置节点再运行。'
  if (channels.length === 0) {
    return `${IMAGEGEN_GUIDANCE} ${toolGuide} 尚未配置任何渠道：请先让用户打开「设置 → 无限画布」添加渠道并填写 API 地址与密钥。`
  }
  const table = channels.map(channel => {
    const aliases = channel.models.map(model => model.alias).join('、')
    const mark = channel.id === defaultChannelId ? '（默认渠道）' : ''
    const key = channel.apiKey === '' ? '（未填密钥）' : ''
    const models = channel.models.length === 0 ? '未配置模型' : `可用模型：${aliases}`
    return `渠道「${channel.name}」${mark}[${channel.apiUrl}] ${models}${key}`
  }).join('；')
  const fallback = defaultModel === ''
    ? '未指定模型时若仅一个可用模型可直接生成，若有多个应先询问用户选择「渠道 + 模型」。'
    : `未指定模型时默认使用「${defaultModel}」。`
  return `${IMAGEGEN_GUIDANCE} ${toolGuide} 当前渠道与模型：${table}。用户指定模型名时取该模型所属渠道（多渠道同名用默认渠道）；${fallback}`
}

/** Normalize raw channel entries into the wire shape (schema-adjacent guard). */
function normalizeChannels(value: unknown): ChannelConfig[] {
  if (!Array.isArray(value)) return []
  const out: ChannelConfig[] = []
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue
    const raw = item as Record<string, unknown>
    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (id === '') continue
    const models: ModelMapping[] = []
    if (Array.isArray(raw.models)) {
      for (const entry of raw.models) {
        if (entry === null || typeof entry !== 'object') continue
        const record = entry as Record<string, unknown>
        const alias = typeof record.alias === 'string' ? record.alias.trim() : ''
        const upstream = typeof record.id === 'string' ? record.id.trim() : ''
        if (alias === '') continue
        models.push({ alias, id: upstream === '' ? alias : upstream })
      }
    }
    out.push({
      id,
      preset: typeof raw.preset === 'string' ? raw.preset : '',
      name: typeof raw.name === 'string' ? raw.name.trim() : '',
      apiUrl: typeof raw.apiUrl === 'string' ? raw.apiUrl.trim() : '',
      apiUrlFull: raw.apiUrlFull === true,
      ...(raw.editViaGenerations === true ? { editViaGenerations: true } : {}),
      ...(isImageEditTransport(raw.imageEditTransport) && raw.imageEditTransport !== 'auto' ? { imageEditTransport: raw.imageEditTransport } : {}),
      ...(typeof raw.referenceUploadUrl === 'string' && raw.referenceUploadUrl.trim() !== '' ? { referenceUploadUrl: raw.referenceUploadUrl.trim() } : {}),
      ...raw.watermark === false ? { watermark: false } : {},
      ...raw.promptExtend === false ? { promptExtend: false } : {},
      ...(raw.extraBody === undefined ? {} : { extraBody: raw.extraBody as ChannelConfig['extraBody'] }),
      ...isChannelProtocolPreference(raw.protocol) ? { protocol: raw.protocol } : {},
      ...raw.auth === 'subscription' ? { auth: 'subscription' as const } : {},
      ...isSubscriptionProvider(raw.subscription) ? { subscription: raw.subscription } : {},
      models,
    })
  }
  return out
}

/** Effective config (schema defaults applied + legacy migration). */
export interface EffectiveConfig {
  enabled: boolean
  announceToAgent: boolean
  allowAgentImageGeneration: boolean
  channels: RuntimeChannel[]
  defaultChannelId: string
  defaultModel: string
  promptApiUrl: string
  promptApiKey: string
  promptModel: string
  /** Channel chosen for the chat model; empty means automatic reuse. */
  promptChannelId: string
  storage: {
    enabled: boolean
    endpoint: string
    region: string
    accessKey: string
    secretKey: string
    prefix: string
    syncGallery: boolean
    syncHistory: boolean
  }
  /** Budget for downloading one result image, in milliseconds (10 s – 10 min). */
  downloadTimeoutMs: number
  /** Whether the studio claims the whole left column while it is open. */
  sidebarTakeover: boolean
  /** Infinite-canvas skill settings. */
  skills: {
    enabled: boolean
    allowHeavy: boolean
    allowlist: string[]
    outputDir: string
    heavyTimeoutMs: number
    agentPreset: string
    /** Deck driver selection; `local` never touches the agent runtime. */
    deckMode: 'local' | 'agent'
    /** Local-pipeline page concurrency, clamped to 1-3. */
    deckConcurrency: number
    /** Local-pipeline per-page budget in milliseconds. */
    deckPageBudgetMs: number
    /**
     * Visual depth for the local pipeline: `imagegen` (hybrid: measured shapes +
     * crops, clean base for artwork pages), `regions` (never spends image quota),
     * `off` (typography only).
     */
    deckVisualMode: 'imagegen' | 'regions' | 'off'
    /** Whether the deck entry is advertised at all (off by default). */
    pptEnabled: boolean
  }
  /** Per-skill configuration values, secrets included (host side only). */
  skillConfig: SkillConfigStore
}

/** Whether a channel can back the optional chat model without subscription routing. */
function isReusablePromptChannel(channel: RuntimeChannel): boolean {
  return channel.auth !== 'subscription'
    && channel.apiUrlFull !== true
    && channel.apiUrl.trim() !== ''
    // Gemini-native channels speak generateContent, not chat/completions;
    // they cannot back prompt enhancement until that path is implemented.
    && resolveChannelProtocol(channel.apiUrl, channel.protocol) !== 'gemini'
}

/**
 * Resolve the optional chat endpoint and report where it came from.
 *
 * Order: an explicit custom URL, then the chosen channel, then the automatic
 * reuse order (the default model's channel, the default channel, any API-key
 * channel). Keeping the source in the result lets the settings card and the
 * detection route say which channel is actually in use instead of guessing.
 * @param value - effective plugin config.
 * @param override - unsaved card draft; only honored for loopback callers.
 * @returns endpoint, model, and its origin.
 */
export function resolvePromptEndpoint(value: EffectiveConfig, override?: PromptEndpointOverride): PromptEndpoint {
  const model = value.promptModel
  const draftUrl = (override?.apiUrl ?? '').trim()
  if (draftUrl !== '' || value.promptApiUrl !== '') {
    const apiUrl = draftUrl !== '' ? draftUrl : value.promptApiUrl
    const draftKey = (override?.apiKey ?? '').trim()
    // A custom endpoint only ever uses its own key. Falling back to an image
    // channel's key here would send one service's credential to another (#84).
    if (draftKey !== '') return { apiUrl, apiKey: draftKey, model, origin: 'custom', keySource: 'draft' }
    if (value.promptApiKey !== '') return { apiUrl, apiKey: value.promptApiKey, model, origin: 'custom', keySource: 'custom' }
    return { apiUrl, apiKey: '', model, origin: 'custom', keySource: 'none' }
  }

  const requestedId = ((override?.channelId ?? '').trim() || (value.promptChannelId ?? '')).trim()
  if (requestedId !== '') {
    const requested = value.channels.find(channel => channel.id === requestedId)
    if (requested === undefined) return { apiUrl: '', apiKey: '', model, origin: 'none', keySource: 'none', issue: 'missing' }
    if (requested.auth === 'subscription') return { apiUrl: '', apiKey: '', model, origin: 'none', keySource: 'none', channelId: requested.id, channelName: requested.name, issue: 'subscription' }
    if (requested.apiUrlFull === true) return { apiUrl: '', apiKey: '', model, origin: 'none', keySource: 'none', channelId: requested.id, channelName: requested.name, issue: 'full-url' }
    if (resolveChannelProtocol(requested.apiUrl, requested.protocol) === 'gemini') return { apiUrl: '', apiKey: '', model, origin: 'none', keySource: 'none', channelId: requested.id, channelName: requested.name, issue: 'gemini' }
    if (!isReusablePromptChannel(requested)) return { apiUrl: '', apiKey: '', model, origin: 'none', keySource: 'none', channelId: requested.id, channelName: requested.name, issue: 'missing' }
    return { apiUrl: requested.apiUrl, apiKey: requested.apiKey, model, origin: 'channel', keySource: 'channel', channelId: requested.id, channelName: requested.name }
  }

  const modelChannel = value.defaultModel === ''
    ? undefined
    : value.channels.find(channel => isReusablePromptChannel(channel)
      && channel.models.some(entry => entry.alias === value.defaultModel))
  const defaultChannel = value.channels.find(channel => channel.id === value.defaultChannelId)
  const reusable = [modelChannel, defaultChannel, ...value.channels].find(
    (channel): channel is RuntimeChannel => channel !== undefined && isReusablePromptChannel(channel),
  )
  if (reusable === undefined) return { apiUrl: '', apiKey: '', model, origin: 'none', keySource: 'none' }
  return {
    apiUrl: reusable.apiUrl,
    apiKey: reusable.apiKey,
    model,
    origin: 'channel',
    keySource: 'channel',
    channelId: reusable.id,
    channelName: reusable.name,
  }
}

/**
 * Resolve the optional chat endpoint. Keeping this separate from image
 * generation matters when subscription channels appear first: blank prompt
 * fields must reuse a real API-key channel, not the first configured row.
 */
export function resolvePromptModelConfig(value: EffectiveConfig, override?: PromptEndpointOverride): PromptModelConfig {
  const { apiUrl, apiKey, model } = resolvePromptEndpoint(value, override)
  return { apiUrl, apiKey, model }
}

/**
 * Mount the settings section, routes, and announcement.
 * @param ctx - host plugin context carrying webServer/systemPrompt.
 * @param config - resolved plugin config (schema defaults applied by the loader).
 */
let syncAgentSurfaces: () => void = () => {}

export function apply(ctx: Context, config?: Config): (() => void) | void {
  // The live source the surfaces read: the settings section once the settings
  // service is attached, the composition entry otherwise.
  let current: () => Config = () => config ?? {}
  const resolve = (): EffectiveConfig => {
    const value = unwrapConfig(current())
    setImageDataRoot(value.localStoragePath)
    let channels = normalizeChannels(value.channels)
    // Settings scopes are deep-frozen by the host. Legacy migration adds the
    // synthesized default-channel secret, so always work on a detached copy.
    const secrets: Record<string, string> = { ...(value.channelSecrets ?? {}) }
    // Legacy single-endpoint migration: no channels yet → synthesize the
    // default channel from the old flat fields so upgrades never break.
    if (channels.length === 0) {
      const legacyUrl = typeof value.apiUrl === 'string' ? value.apiUrl.trim() : ''
      const legacyModels: ModelMapping[] = Array.isArray(value.imageModels)
        ? value.imageModels
          .filter((model): model is string => typeof model === 'string' && model.trim() !== '')
          .map(model => ({ alias: model.trim(), id: model.trim() }))
        : []
      if (legacyUrl !== '' || legacyModels.length > 0) {
        channels = [{ id: 'default', preset: '', name: '默认渠道', apiUrl: legacyUrl, apiUrlFull: false, models: legacyModels }]
        const legacyKey = typeof value.apiKey === 'string' ? value.apiKey.trim() : ''
        if (legacyKey !== '') secrets['default'] = legacyKey
      }
    }
    const named = channels.map(channel => ({
      ...channel,
      name: channel.name === '' ? (presetById(channel.preset)?.name ?? '未命名渠道') : channel.name,
    }))
    const defaultChannelId = typeof value.defaultChannelId === 'string' && named.some(channel => channel.id === value.defaultChannelId)
      ? value.defaultChannelId
      : named[0]?.id ?? ''
    const aliases = [...new Set(named.flatMap(channel => channel.models.map(model => model.alias)))]
    const defaultModel = typeof value.defaultModel === 'string' && aliases.includes(value.defaultModel.trim())
      ? value.defaultModel.trim()
      : ''
    return {
      enabled: value.enabled ?? DEFAULT_ENABLED,
      announceToAgent: value.announceToAgent ?? DEFAULT_ANNOUNCE,
      allowAgentImageGeneration: value.allowAgentImageGeneration ?? DEFAULT_ALLOW_AGENT_IMAGE_GENERATION,
      channels: named.map(channel => ({
        ...channel,
        apiKey: typeof secrets[channel.id] === 'string' ? secrets[channel.id] : '',
      })),
      defaultChannelId,
      defaultModel,
      promptApiUrl: typeof value.promptApiUrl === 'string' ? value.promptApiUrl.trim() : '',
      promptApiKey: typeof value.promptApiKey === 'string' ? value.promptApiKey.trim() : '',
      promptModel: typeof value.promptModel === 'string' ? value.promptModel.trim() : '',
      promptChannelId: typeof value.promptChannelId === 'string' ? value.promptChannelId.trim() : '',
      storage: {
        enabled: value.storageEnabled ?? false,
        endpoint: typeof value.storageEndpoint === 'string' ? value.storageEndpoint.trim() : '',
        region: typeof value.storageRegion === 'string' ? value.storageRegion.trim() : '',
        accessKey: typeof value.storageAccessKey === 'string' ? value.storageAccessKey.trim() : '',
        secretKey: typeof value.storageSecretKey === 'string' ? value.storageSecretKey.trim() : '',
        prefix: typeof value.storagePrefix === 'string' && value.storagePrefix.trim() !== '' ? value.storagePrefix.trim() : 'dsh-imagegen',
        syncGallery: value.storageSyncGallery ?? true,
        syncHistory: value.storageSyncHistory ?? false,
      },
      downloadTimeoutMs: effectiveDownloadTimeoutMs(value.downloadTimeoutSeconds),
      sidebarTakeover: value.sidebarTakeover ?? true,
      skills: {
        enabled: value.skillsEnabled ?? true,
        allowHeavy: value.allowHeavySkills ?? true,
        allowlist: (value.skillAllowlist ?? '')
          .split(/[\n,]/)
          .map(item => item.trim())
          .filter(item => item !== ''),
        outputDir: typeof value.skillOutputDir === 'string' ? value.skillOutputDir.trim() : '',
        heavyTimeoutMs: Math.max(0, Math.round((value.skillHeavyTimeoutMinutes ?? 20) * 60_000)),
        agentPreset: typeof value.skillAgentPreset === 'string' ? value.skillAgentPreset.trim() : '',
        deckMode: value.pptExecutionMode === 'agent' ? 'agent' : 'local',
        deckConcurrency: Math.min(3, Math.max(1, Math.round(value.pptConcurrency ?? 2))),
        deckPageBudgetMs: Math.max(60_000, Math.round((value.pptPageBudgetMinutes ?? 6) * 60_000)),
        deckVisualMode: value.pptVisualMode === 'text' ? 'off' : value.pptVisualMode === 'regions' ? 'regions' : 'imagegen',
        pptEnabled: value.pptModeEnabled === true,
      },
      skillConfig: {
        values: asConfigDict(value.skillConfig),
        secrets: asConfigDict(value.skillConfigSecrets),
      },
    }
  }

  // Transient helper used by several mount points below: resolve the shared
  // channel view once per access; the runtime then picks per-request creds and
  // the download budget.
  const channelsView = (): ChannelsView => {
    const value = resolve()
    return { channels: value.channels, defaultChannelId: value.defaultChannelId, downloadTimeoutMs: value.downloadTimeoutMs }
  }

  // Browser endpoints and Agent tools share the exact same serial queue. This
  // keeps image persistence, cancellation, and retries coherent across both
  // entry points; Agent tools wait for their task result by default and render
  // images in the tool result instead of injecting a synthetic user message.
  const subscriptions = new SubscriptionManager(ctx)
  const runtime = new ImageGenerationRuntime(channelsView, undefined, subscriptions)
    const canvasPresence = new CanvasPresence()

  // Host-rendered copy (skill catalog labels, run errors, produced node titles)
  // resolves through the same dictionaries the browser bundle ships, so a run
  // started in Chinese never answers in English.
  setSkillTranslate((key, params, language) => interpolate(key, params, imageGenLanguageOf(language)))

  // The canvas skill runner is assembled lazily: its chat tier needs only the
  // prompt-enhancement endpoint (always available), while the heavy tier needs
  // the host agent runtime. `setSkillRuntime` is called from the soft injection
  // below, and routes read it per request — so a deployment without the agent
  // runtime still gets the built-in light actions.
  const pptRuntime = new PptRuntime(imageDataRoot, async () => bundleDirOf(await entryPathFor(EDITABLE_PPT_SKILL)))
  let skillRunner: SkillRunner | undefined
  const resolveSkills = (): EffectiveConfig['skills'] => resolve().skills
  skillRunner = new SkillRunner({
    backend: {
      canvas: canvasStore as unknown as SkillCanvasBackend,
      chat: {
        complete: async options => chatComplete(resolvePromptModelConfig(resolve()), options),
      },
    },
    enabled: () => resolve().enabled && resolveSkills().enabled,
    heavyEnabled: () => resolveSkills().allowHeavy,
    allowlist: () => resolveSkills().allowlist,
    runRoot: () => resolveSkills().outputDir,
    heavyTimeoutMs: () => resolveSkills().heavyTimeoutMs,
    dataRoot: () => imageDataRoot(),
    pptInstallUrl: knownSkillUrl(EDITABLE_PPT_SKILL),
    pptCommand: () => pptRuntime.command(),
    deckMode: () => resolveSkills().deckMode,
    /** Hybrid by default: measured visuals, image backend only for artwork pages. */
    deckVisualMode: () => resolveSkills().deckVisualMode,
    /** The deck entry ships hidden; routes stay available for an opt-in. */
    pptEnabled: () => resolveSkills().pptEnabled,
    deckLimits: () => {
      const value = resolveSkills()
      return { concurrency: value.deckConcurrency, pageBudgetMs: value.deckPageBudgetMs }
    },
    /** The local pipeline needs a vision-capable chat model to read a page. */
    deckChatReady: () => {
      const model = resolvePromptModelConfig(resolve())
      return model.model.trim() !== '' && model.apiUrl.trim() !== ''
    },
    /** Same requirement for every other image → model action. */
    chatReady: () => {
      const model = resolvePromptModelConfig(resolve())
      return model.model.trim() !== '' && model.apiUrl.trim() !== ''
    },
    /** Upstream field contracts, read from the installed skill bundle. */
    pptSkillDoc: async (relative: string) => {
      try {
        const dir = bundleDirOf(await entryPathFor(EDITABLE_PPT_SKILL))
        if (dir === undefined) return undefined
        return await readFile(path.join(dir, relative), 'utf8')
      } catch { return undefined }
    },
  })

  // ---------------------------------------------------------- skill config
  //
  // A skill may declare the settings it needs in `skill.config.json` beside its
  // `SKILL.md` (see docs/skill-config.md). The plugin renders that declaration,
  // stores the values in its own settings namespace, and runs the declared
  // `apply` steps on request. Known skills that ship no declaration are covered
  // by a built-in recipe; everything else keeps its own conventions.

  /** Settings write path, installed by the settings injection further down. */
  let mutateSettings: ((ops: Array<Record<string, unknown>>) => Promise<void>) | undefined
  let settingsNamespace = IMAGEGEN_SETTINGS_NAMESPACE

  /** Entry paths the last library listing resolved, so lookups agree with it. */
  const entryPathByName = new Map<string, string>()

  /** Localize one ignored-declaration reason for the panel. */
  const configIssueText = (language?: string) => (issue: SkillConfigIssue): string => {
    const t = canvasSkillCopy(language)
    switch (issue) {
      case 'unsupported-version': return t('canvas.skills.configIssueVersion')
      case 'empty': return t('canvas.skills.configIssueEmpty')
      default: return t('canvas.skills.configIssueUnreadable')
    }
  }

  /** Resolve one skill's values from the live settings dictionaries. */
  const skillValues = (name: string, declaration: SkillConfigDeclaration): Map<string, string> =>
    valuesFor(declaration, resolve().skillConfig, name)

  /**
   * The library entry path for one skill: the last listing's answer when it has
   * one, else a direct disk read — so a config lookup and the panel agree.
   */
  const entryPathFor = async (name: string): Promise<string | undefined> => {
    const known = entryPathByName.get(name)
    if (known !== undefined) return known
    return (await readLocalSkill(skillsRoot(), name).catch(() => undefined))?.path
  }

  /** Look up a declaration by skill name, reading its path from disk. */
  const declarationByName = async (name: string): Promise<{ declaration?: SkillConfigDeclaration; issue?: SkillConfigIssue }> => {
    const entryPath = await entryPathFor(name)
    return await readCanvasSkillConfig({
      name,
      ...entryPath === undefined ? {} : { entryPath },
      root: skillsRoot(),
      store: resolve().skillConfig,
    })
  }

  /** The directory a `command` step runs in by default (created on demand). */
  const configRunRoot = (name: string): string => {
    const configured = resolveSkills().outputDir.trim()
    const root = configured === '' ? path.join(imageDataRoot(), 'canvas', 'runs') : configured
    return path.join(root, 'skill-config', name)
  }

  // Local skill library (`~/.dsh/skills`): the canvas installs skills the same
  // way a user would by hand, and both the filesystem skill provider (through
  // its watcher) and the canvas catalog below read the same directory — so an
  // install needs no host restart and never stays invisible to node skills.
  let skillRegistryNames: ReadonlyArray<{ name: string; path?: string }> | undefined
  /** One entry's "why the node menu cannot offer this" line, in caller copy. */
  const issueText = (language?: string) => (issue: LocalSkillIssue, name: string): string => {
    const t = canvasSkillCopy(language)
    switch (issue) {
      case 'no-frontmatter': return t('canvas.skills.libraryIssueFrontmatter')
      case 'bad-name': return t('canvas.skills.libraryIssueName', { name })
      case 'no-description': return t('canvas.skills.libraryIssueDescription')
      case 'bad-invocation': return t('canvas.skills.libraryIssueInvocation')
      default: return t('canvas.skills.libraryIssueUserOnly')
    }
  }
  const snapshotLibrary = async (language?: string): Promise<CanvasSkillLibrary> => {
    const library = await listLibrary({
      root: skillsRoot(),
      ...skillRegistryNames === undefined ? {} : { known: skillRegistryNames },
      networkAvailable: true,
      issueText: issueText(language),
    })
    const store = resolve().skillConfig
    const entries = (await Promise.all(library.entries.map(async entry => {
      if (entry.path !== undefined) entryPathByName.set(entry.name, entry.path)
      const found = await readCanvasSkillConfig({
        name: entry.name,
        ...entry.path === undefined ? {} : { entryPath: entry.path },
        root: skillsRoot(),
        store,
        issueText: configIssueText(language),
      })
      return found.view === undefined ? entry : { ...entry, config: found.view }
    }))).filter(entry => tierOfExternalSkill({ name: entry.name, description: entry.description }) !== 'heavy')
    // Heavy-task pipelines are not offered anywhere in the canvas library.
    const catalog = library.catalog.filter(item => tierOfExternalSkill({ name: item.name, description: '' }) !== 'heavy')
    return { ...library, entries, catalog }
  }
  /** Merge one save request into both dictionaries and write them back. */
  const saveSkillValues = async (
    name: string,
    declaration: SkillConfigDeclaration,
    edits: ReadonlyArray<{ id: string; value: string }>,
  ): Promise<void> => {
    if (mutateSettings === undefined) throw new SkillStoreError(canvasSkillCopy()('canvas.skills.configUnwritable'))
    const store = resolve().skillConfig
    const next: SkillConfigStore = { values: { ...store.values }, secrets: { ...store.secrets } }
    const byId = new Map(declaration.manifest.fields.map(field => [field.id, field]))
    for (const edit of edits) {
      const field = byId.get(edit.id)
      if (field === undefined) continue
      const key = skillConfigKey(name, field.id)
      const dict = field.type === 'secret' ? next.secrets : next.values
      if (edit.value.trim() === '') delete dict[key]
      else dict[key] = edit.value
    }
    await mutateSettings([
      { op: 'set', path: ['skillConfig'], value: next.values },
      { op: 'set', path: ['skillConfigSecrets'], value: next.secrets },
    ])
  }
  const skillLibrary = {
    list: async (options?: { language?: string }): Promise<CanvasSkillLibrary> => await snapshotLibrary(options?.language),
    install: async (request: CanvasSkillInstallRequest): Promise<CanvasSkillInstallResult> => {
      const root = skillsRoot()
      const installed: string[] = []
      const failed: Array<{ source: string; message: string }> = []
      let message: string | undefined
      if (request.asset !== undefined) {
        try {
          const found = await canvasStore.readAssets([request.asset])
          const blob = found.get(request.asset.assetId)
          if (blob === undefined) throw new SkillStoreError('上传的压缩包已失效，请重新上传')
          installed.push(await installFromArchive(blob.data, root, request.name ?? 'skill', request.force === true))
        } catch (error) { message = messageOf(error) }
      }
      for (const source of request.sources ?? []) {
        try {
          installed.push(await installFromUrl(source, root, { force: request.force === true, fallbackName: request.name }))
        } catch (error) {
          failed.push({ source, message: messageOf(error) })
        }
      }
      return {
        ok: installed.length > 0,
        installed,
        failed,
        library: await snapshotLibrary(request.language),
        ...message === undefined ? {} : { message },
      }
    },
    remove: async (name: string, options?: { language?: string }): Promise<CanvasSkillRemoveResult> => {
      try {
        const removed = await removeSkill(name, skillsRoot())
        return { ok: true, library: await snapshotLibrary(options?.language), message: removed }
      } catch (error) {
        return { ok: false, library: await snapshotLibrary(options?.language), message: messageOf(error) }
      }
    },
    configSave: async (request: CanvasSkillConfigSaveRequest): Promise<CanvasSkillConfigSaveResult> => {
      try {
        const found = await declarationByName(request.name)
        if (found.declaration === undefined) throw new SkillStoreError(configIssueText(request.language)(found.issue ?? 'empty'))
        await saveSkillValues(request.name, found.declaration, request.values ?? [])
        return { ok: true, library: await snapshotLibrary(request.language) }
      } catch (error) {
        return { ok: false, library: await snapshotLibrary(request.language), message: messageOf(error) }
      }
    },
    configApply: async (request: CanvasSkillConfigApplyRequest): Promise<CanvasSkillConfigApplyResult> => {
      const library = async (): Promise<CanvasSkillLibrary> => await snapshotLibrary(request.language)
      try {
        const found = await declarationByName(request.name)
        if (found.declaration === undefined) throw new SkillStoreError(configIssueText(request.language)(found.issue ?? 'empty'))
        const values = skillValues(request.name, found.declaration)
        const runRoot = configRunRoot(request.name)
        await mkdir(runRoot, { recursive: true })
        const skillDir = bundleDirOf((await readLocalSkill(skillsRoot(), request.name).catch(() => undefined))?.path)
        const declaration = request.name !== EDITABLE_PPT_SKILL ? found.declaration : {
          ...found.declaration,
          manifest: { ...found.declaration.manifest, steps: await Promise.all(found.declaration.manifest.steps.map(async step =>
            step.kind !== 'command' || step.argv[0] !== 'editppt' ? step : { ...step, argv: [await pptRuntime.command(), ...step.argv.slice(1)] })) },
        }
        const results = await applySkillConfigSteps(declaration, values, {
          runRoot,
          ...skillDir === undefined ? {} : { skillDir },
        })
        return {
          ok: results.every(result => result.ok),
          library: await library(),
          steps: results.map(result => ({
            kind: result.step.kind,
            detail: result.detail,
            ok: result.ok,
            ...result.output === undefined ? {} : { output: result.output },
          })),
        }
      } catch (error) {
        return { ok: false, library: await library(), steps: [], message: messageOf(error) }
      }
    },
  }

  // Attach the host skill registry and agent runtime when this deployment has
  // them. Both are optional seams: the plugin must keep working (light tier
  // included) on a host that never mounted them.
  ctx.inject(['skills', 'agents'], sctx => {
    const services = sctx as unknown as CanvasSkillServices
    const unregister = sctx.effect(() => {
      // The canvas catalog unions the host registry with the local library: on
      // the Web surface the registry alone is scope-blind here (see the adapter).
      const registry = createSkillRegistryBackend(services.skills, { root: skillsRoot })
      // The library panel prefers these paths over its own disk guess.
      void registry.list().then(
        listed => { skillRegistryNames = listed.map(item => ({ name: item.name, ...item.path === undefined ? {} : { path: item.path } })) },
        () => { skillRegistryNames = [] },
      )
      // A heavy run needs the preset roster and a model route. Both are optional
      // host services (a minimal host may mount neither), so they are read once
      // here and handed to the composition, which reports a missing model rather
      // than starting a tool-less agent that dies on its first step.
      const presets = sctx.get('agentPresets') as unknown as CanvasAgentPresets | undefined
      const defaultModel = sctx.get('agentDefaultModel') as unknown as CanvasDefaultModel | undefined
      const agents: SkillAgentBackend = {
        available: () => services.agents !== undefined,
        create: async options => await createCanvasSkillAgent({
          agents: services.agents,
          ...presets === undefined ? {} : { presets },
          ...defaultModel === undefined ? {} : { defaultModel },
          agentPreset: resolveSkills().agentPreset,
          sessionId: options.sessionId,
          cwd: options.cwd,
          systemPrompt: options.systemPrompt,
          ...options.signal === undefined ? {} : { signal: options.signal },
          fail: options.fail,
        }),
      }
      skillRunner?.attach({
        registry,
        agents,
        // Skill configuration: the catalog shows which required fields still
        // have no value, and a run carries the exposable values it declared.
        skillConfig: {
          missing: async names => {
            const out = new Map<string, string[]>()
            for (const name of names) {
              const found = await declarationByName(name)
              if (found.declaration === undefined) continue
              const missing = missingFields(found.declaration, skillValues(name, found.declaration))
              if (missing.length > 0) out.set(name, missing)
            }
            return out
          },
          note: async name => {
            const found = await declarationByName(name)
            if (found.declaration === undefined) return undefined
            return configNote(found.declaration, skillValues(name, found.declaration))
          },
        },
      })
      return () => { skillRunner?.attach({}) }
    }, 'dsh-imagegen: canvas skills')
    void unregister
  })

  // Agent tools + prompt guidance mount on their own injected scope so
  // tools/attachments/systemPrompt are all live before registration. The
  // settings hooks below call sync() whenever the two toggles change.
  ctx.inject(['tools', 'attachments'], (toolCtx) => {
    let disposeTools: (() => void) | undefined
    let disposeGuidance: (() => void) | undefined
    const reconcile = (): void => {
      const value = resolve()
      const toolsEnabled = value.enabled && value.allowAgentImageGeneration
      if (toolsEnabled && disposeTools === undefined) {
        const disposeImage = registerAgentImageTools(toolCtx, runtime, () => {
          const live = resolve()
          return {
            enabled: live.enabled,
            allowAgentImageGeneration: live.allowAgentImageGeneration,
            channels: live.channels,
            defaultChannelId: live.defaultChannelId,
            defaultModel: live.defaultModel,
          }
        }, { presence: canvasPresence, canvas: canvasStore })
        const disposeCanvas = registerCanvasEditingTools(toolCtx, {
          presence: canvasPresence,
          canvas: canvasStore,
          runtime,
          enabled: () => {
            const live = resolve()
            return live.enabled && live.allowAgentImageGeneration
          },
        })
        disposeTools = () => {
          disposeCanvas()
          disposeImage()
        }
      } else if (!toolsEnabled && disposeTools !== undefined) {
        disposeTools()
        disposeTools = undefined
      }
      const guidanceEnabled = value.enabled && value.announceToAgent
      if (guidanceEnabled && disposeGuidance === undefined) {
        disposeGuidance = ctx.systemPrompt.section({
          name: 'infinite-canvas:agent-guidance',
          order: 750,
          text: () => {
            const live = resolve()
            return guidanceFor(live.channels, live.defaultChannelId, live.defaultModel, live.enabled && live.allowAgentImageGeneration)
          },
          interpolate: false,
        })
      } else if (!guidanceEnabled && disposeGuidance !== undefined) {
        disposeGuidance()
        disposeGuidance = undefined
      }
    }
    syncAgentSurfaces = reconcile
    toolCtx.effect(() => () => {
      if (syncAgentSurfaces === reconcile) syncAgentSurfaces = () => {}
      if (disposeTools !== undefined) {
        disposeTools()
        disposeTools = undefined
      }
      if (disposeGuidance !== undefined) {
        disposeGuidance()
        disposeGuidance = undefined
      }
    }, 'dsh-infinite-canvas: agent tools')
    reconcile()
  })

  // The route family mounts once, gated on the settings seam (the bridge
  // serves it; without the seam there is nothing to expose). Route handlers
  // read resolve() per request, so config edits apply live. The settings
  // bridge deliberately keeps serving while the plugin is disabled — it is
  // how the user re-enables the plugin from the settings card.
  ctx.inject(['settings', 'attachments'], (sctx) => {
    const seam = sctx.get('settings') as unknown as SettingsSeam
    settingsNamespace = resolveSettingsNamespaceCompat(ctx, seam, ImageGenSettingsNamespace)
    // Skill configuration values are written through the same namespace the
    // settings card edits; the panel never crafts settings ops itself.
    mutateSettings = async ops => { await seam.mutate(settingsNamespace, ops) }

    sctx.effect(
      () => {
        const routes = makeRoutes({
          settings: seam,
          settingsNamespace,
          // Do not read current()/the mutable settings namespace for this grant.
          resolveRemoteAccess: () => config?.remoteAccess === 'trusted-host' ? 'trusted-host' : 'read-only',
          resolveConnection: () => (sctx as unknown as { get(name: string): unknown }).get('connection') as RemoteAccessConnection | undefined,
          resolve: () => {
            const value = resolve()
            const channel = value.channels.find(candidate => candidate.id === value.defaultChannelId) ?? value.channels[0]
            return { apiUrl: channel?.apiUrl ?? '', apiKey: channel?.apiKey ?? '' }
          },
          resolveChannels: channelsView,
          resolvePrompt: (override) => resolvePromptEndpoint(resolve(), override),
          resolveImageModels: () => {
            const value = resolve()
            return [...new Set(value.channels.flatMap(channel => channel.models.map(model => model.alias)))]
          },
          runtime,
          subscriptions,
          presence: canvasPresence,
          skills: skillRunner,
          pptRuntime,
          skillLibrary,
        })
        const disposers = routes.map(route => ctx.webServer.register(route))
        return () => {
          for (const dispose of disposers) dispose()
        }
      },
      'dsh-imagegen: routes',
    )
  })

  // Canvas-first standalone plugin: do not register the upstream agent image
  // tools / slash commands / system-prompt guidance. Those surfaces made the
  // upstream plugin also a conversation-axis assistant plugin and would
  // collide with a separately installed imagegen plugin. Canvas skills still
  // run through the host's canvas-skill runner above.
  const sync = (): void => { syncAgentSurfaces() }

  installSettingsSectionCompat(ctx, ImageGenSettingsNamespace, Config, unwrapConfig(config), {
    setSource: (source) => {
      current = source
      sync()
    },
    onChange: sync,
  })

  // Initial registration from the composition entry (covers deployments with
  // no settings service, whose installSettingsSection never fires its hooks).
  sync()

}
