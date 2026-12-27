/**
 * dsh-infinite-canvas — browser half.
 *
 * Canvas-first standalone plugin: registers the left-sidebar entry named
 * 「无限画布」, a keyed `main` panel that renders ONLY the infinite canvas, the
 * supporting settings page, and shared locale dictionaries.
 *
 * Upstream dsh-imagegen's studio, chat dock, result sheet, gallery/history
 * workspace, gallery comparison, ecommerce mode and reverse-prompt workspace
 * are intentionally not registered here. The host half and protocol remain
 * compatible with the upstream namespace for the extraction baseline so an
 * existing profile keeps its configured channels and canvas documents.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only imports pull the host locale / renderer / settings / slots contracts.
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { ImageGenApi } from './api.ts'
import { tt, applyHostLocale } from './helpers.ts'
import { en, ru, zh, type ImageGenKey } from './locales.ts'
import { CanvasOnlyPanel } from './CanvasOnlyPanel.tsx'
import { CanvasPanelIcon, INFINITE_CANVAS_PANEL_ID } from './sidebar-panel.tsx'
import { ImageGenSettingsSection, ImageGenSettingsCardController } from './SettingsCard.tsx'
import { IMAGE_GEN_SECTION_ID, OPEN_IMAGE_GEN_CONFIG_EVENT } from './config-entry.tsx'
import { bindImageGenScope, type ImageGenScope } from './settings-scope.ts'
import { setInfiniteCanvasRuntime } from './canvas-runtime.ts'
import { createCanvasConversationBridge, registerCanvasReferenceSource, type InputTriggerServiceLike } from './canvas-conversation.ts'

/** Locale namespace owned by the plugin (kept compatible with upstream). */
const NS = 'dsh-imagegen'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'dsh-imagegen': ImageGenKey
  }

  interface SlotMap {
    /** Global panel launcher rendered by every DSH sidebar implementation. */
    'sidebar.panellist': { kind: 'list'; scope: 'root'; owner: { size: number; active: boolean } }
    /** Keyed center-column workspace; our canvas is the whole panel. */
    'main': { kind: 'keyed'; scope: 'root' }
  }
}

/** Required client services (wait until the runtime is available). */
export const inject = ['slots', 'locale', 'connection']

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-infinite-canvas: dictionaries')
  // Russian ships as a language pack, same graceful degradation as upstream.
  ctx.effect(() => {
    try {
      return ctx.locale.register(NS, 'ru', ru)
    } catch (error) {
      console.warn('[dsh-infinite-canvas] ru dictionary not registered:', error)
      return () => {}
    }
  }, 'dsh-infinite-canvas: ru dictionary')
  ctx.effect(() => {
    try {
      if (ctx.locale.getLocale().locales.some(locale => locale.id === 'ru')) return () => {}
      return ctx.locale.addLanguage({ id: 'ru', label: 'Русский', fallback: 'en' })
    } catch (error) {
      console.warn('[dsh-infinite-canvas] ru language not added to the catalog:', error)
      return () => {}
    }
  }, 'dsh-infinite-canvas: ru language pack')
  ctx.effect(() => {
    const applyLocale = (): void => { applyHostLocale(ctx.locale.getLocale().active) }
    applyLocale()
    return ctx.locale.subscribe(applyLocale)
  }, 'dsh-infinite-canvas: follow host locale')

  const scope: ImageGenScope = bindImageGenScope((input, init) => fetch(input, init))
  ctx.effect(() => {
    const dispose = ctx.on('connection/reset', () => { void scope.load() })
    return () => { dispose() }
  }, 'dsh-infinite-canvas: settings scope invalidation')

  // Supporting settings page (provider channels / credentials / canvas model).
  const settingsCard = new ImageGenSettingsCardController(scope)
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: IMAGE_GEN_SECTION_ID,
    order: 16,
    label: () => tt('entry.settings'),
    locale: NS,
    inject: () => settingsCard.inject(),
  }, ImageGenSettingsSection))

  // In-app "configure" prompts open Settings and select our section. The host
  // exposes no public openSection API; this is the same DOM fallback upstream
  // uses, and it degrades with a warning rather than throwing.
  ctx.effect(() => {
    const isSettingsTrigger = (button: HTMLButtonElement): boolean => {
      const label = (button.getAttribute('aria-label') ?? button.getAttribute('title') ?? '').trim()
      return label === '设置' || label === 'Settings' || label === 'Настройки'
    }
    const findSectionButton = (): HTMLButtonElement | undefined => {
      const label = tt('entry.settings')
      for (const dialog of document.querySelectorAll<HTMLElement>('[role="dialog"]')) {
        for (const button of dialog.querySelectorAll<HTMLButtonElement>('nav button')) {
          if ((button.textContent ?? '').trim() === label) return button
        }
      }
      return undefined
    }
    const waitFor = async (find: () => HTMLButtonElement | undefined, timeoutMs: number): Promise<HTMLButtonElement | undefined> => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const button = find()
        if (button !== undefined) return button
        await new Promise<void>(resolve => { window.setTimeout(resolve, 25) })
      }
      return find()
    }
    const findMenuSettingsItem = (): HTMLButtonElement | undefined => {
      for (const item of document.querySelectorAll<HTMLButtonElement>('[role="menu"] button, [role="menuitem"]')) {
        const text = (item.textContent ?? '').trim()
        if (text.startsWith('设置') || text.startsWith('Settings') || text.startsWith('Настройки')) return item
      }
      return undefined
    }
    const findAccountMenuTrigger = (): HTMLButtonElement | undefined => {
      for (const button of document.querySelectorAll<HTMLButtonElement>('button')) {
        const label = (button.getAttribute('aria-label') ?? button.getAttribute('title') ?? '').trim()
        if (label === '账号菜单' || label === 'Account menu' || label === 'Меню аккаунта') return button
      }
      return undefined
    }
    const openConfig = async (): Promise<void> => {
      try {
        let section = findSectionButton()
        if (section === undefined) {
          const direct = [...document.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')].find(isSettingsTrigger)
          if (direct !== undefined) {
            direct.click()
          } else {
            const accountMenu = findAccountMenuTrigger()
            if (accountMenu === undefined) {
              console.warn('[dsh-infinite-canvas] Settings trigger not found')
              return
            }
            accountMenu.click()
            const item = await waitFor(findMenuSettingsItem, 1200)
            if (item === undefined) {
              console.warn('[dsh-infinite-canvas] Settings menu item not found')
              return
            }
            item.click()
          }
          section = await waitFor(findSectionButton, 2500)
        }
        if (section === undefined) {
          console.warn('[dsh-infinite-canvas] canvas settings section not found')
          return
        }
        section.click()
      } catch (error) {
        console.warn('[dsh-infinite-canvas] failed to open settings:', error)
      }
    }
    const onOpenConfig = (): void => { void openConfig() }
    window.addEventListener(OPEN_IMAGE_GEN_CONFIG_EVENT, onOpenConfig)
    return () => { window.removeEventListener(OPEN_IMAGE_GEN_CONFIG_EVENT, onOpenConfig) }
  }, 'dsh-infinite-canvas: open settings section')

  // Runtime shared with the keyed main panel.
  const api = new ImageGenApi()
  const conversation = createCanvasConversationBridge(ctx, api)
  // Register the codec that resolves canvas-node reference chips at send time.
  // ui-input-trigger may mount slightly after this plugin, so wait for its
  // `inputTriggers` service instead of assuming boot order.
  ctx.inject(['inputTriggers'], (triggerScope) => {
    triggerScope.effect(
      () => registerCanvasReferenceSource(
        triggerScope.get('inputTriggers') as InputTriggerServiceLike | undefined,
        api,
      ),
      'dsh-infinite-canvas: conversation reference codec',
    )
  })
  setInfiniteCanvasRuntime({ api, scope, conversation })

  // Left sidebar entry named 「无限画布」. The matching `main` keyed body is
  // the canvas itself, so selecting the entry opens it as the center workspace.
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: INFINITE_CANVAS_PANEL_ID,
    order: 20,
    locale: NS,
    label: () => tt('entry.image'),
  }, CanvasPanelIcon))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: INFINITE_CANVAS_PANEL_ID,
    locale: NS,
  }, CanvasOnlyPanel))

  ctx.effect(() => () => {
    setInfiniteCanvasRuntime(undefined)
    void scope.dispose().catch(() => { /* dispose is best effort */ })
  }, 'dsh-infinite-canvas: runtime cleanup')
}
