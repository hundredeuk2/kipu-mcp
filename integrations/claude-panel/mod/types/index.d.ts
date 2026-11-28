/** One cell of the graph part of a row: a glyph and the lane whose colour it takes. */
export type MapCell = { text: string; lane: number | null }

export type MapNode = {
  work: string | null
  kind: string
  label: string
  title: string
  at: string | null
  lane: number | null
  glyph: string | null
  head: boolean
  /** on an open work's head: what it waits for the person to answer */
  waiting?: string
  /** the record behind the point, for `kipu show` (a decision's id, else its work's id) */
  ref?: string
  /** which kind `ref` names (a work and a decision may share an id) */
  refKind?: 'decision' | 'work'
}

export type MapRow = { kind: 'node' | 'link'; cells: MapCell[]; node?: MapNode | null }

/** What an open work waits for the person to answer, drawn above the map. */
export type MapWaiting = { work: string; ask: string; lane: number | null }

/** What `kipu map --format rows` printed for the session's project, or why there is no map. */
/** The record opened from a row: `kipu show <ref>` as lines, or why it could not be read. */
export type Detail = { status: 'closed' } | { status: 'open'; ref: string; kind: 'decision' | 'work' | undefined; lane: number | null; point: string; lines: string[] }

export type MapView =
  | { status: 'ok'; root: string; rows: MapRow[]; waiting: MapWaiting[]; readAt: number }
  | { status: 'none'; reason: string }

declare module 'claude-code' {
  interface PluginState {
    'ledger-map': {
      view: Shaped<MapView>
      folded: boolean
      offset: number
      detail: Shaped<Detail>
      detailStart: number
    }
  }
}
