import type {
  CanvasAgentCommand,
  CanvasAgentCommandAction,
  CanvasAgentCommandReport,
  CanvasPresencePayload,
} from './protocol.ts'

export interface CanvasPresenceSnapshot extends CanvasPresencePayload {
  updatedAt: number
}

interface PendingAgentCommand {
  id: string
  action: CanvasAgentCommandAction
  payload: Record<string, unknown>
  createdAt: number
  delivered: boolean
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const AGENT_COMMAND_TIMEOUT_MS = 20_000

/**
 * Last canvas state reported by the browser + a small command queue for
 * Agent write tools. The canvas is a browser surface; tools read this mirror
 * and enqueue add/update/connect commands that the open canvas executes inside
 * its normal history/autosave flow, then reports the result back here.
 */
export class CanvasPresence {
  private current: CanvasPresenceSnapshot | null = null
  private readonly commands = new Map<string, PendingAgentCommand>()
  private sequence = 0

  update(payload: CanvasPresencePayload): CanvasPresenceSnapshot {
    this.current = { ...payload, updatedAt: Date.now() }
    return this.current
  }

  read(): CanvasPresenceSnapshot | null {
    return this.current
  }

  clear(): void {
    this.current = null
    for (const command of this.commands.values()) {
      clearTimeout(command.timer)
      command.reject(new Error('The canvas was closed before the command completed.'))
    }
    this.commands.clear()
  }

  /** Queue one command for the open browser canvas and wait for its report. */
  enqueueAgentCommand(
    action: CanvasAgentCommandAction,
    payload: Record<string, unknown>,
    timeoutMs = AGENT_COMMAND_TIMEOUT_MS,
  ): Promise<unknown> {
    if (this.current === null) {
      return Promise.reject(new Error('The canvas is not open in the DSH window. Open the infinite canvas and try again.'))
    }
    const id = `canvas-cmd-${Date.now().toString(36)}-${(++this.sequence).toString(36)}`
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.commands.delete(id)) return
        reject(new Error(`The canvas did not process Agent command "${action}" within ${Math.round(timeoutMs / 1000)} seconds. Make sure the infinite canvas tab is open and focused.`))
      }, timeoutMs)
      this.commands.set(id, {
        id,
        action,
        payload,
        createdAt: Date.now(),
        delivered: false,
        resolve,
        reject,
        timer,
      })
    })
  }

  /** Return not-yet-delivered commands; the browser polls this every tick. */
  pollAgentCommands(): CanvasAgentCommand[] {
    const out: CanvasAgentCommand[] = []
    for (const command of this.commands.values()) {
      if (command.delivered) continue
      command.delivered = true
      out.push({
        id: command.id,
        action: command.action,
        payload: command.payload,
        createdAt: command.createdAt,
      })
    }
    return out
  }

  /** Complete one command with the browser's execution report. */
  completeAgentCommand(report: CanvasAgentCommandReport): boolean {
    const command = this.commands.get(report.id)
    if (command === undefined) return false
    clearTimeout(command.timer)
    this.commands.delete(report.id)
    if (report.ok) command.resolve(report.result)
    else command.reject(new Error(report.error ?? 'The canvas rejected the Agent command.'))
    return true
  }
}
