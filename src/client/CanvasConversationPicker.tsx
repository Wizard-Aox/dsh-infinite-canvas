/**
 * Conversation picker opened from a canvas node's context menu ("引用到对话").
 * Selecting a conversation inserts a native DSH reference chip into that
 * conversation's draft and navigates there. Nothing is sent automatically.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, MessageSquare, Search, X } from 'lucide-react'
import { activeImageGenLanguage, errorMessage, tt } from './helpers.ts'
import type { CanvasConversationBridge, CanvasConversationSummary } from './canvas-conversation.ts'
import { canvasReferenceChipLabel } from '../canvas-reference.ts'
import styles from './conversation-picker.module.css'

export interface CanvasReferenceTarget {
  canvasId: string
  canvasTitle: string
  nodeId: string
  nodeTitle: string
  nodeType: string
}

interface CanvasConversationPickerProps {
  bridge: CanvasConversationBridge
  target: CanvasReferenceTarget
  onClose: () => void
}

function formatUpdatedAt(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return ''
  try {
    const language = activeImageGenLanguage()
    const locale = language === 'zh' ? 'zh-CN' : language === 'ru' ? 'ru-RU' : language === 'en' ? 'en-US' : undefined
    const date = new Date(timestamp)
    const now = new Date()
    const options: Intl.DateTimeFormatOptions = date.getFullYear() === now.getFullYear()
      ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
      : { year: 'numeric', month: 'short', day: 'numeric' }
    return new Intl.DateTimeFormat(locale, options).format(date)
  } catch {
    return ''
  }
}

export function CanvasConversationPicker(props: CanvasConversationPickerProps): ReactNode {
  const { bridge, target, onClose } = props
  const [items, setItems] = useState<CanvasConversationSummary[]>(() => bridge.listConversations())
  const [query, setQuery] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const busyRef = useRef(false)
  const mountedRef = useRef(true)
  const searchRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    mountedRef.current = true
    const refresh = (): void => {
      if (mountedRef.current) setItems(bridge.listConversations())
    }
    refresh()
    const unsubscribe = bridge.subscribeConversations(refresh)
    return () => {
      mountedRef.current = false
      unsubscribe()
    }
  }, [bridge])

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => { searchRef.current?.focus() })
    return () => window.cancelAnimationFrame(frame)
  }, [])

  const close = useCallback(() => {
    if (busyRef.current) return
    onClose()
  }, [onClose])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [close])

  const normalizedQuery = query.trim().toLocaleLowerCase()
  const filtered = useMemo(() => normalizedQuery === ''
    ? items
    : items.filter(item => [item.title, item.workspace ?? '', item.id]
      .some(value => value.toLocaleLowerCase().includes(normalizedQuery))), [items, normalizedQuery])

  const nodeLabel = target.nodeTitle.trim() === '' ? tt('canvas.reference.untitledNode') : target.nodeTitle.trim()
  const canvasLabel = target.canvasTitle.trim() === '' ? tt('canvas.untitled') : target.canvasTitle.trim()

  const choose = async (item: CanvasConversationSummary): Promise<void> => {
    if (busyRef.current) return
    busyRef.current = true
    setBusyId(item.id)
    setError(null)
    try {
      await bridge.referenceNode(item.id, {
        canvasId: target.canvasId,
        nodeId: target.nodeId,
        label: canvasReferenceChipLabel(canvasLabel, nodeLabel),
      })
      busyRef.current = false
      if (mountedRef.current) onClose()
    } catch (failure) {
      busyRef.current = false
      if (mountedRef.current) {
        setBusyId(null)
        setError(errorMessage(failure))
      }
    }
  }

  const dialog = <div
    className={styles.backdrop}
    data-canvas-no-zoom=""
    onPointerDown={event => {
      if (event.target === event.currentTarget) close()
      event.stopPropagation()
    }}
  >
    <div
      className={styles.dialog}
      role="dialog"
      aria-modal="true"
      aria-labelledby="canvas-conversation-picker-title"
      onPointerDown={event => event.stopPropagation()}
    >
      <header className={styles.header}>
        <span className={styles.headerIcon} aria-hidden="true"><MessageSquare size={18} strokeWidth={1.8} /></span>
        <div className={styles.headerText}>
          <h2 id="canvas-conversation-picker-title" className={styles.title}>{tt('canvas.reference.title')}</h2>
          <p className={styles.subtitle}>{tt('canvas.reference.subtitle', { canvas: canvasLabel, node: nodeLabel })}</p>
        </div>
        <button
          type="button"
          className={styles.close}
          aria-label={tt('canvas.close')}
          title={tt('canvas.close')}
          disabled={busyId !== null}
          onClick={close}
        ><X size={16} strokeWidth={1.8} aria-hidden="true" /></button>
      </header>

      <div className={styles.searchBox}>
        <Search size={15} strokeWidth={1.8} aria-hidden="true" />
        <input
          ref={searchRef}
          className={styles.searchInput}
          type="text"
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder={tt('canvas.reference.search')}
          aria-label={tt('canvas.reference.search')}
          disabled={busyId !== null}
          autoComplete="off"
          spellCheck={false}
        />
        {query !== '' ? <button
          type="button"
          className={styles.searchClear}
          aria-label={tt('canvas.reference.clearSearch')}
          title={tt('canvas.reference.clearSearch')}
          disabled={busyId !== null}
          onClick={() => { setQuery(''); searchRef.current?.focus() }}
        ><X size={13} strokeWidth={1.8} aria-hidden="true" /></button> : null}
      </div>

      {error !== null ? <div className={styles.error} role="alert">{error}</div> : null}

      <div className={styles.list} role="listbox" aria-label={tt('canvas.reference.title')}>
        {filtered.length === 0
          ? <div className={styles.empty}>{items.length === 0 ? tt('canvas.reference.empty') : tt('canvas.reference.noMatch')}</div>
          : filtered.map(item => {
              const busy = busyId === item.id
              const title = item.title.trim() === '' ? tt('canvas.reference.untitled') : item.title.trim()
              const updated = formatUpdatedAt(item.updatedAt)
              const meta = [item.workspace, updated].filter(part => part !== undefined && part !== '').join(' · ')
              return <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={false}
                className={styles.row}
                data-busy={busy ? '' : undefined}
                disabled={busyId !== null}
                title={title}
                onClick={() => { void choose(item) }}
              >
                <span className={styles.rowIcon} aria-hidden="true"><MessageSquare size={16} strokeWidth={1.8} /></span>
                <span className={styles.rowBody}>
                  <span className={styles.rowTitle}>{title}</span>
                  {meta !== '' ? <span className={styles.rowMeta}>{meta}</span> : null}
                </span>
                <span className={styles.rowSide}>
                  {busy
                    ? <><Loader2 size={14} strokeWidth={1.9} className={styles.spinner} aria-hidden="true" /><span>{tt('canvas.reference.busy')}</span></>
                    : item.running
                      ? <><span className={styles.runningDot} aria-hidden="true" /><span>{tt('canvas.reference.running')}</span></>
                      : <span className={styles.rowAction}>{tt('canvas.reference.use')}</span>}
                </span>
              </button>
            })}
      </div>

      <footer className={styles.footer}>{tt('canvas.reference.footer')}</footer>
    </div>
  </div>

  return createPortal(dialog, document.body)
}
