// The panel <-> worker contract, declared once: panel/index.html and src/worker.ts both follow it.
export {}

declare module 'orca' {
  interface PluginRequests {
    /**
     * The goal map of the focused workspace's project (`kipu map --format html`). `known` is the
     * ledger version the panel already shows: when nothing changed the answer has no `html`.
     */
    'map.get': {
      input: { known?: string }
      output:
        | { status: 'ok'; version: string; html?: string }
        | { status: 'no_workspace' }
        | { status: 'no_project' }
        | { status: 'error'; reason: string }
    }
  }
}
