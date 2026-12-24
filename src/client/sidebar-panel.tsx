/**
 * Sidebar launcher for the standalone infinite canvas.
 *
 * Registered as a real global panel (`sidebar.panellist`); its `main` body is
 * the canvas workspace itself, not a launcher shim. Selecting the left-sidebar
 * entry therefore opens the canvas as the center workspace.
 */
import { Images } from 'lucide-react'
import css from './canvas-panel.module.css'

/** Main panel id shared by the launcher entry and its keyed `main` body. */
export const INFINITE_CANVAS_PANEL_ID = 'infinite-canvas'

/** Launcher icon rendered by the host sidebar from the `sidebar.panellist` slot. */
export function CanvasPanelIcon(props: { size?: number; active?: boolean }): React.JSX.Element {
  return (
    <span className={css.panelIcon} data-dsh-infinite-canvas-panel-icon data-active={props.active ? '' : undefined}>
      <Images size={props.size ?? 16} strokeWidth={1.9} aria-hidden="true" />
    </span>
  )
}
