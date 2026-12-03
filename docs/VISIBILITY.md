# 서브에이전트 가시성 — 사용자가 위임을 보고, 열고, 이어가게 하기

제안(2026-12-02): "JAO 가 서브에이전트에 일을 맡기는 것은 알겠는데, 그 서브에이전트가 무엇을 하는지, 끝나면 사라지는지, 처리 내역을 내가 볼 수 있는지가 보여야 기능이 직관적이다. 데스크톱 앱 사이드바에 하위 세션처럼 바로 보이면 더 좋다."

이 문서는 (1) 지금 엔진이 실제로 제공하는 것, (2) JAO 가 플러그인 안에서 더할 수 있는 것, (3) 엔진이 바뀌어야 가능한 것을 가른다. 근거는 2026-12-02 기준 공식 문서와 이 빌드(2.1.330)의 디스크 기록·타입 선언이다.

## 1. 세 질문에 대한 답 (현재 엔진 기준)

### 서브에이전트가 지금 무엇을 하는지 볼 수 있나 — 있다, 두 곳에서
- **데스크톱 앱**: 세션의 **Background tasks 패널** 이 "현재 세션 안에서 도는 백그라운드 작업(서브에이전트, 백그라운드 셸, 워크플로)"을 보여 주고, 항목을 클릭하면 서브에이전트 패널에서 출력이 보이거나 중지할 수 있다 ([desktop 문서](https://code.claude.com/docs/en/desktop)). 트랜스크립트에는 `scout(Survey Claude Code routing tools)` 처럼 **에이전트 이름 + 작업 설명** 행이 남는다 ([sub-agents](https://code.claude.com/docs/en/sub-agents)).
- **CLI**: `/tasks` 가 돌고 있는 셸과 서브에이전트를 모델·effort 와 함께 보여 준다. 프롬프트 아래 서브에이전트 패널에 중첩 트리로도 보인다. `Ctrl+B` 로 백그라운드 전환, `Ctrl+X Ctrl+K` 로 전부 중지 ([interactive-mode](https://code.claude.com/docs/en/interactive-mode)).
- **플러그인 관점**: 이 빌드의 엔진 API `$.agent.list()` 가 세션의 에이전트 목록을 돌려준다. 항목마다 `type`, `description`, `status`, `taskStatus`, `label`(최근 진행 요약), `model`, `effort`, `tokenCount`, `usage`, `cost`, `cwd` 가 있다(타입 선언 `AgentInfo`; 공개 문서에는 아직 없음 — 얼리 액세스 API).

### 끝나면 사라지나 — 화면에서는 사라지고, 기록은 남는다
- 패널·`/tasks` 목록에서는 **끝난 뒤 약 30초** 후 빠진다(메시지를 보내면 더 오래). 2.1.319 이후 `/tasks` 에서 일부 끝난 에이전트의 기록을 다시 열 수 있다 ([sub-agents](https://code.claude.com/docs/en/sub-agents)).
- 디스크에는 남는다. 이 세션에서 실제로 확인한 파일:
  ```
  ~/.claude/projects/C--workspace-Jev-Agent-auto-ocastration/<세션 id>/subagents/
    agent-ab5c10e6155282116.jsonl        전문 (202 KB, user/assistant/api-request 행 61개)
    agent-ab5c10e6155282116.meta.json    {"agentType":"jao-orchestrator:scout","description":"Survey Claude Code routing tools",
                                          "model":"sonnet","effort":"medium","requestShape":"background","finished":true, ...}
    agent-ab5c10e6155282116.prefix.json  프롬프트 캐시 프리픽스 상태
  ```
  보존 기간은 `cleanupPeriodDays`(기본 30일).
- **이어가기**: 같은 에이전트를 `SendMessage` 로 다시 깨우면 전체 기록을 유지한 채 이어서 일한다. 사용자는 "아까 그 worker 한테 이어서 시켜"라고 말하면 된다. 로스터 에이전트(`jao-orchestrator:*`)는 id 가 노출되므로 가능하고, 내장 Explore/Plan 은 안 될 수 있다.

### 처리 내역을 직접 볼 수 있나 — 있다, 다만 앱 UI 는 "돌고 있을 때" 중심이다
- 돌고 있을 때·직후: Background tasks 패널 클릭, CLI `/tasks` 에서 열기.
- 그 뒤: 위 `subagents/` 폴더의 JSONL. 원시 형식이라 읽기 불편해서 이 저장소에 뷰어를 뒀다.
  ```
  python tools/show_subagents.py                 # 이 프로젝트의 최근 세션이 띄운 에이전트 목록 + 마지막 말
  python tools/show_subagents.py --show ab5c     # 한 에이전트의 최종 보고 전문
  ```
- 데스크톱 **사이드바에는 안 보인다.** 사이드바의 중첩 항목은 `start_session` 으로 만든 **연결 세션** 이다(세션 목록의 `nestedUnder`·`startedBy`·`name` 필드로 확인). Agent 도구의 서브에이전트는 세션이 아니라 그 세션 안의 작업이라 사이드바 항목이 없다 ([agent-view](https://code.claude.com/docs/en/agent-view): "서브에이전트와 팀원은 별도 행으로 나열되지 않는다").

## 2. 서브에이전트와 연결 세션은 다른 물건이다

| | 서브에이전트 (Agent 도구) | 연결 세션 (start_session) |
|---|---|---|
| 보이는 곳 | 부모 세션의 Background tasks 패널, `/tasks`, 트랜스크립트의 도구 행 | **사이드바에 중첩 항목**, 열어서 대화 가능 |
| 수명 | 턴이 끝나면 목록에서 30초 뒤 사라짐. 기록은 30일 | 보관(archive)할 때까지 남음 |
| 컨텍스트 | 새 컨텍스트, 부모 CLAUDE.md 상속, 결과는 요약으로 부모에 반환 | 완전히 독립된 세션. 자기 CLAUDE.md·도구·권한 |
| 돌아오는 것 | 핸드백(JAO 는 15줄 상한) | 턴이 끝날 때 보고 첫 400자가 부모에 쪽지로 옴 |
| 조종 | SendMessage, 중지 | 열어서 직접 대화, 중지, 보관 |
| 비용 | 낮음(요약만 반환, 시스템 프롬프트 가벼움) | 높음(세션 하나의 고정 비용) |
| 모델·effort | 호출 때 지정(JAO 가 결정을 적용) | 시작 때 `model` 지정 가능 |

사용자가 그린 그림("사이드바에 하위 세션처럼")은 **연결 세션** 의 모양이다. 그러므로 길은 둘이다. 서브에이전트를 더 잘 보여 주거나, 일부 배치를 연결 세션으로 바꾸거나.

## 3. 설계안 — 세 층

### 층 1 · 지금 바로 (코드 없음)
- 데스크톱: 위임이 일어나면 Background tasks 패널을 연다. 역할 에이전트는 `jao-orchestrator:worker(작업 설명)` 로 보인다.
- CLI: `/tasks`.
- 사후: `tools/show_subagents.py`, `/jao last`.
- 스킬 보강: 메인 모델이 위임할 때 **한 줄로 "worker 에 맡겼습니다 (sonnet/high). Background tasks 패널에서 진행을 볼 수 있습니다"** 를 말하게 한다. 지금 스킬은 "굳이 말하지 않아도 된다"로 돼 있는데, 가시성 관점에서는 말하는 쪽이 맞다. → SKILL.md §2 수정 대상.

### 층 2 · 플러그인 v0.2 — JAO 작업 보드
플러그인이 그릴 수 있는 표면([UI-REFERENCES.md §3](UI-REFERENCES.md))으로 만든다.
- **패널** (`$.ui.open` + `ui.render Pane`): `$.agent.list()` 로 이 세션의 에이전트를 나열. 열: 역할 · 상태(running/completed) · model/effort · 토큰 · 진행 요약(`label`) · 시작 시각. 끝난 에이전트는 **엔진이 목록에서 내린 뒤에도** 플러그인이 `agent.report` 훅으로 받아 둔 핸드백과 함께 보드에 남긴다(세션 동안, `$.state`). 각 행에 기록 파일 경로를 적어 사용자가 열 수 있게 한다.
- **도구 행 장식** (`ui.render ToolUse`, 데스크톱 지원): Agent 호출 행 밑에 `JAO · worker sonnet/high · 결정 적용` 또는 `모델이 다른 선택: opus` 를 붙인다. 응답 단위 귀속.
- **밴드**: 다음 턴의 경로와 이유 한 줄 (UI-REFERENCES 적용안과 동일).
- 터미널·VS Code 에는 `AgentRow` 렌더 사이트(2.1.326+)가 있어 에이전트 행 자체를 장식할 수 있다. 데스크톱에는 아직 없다.

### 층 3 · 사이드바에 보이게 — `background`·`session` 배치를 연결 세션으로
데스크톱 앱에서는 메인 모델이 세션 도구를 가진다. JAO 프로토콜을 이렇게 바꾼다.

| 배치 | CLI | 데스크톱 앱 |
|---|---|---|
| `delegate` | 서브에이전트 (지금과 같음) | 서브에이전트 (지금과 같음) |
| `background` | 백그라운드 서브에이전트 | **연결 세션** (`start_session`, `initiation: "offer"`, 결정의 티어를 `model` 로) |
| `session` | "새 터미널/`/clear` 권고" | **연결 세션** (지금도 제안 카드) |

- 효과: 조사·장기 작업이 사이드바에 자기 항목으로 보이고, 열어서 끼어들 수 있고, 끝나도 남는다. 사용자가 원한 그림 그대로다.
- 비용: 세션 고정 비용이 서브에이전트보다 크다. 그래서 `delegate`(짧고 결과를 바로 쓰는 일)는 서브에이전트로 남긴다.
- 핸드백 규칙 유지: 연결 세션의 브리프에 "끝날 때 15줄 이내 보고로 턴을 마치라"를 넣는다. 부모에는 보고의 첫 400자가 쪽지로 오므로 15줄 상한이 여기서도 맞는다.
- 표준 반영: JAO-SPEC §6.4 를 "배치별 실행 형태는 하네스 능력에 따라 다르다" 표로 확장하고, 준수 레벨에 **"L2+V(가시성)"** 를 둔다. 연결 세션은 Claude Code 데스크톱의 능력이지 표준의 필수 요구가 아니다.

### 층 3의 조건: "높은 수준의 작업만" 연결 세션으로
비용·성능만 보면 연결 세션이 불리하다. 이 세션에서 실측한 고정 컨텍스트(첫 요청의 입력+캐시 토큰)가 그 크기를 말해 준다.

| 실행 형태 | 첫 요청 고정 컨텍스트 | 비고 |
|---|---|---|
| JAO scout 서브에이전트 (sonnet) | 8,990 토큰 | 로스터 정의의 짧은 프롬프트 + 도구 |
| 내장 claude-code-guide 서브에이전트 (haiku) | 26,372 토큰 | 자체 긴 프롬프트 |
| 완전한 연결 세션 (이 저장소, Fable) | 74,911 토큰 | CLAUDE.md·메모리·도구·스킬 전부 |

연결 세션은 서브에이전트의 **약 8배** 를 첫 턴에 싣는다. 대신 사용자가 작업물을 눈으로 보고 끼어들 수 있다. 그래서 **모든 위임이 아니라 그 가치가 고정 비용을 넘는 작업만** 세션으로 올린다. 사용자 체감이 중요한 작업은 길고(고정 비용이 희석됨) 결과물을 직접 보고 싶은 작업이며, 그것이 대체로 "높은 수준의 작업"과 겹친다.

정책으로 쓰면 이렇다 (제안, 기본 off):

```json
"visibility": {
  "$comment": "데스크톱 앱처럼 세션 도구가 있는 하네스에서만. 조건을 만족한 위임은 서브에이전트 대신 연결 세션으로 띄운다.",
  "enabled": false,
  "linkedSessionWhen": {
    "placements": ["background", "session"],
    "orDelegateWith": { "minDepth": 2.5, "tiers": ["deep", "apex"] }
  },
  "sessionModelFromTier": true,
  "initiation": "offer"
}
```

- `background`·`session` 배치는 항상 세션(오래 걸리거나 주제가 다른 일).
- `delegate` 라도 depth ≥ 2.5 이거나 티어가 deep 이상이면 세션. 짧은 build·edit 는 그대로 서브에이전트.
- 세션의 모델은 결정의 티어를 따른다(Fable 메인이라도 세션은 sonnet/opus). 고정 컨텍스트 75k 토큰이 sonnet 이면 첫 턴 약 $0.15, 이후 턴은 캐시 읽기라 훨씬 적다.
- `initiation: "offer"`: 제안 카드를 띄워 사용자가 "새 세션 / 여기서" 를 한 번 고른다. 자동으로 세션을 늘리지 않는다. `/jao visible on|off` 로 켜고 끈다.
- 훅은 세션을 못 띄우므로 실행은 메인 모델의 세션 도구가 맡는다. 힌트 문구: "이 작업은 연결 세션으로 띄우세요(model=opus). 브리프는 §3 형식, 끝날 때 15줄 보고."

### 숫자로 본 위임의 효과 (이 세션 실측, `tools/session_cost.py`)
Fable 5.1 메인 세션이 네 번 위임한 결과를 API 정가로 환산한 것이다. 전문은 [eval/session-cost-example.md](../eval/session-cost-example.md).

| | 실제 | Fable 이 직접 했다면 |
|---|---|---|
| 서브에이전트 4개(sonnet 2, haiku 2) | **$0.27** | 같은 토큰 $4.06 + 컨텍스트 지속 $6.69 = **$10.75** |
| 절감 | | **$10.49, 40배** (sonnet scout 는 14배, haiku 는 165~345배) |

두 가지가 보인다. 첫째, 모델 단가 차이(5배)보다 **컨텍스트 지속** 이 더 크다. 서브에이전트가 읽은 70~270k 토큰이 메인 대화에 남았다면 그 뒤 메인 요청 40여 번마다 다시 읽혔을 것이다. 둘째, 이 메인 세션 자체가 캐시 읽기 4,500만 토큰, 마지막 컨텍스트 68.8만 토큰으로 요청당 약 $0.5~0.7 를 컨텍스트 재독에 쓰고 있다. 위임이 지키려는 것이 바로 이 숫자다.

### 엔진에 요청할 것 (플러그인으로는 불가)
- 데스크톱 사이드바에 서브에이전트를 세션 밑 작은 행으로 보여 주는 옵션, 또는 데스크톱 `AgentRow` 렌더 사이트.
- Background tasks 패널에서 끝난 에이전트의 기록을 30초 뒤에도 열 수 있게.
- `$.agent.list()` 의 공개 문서화.

## 4. 순서
1. SKILL.md §2: 위임 시 한 줄 안내 추가. (작음)
2. `tools/show_subagents.py` 를 README 에 안내. (이 커밋)
3. 층 3 프로토콜을 SKILL.md 에 데스크톱 분기로 추가하고 몇 번 써 본다. (코드 없이 프로토콜만)
4. 층 2 패널·도구 행 장식 — UI-REFERENCES 의 v0.2 와 함께.
