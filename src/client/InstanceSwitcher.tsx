/**
 * Workbench-local switcher for persistent instances. It intentionally mirrors
 * CanvasWorkspace's project switcher (favorites / other groups, per-row
 * favorite and two-step delete) while keeping every label and storage target
 * in the workbench's "instance" vocabulary.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, Star, Trash2 } from 'lucide-react'
import type { WorkbenchInstanceSummary } from '../protocol.ts'
import { tt } from './helpers.ts'
import css from './layer-workbench.module.css'

export interface InstanceSwitcherProps {
  instances: WorkbenchInstanceSummary[]
  currentId: string | null
  currentTitle: string
  disabled?: boolean
  onSelect: (id: string) => void
  onToggleFavorite: (instance: WorkbenchInstanceSummary) => void
  onDelete: (id: string) => void
}

export function InstanceSwitcher(props: InstanceSwitcherProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const pendingTimer = useRef<number | null>(null)
  const clearPending = useCallback((): void => {
    if (pendingTimer.current !== null) {
      window.clearTimeout(pendingTimer.current)
      pendingTimer.current = null
    }
    setPendingDeleteId(null)
  }, [])

  useEffect(() => () => {
    if (pendingTimer.current !== null) window.clearTimeout(pendingTimer.current)
  }, [])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (wrapRef.current !== null && event.target instanceof Node && wrapRef.current.contains(event.target)) return
      setOpen(false)
      clearPending()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // Capture phase keeps Escape from closing the workbench modal underneath.
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      clearPending()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, clearPending])

  const close = (): void => { setOpen(false); clearPending() }
  const favorites = props.instances.filter(instance => instance.favorite === true)
  const others = props.instances.filter(instance => instance.favorite !== true)

  const row = (instance: WorkbenchInstanceSummary): React.JSX.Element => {
    const favorite = instance.favorite === true
    const deleting = pendingDeleteId === instance.id
    const title = instance.title.trim() === '' ? tt('workbench.instance.untitled') : instance.title
    const favoriteLabel = favorite ? tt('workbench.instance.unfavorite') : tt('workbench.instance.favorite')
    const deleteLabel = deleting ? tt('workbench.instance.deleteConfirm') : tt('workbench.instance.delete')
    return <div key={instance.id} className={css.instanceRow} data-current={instance.id === props.currentId ? '' : undefined} data-confirm={deleting ? '' : undefined}>
      <button
        type="button"
        role="menuitem"
        className={css.instanceRowMain}
        aria-current={instance.id === props.currentId ? 'true' : undefined}
        title={title}
        onClick={() => { props.onSelect(instance.id); close() }}
      >
        <span className={css.instanceRowTitle}>{title}</span>
        {instance.id === props.currentId ? <span className={css.instanceRowActive}>●</span> : null}
      </button>
      <button
        type="button"
        className={css.instanceRowAction}
        data-active={favorite ? '' : undefined}
        aria-label={favoriteLabel}
        title={favoriteLabel}
        onClick={() => { clearPending(); props.onToggleFavorite(instance) }}
      >
        <Star size={14} strokeWidth={1.7} fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={css.instanceRowAction}
        data-danger={deleting ? '' : undefined}
        aria-label={deleteLabel}
        title={deleteLabel}
        onClick={() => {
          if (deleting) {
            close()
            props.onDelete(instance.id)
            return
          }
          clearPending()
          setPendingDeleteId(instance.id)
          pendingTimer.current = window.setTimeout(() => {
            setPendingDeleteId(current => current === instance.id ? null : current)
            pendingTimer.current = null
          }, 3000)
        }}
      >
        <Trash2 size={14} strokeWidth={1.7} aria-hidden="true" />
      </button>
    </div>
  }

  return <div ref={wrapRef} className={css.instanceSwitcher}>
    <button
      type="button"
      className={css.instanceTrigger}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-label={tt('workbench.instance.selector')}
      disabled={props.disabled}
      onClick={() => { setOpen(previous => !previous); clearPending() }}
    >
      <span className={css.instanceTriggerLabel}>{props.currentTitle}</span>
      <ChevronDown size={14} strokeWidth={1.8} aria-hidden="true" />
    </button>
    {open ? <div className={css.instanceMenu} role="menu" aria-label={tt('workbench.instance.selector')}>
      {favorites.length > 0 ? <div className={css.instanceGroupLabel}>{tt('workbench.instance.favoriteGroup', { count: favorites.length })}</div> : null}
      {favorites.map(row)}
      {favorites.length > 0 && others.length > 0 ? <div className={css.instanceDivider} aria-hidden="true" /> : null}
      {others.length > 0 ? <div className={css.instanceGroupLabel}>{tt('workbench.instance.all', { count: others.length })}</div> : null}
      {others.map(row)}
    </div> : null}
  </div>
}
