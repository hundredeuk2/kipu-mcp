# kipu

**AI 에이전트와 함께 정한 것을 기억하고, `git log --graph`처럼 보여 주는 MCP 서버.**

[English](https://github.com/hundredeuk2/kipu-mcp/blob/main/README.md) · [![kipu MCP server](https://glama.ai/mcp/servers/hundredeuk2/kipu-mcp/badges/score.svg)](https://glama.ai/mcp/servers/hundredeuk2/kipu-mcp)

AI를 다루다 보면 추천과 결과를 빨리빨리 받아들이느라, 내가 뭘 정했는지, 왜 계획이 바뀌었는지, 어디로 돌아가야 하는지 놓치기 쉽습니다. 다음 세션의 에이전트도 마찬가지입니다. kipu는 그 기록을 저장소 안에 Markdown으로 남기고, 에이전트 옆에 지도로 보여 줍니다. 이정표가 git graph처럼 같이 보이니, 어디까지 왔고 어느 결정으로 돌아가면 되는지 바로 보입니다.

![Claude Code 옆에 kipu 목표 지도: 대화하는 동안 새 의도가 줄기와 결정으로 생기고, 연 결정에는 누가 정했는지와 인용, 무엇을 대신했는지가 나옵니다](https://raw.githubusercontent.com/hundredeuk2/kipu-mcp/main/assets/agent-demo.gif)

*예시 저장소에서 Claude Code와 대화하는 모습. 새 아이디어가 지도에 자기 줄기로 생기고 결정이 그 위에 쌓이며, 연 결정에는 사용자가 정했다는 것과 그 말의 인용, 무엇을 대신했는지가 나옵니다. MCP 서버는 지도 없이도 동작합니다.*

- **지금 어디인지** — 목표, 다음 할 일, 내가 정해 줘야 하는 일.
- **무엇이 왜 바뀌었는지** — 교체된 결정도 지워지지 않고, 무엇으로 왜 바뀌었는지와 함께 남습니다.
- **"사용자가 원했다"에는 근거가 필요합니다** — MCP에서 `decided_by: user`로 기록하려면 이 프로젝트 세션 로그에 내가 실제로 쓴 메시지가 있어야 하고, 없으면 기록을 거부합니다.

## Claude Code에서 써 보기

Node 20 이상. 프로젝트 폴더에서:

```sh
npm install -g @hundredeuk2/kipu-mcp
claude mcp add --transport stdio --scope local kipu -- kipu-mcp
kipu init
```

`kipu init`은 에이전트가 kipu를 쓰도록 알려 주고 계속 떠올리게 합니다. `CLAUDE.md`에 아래 안내를 넣고, 세션을 시작할 때와 compact 뒤에 요약을 넣어 주는 훅을 설치합니다. 빠진 것만 바꾸고, `--dry-run`이면 바꿀 내용만 보여 주며, `--client codex`나 `all`이면 Codex도 함께 설정합니다. 전역 설치 없이 쓰려면 npx 형태를 쓰면 됩니다. `claude mcp add --transport stdio --scope local kipu -- npx -y @hundredeuk2/kipu-mcp`, `npx -y --package @hundredeuk2/kipu-mcp kipu init`, `npx -y --package @hundredeuk2/kipu-mcp kipu watch`(이때 훅은 세션마다 npx로 실행됩니다).

그다음 새 세션을 열고 이렇게 말해 보세요. *"지금 하는 일과 다음 할 일을 kipu에 기록하고, 방법을 정하면 이유와 함께 기록해 줘."* 옆 터미널에서 `kipu watch`를 띄우면 지도가 채워지는 것이 보입니다.

Claude 데스크톱 앱의 Code 탭과 ChatGPT 데스크톱 앱의 Codex에서도 로컬 세션으로 쓸 수 있습니다. 각각에서 확인된 기능은 설치 안내에 있습니다. Codex, 데스크톱 앱, 팀과 함께 쓰기, Claude Code 플러그인(세션 시작 요약과 응답을 마치기 전 점검이 함께 설치됨): [docs/install.md](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/install.md) (영어).

## 에이전트에게 알려 주기

`kipu init`이 프로젝트의 `CLAUDE.md`(Codex는 `AGENTS.md`)에 아래 안내를 넣어 줍니다(`examples/AGENTS-snippet.md`에도 있습니다). init을 쓰지 않으면 처음 한 번 이렇게 말하면 됩니다. *"kipu로 지금 하는 일과 다음 할 일을 기록하고, 결정은 그때그때 남기고, 다음 세션에서는 그 기록부터 이어서 해 줘."*

```markdown
## Work-context ledger (kipu)
- At the start of a task, call `resume_context` (or read what the session-start hook printed).
- Keep the work item current with `set_work_context`: purpose, status (with a reason when it changes), next action.
- When the user lists several things to do, record each right away as its own work item (`set_work_context` with `parent`), so none is forgotten.
- When an important choice is made, call `record_decision`; when one changes, call `supersede_decision` with the reason.
- Use `decided_by: "user"` only for choices the user stated, with evidence from `find_evidence`. Otherwise use `"agent"`.
- Before changing something a decision covers, check `search_records` (by path or words).
```

다음 세션은 기록된 것에서 시작합니다. `resume_context`가 작업, 상위 목표, 지금 유효한 결정, 다음 할 일을 돌려주고, 기록이 없으면 추측하지 않고 없다고 답합니다.

## 도구

| MCP 도구 | 하는 일 |
|---|---|
| `set_work_context` | 작업 만들기·고치기: 목적, 상태, 다음 할 일, 내가 정해 줄 일, 상위 목표 |
| `record_decision` | 결정과 이유, 다른 선택지, 관련 파일, 누가 정했는지 |
| `supersede_decision` | 결정 교체. 이전 결정은 바뀐 이유와 함께 남습니다 |
| `resume_context` | 다음 세션을 위한 지금 상태 |
| `search_records` | 단어, 경로, 작업으로 결정 찾기. id를 주면 그 기록 전체(이유, 다른 선택지, 근거, 교체 계보) |
| `find_evidence` | 내가 정했다고 인용할 내 최근 메시지 |

`kipu watch`를 에이전트 옆 터미널에서 실행하면 지도가 계속 갱신되고, 줄에서 Enter를 누르면 그 결정이나 작업을 자세히 볼 수 있습니다.

![kipu watch: 내 결정을 기다리는 일이 맨 위, 결정에서 Enter를 누르면 왜 바뀌었는지 나옵니다](https://raw.githubusercontent.com/hundredeuk2/kipu-mcp/main/assets/kipu-watch.gif)

 같은 일을 하는 CLI와 패널용 지도: [docs/cli.md](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/cli.md), [docs/goal-map.md](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/goal-map.md) (영어).

## 무엇을 어디에 남기나

`<repo>/.kipu/`의 Markdown 파일입니다. 커밋해 팀과 공유하거나, `.gitignore`에 넣어 내 컴퓨터에만 둘 수 있습니다. 데이터베이스도 외부 서비스도 없고, 실행에 필요한 의존성은 두 개입니다. 세션 로그는 내 컴퓨터에서 읽기만 하고, 인용한 메시지의 짧은 일부만, 알려진 비밀값 패턴을 가려 저장합니다. "누가 정했는지"를 어떻게 확인하는지와 그 한계: [docs/provenance.md](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/provenance.md) (영어).

## 문서 (영어)

[설치](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/install.md) · [CLI](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/cli.md) · [훅과 플러그인](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/hooks.md) · [누가 정했나](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/provenance.md) · [목표 지도](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/goal-map.md) · [저장](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/storage.md) · [설계](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/architecture.md) · [기여](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/contributing.md)

이름은 매듭으로 기록을 남긴 잉카의 *키푸(khipu)*에서 왔습니다. 작업 하나가 끈 하나, 결정 하나가 매듭 하나입니다.

## 라이선스

Apache License 2.0. [LICENSE](https://github.com/hundredeuk2/kipu-mcp/blob/main/LICENSE)를 보세요.
