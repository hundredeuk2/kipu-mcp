# Goal map beside the Claude chat (prototype)

A Claude Code mod that keeps this project's goal map in a pane next to the chat, drawn as terminal text in the
same git-graph shape as `kipu map`.

- The map comes from the ledger itself: `kipu map --format rows [--since VERSION]` prints the rows (the
  map's `layoutGoalMap` and labels, turned into cells by `src/view/text.ts`). With the last version it answers
  `{"status":"unchanged"}` after one walk of the ledger folder.
- `mod/`: the mod. On session start it opens the `Goal map` pane and runs the map command every 3 seconds, from the
  session's working directory, so it follows the session's project (a worktree reads its main checkout's ledger).
  What open works wait for the person (`waiting`) is drawn above the map, and each open work's head row shows its next action. `/goal-map` opens it again. `f` folds next-action changes (folded by default), `j`/`k` page older/newer. Enter on a row (arrows or a click to get there) opens that record in a framed box above the map, as `kipu show` prints it (`n`/`p` page a long one); Enter on the same row again, or `x`, closes it.

The mod runs `kipu` from PATH, else `<git top level>/dist/cli/main.js` (build the package).

Check: `claude plugin validate mod`, `claude plugin test mod` (synthetic fixture, no ledger is read).
