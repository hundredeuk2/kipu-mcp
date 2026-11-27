# Goal map panel for Orca

Shows the kipu goal map of the focused Orca workspace's project in Orca's right sidebar, and redraws it when the ledger changes.

- `src/worker.ts` (Node, `trusted-worker`): finds the focused workspace's folder (`workspace.readContext` + `workspace.list`) and runs `kipu map --format html --since <version>` there (`../../dist/cli/main.js`: build the package first; `KIPU_CLI` points elsewhere). An unchanged ledger answers only its version. The live server and its browser window are not involved.
- `panel/index.html`: Orca's panel frames may not fetch or frame a URL (`connect-src 'none'`, `frame-src` falls back to `default-src 'none'`), so the panel asks the worker (`plugin.request('map.get')`) every 3 s and on `workspace.changed`, and shows the answer in a `srcdoc` frame. The worker sends the HTML only when the ledger version changed.

## Develop

```sh
orca plugin validate .
orca plugin test .                 # worker against a stand-in map command
../../node_modules/.bin/tsc -p .
orca plugin dev load "$PWD"        # prints the access it asks for and the --approve fingerprint
orca plugin open local.ledger-map
orca plugin dev unload "$PWD"
```
