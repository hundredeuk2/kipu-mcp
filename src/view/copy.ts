/** The words the map's rows use (labels.ts, text.ts). Ledger text is never translated. */
export const copy = {
  currentRecord:'Current recorded state',
  transitionMissing:'Transition time not recorded; connected after the last record.',
  ledgerStart:'Ledger started',
  kinds:{work_created:'Work created',status_changed:'State changed',next_changed:'Next action changed',parent_changed:'Parent link changed',decision_recorded:'Decision recorded',decision_superseded:'Decision superseded',purpose_changed:'Purpose changed',replaced_by_changed:'Replacement changed',top_level_changed:'Top-level confirmation changed'},
  statuses:{active:'Recorded as active',paused:'Paused',blocked:'Blocked',done:'Recorded as completed',dropped:'Dropped'},
  clients:{'claude-code':'Claude Code',codex:'Codex',cli:'CLI'},
  gap:'No ledger record',
  compacted:'Context compacted',
  compactTriggers:{auto:'automatic',manual:'manual'},
  tokens:'tokens',
};
