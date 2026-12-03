# UI 예제 레퍼런스 — 라우팅 결정을 사용자에게 어떻게 보여 주나

라우터가 "무엇을 왜 골랐는지"를 어떻게 드러내는지, 비교 가능한 도구들의 실제 UI 를 근거와 함께 모았다. 끝에 JAO 에 적용할 안을 둔다.
근거 표기: **확인** 은 1차 출처(README·공식 문서·소스)를 직접 읽음, **조사** 는 조사 에이전트가 1차 출처를 읽고 보고, **번역본** 은 영어 원문에서 확인 못 하고 번역 문서에서만 확인.

## 1. 사례

| 도구 | 어디에 보이나 | 무엇을 보이나 | 숨김·조절 | 근거 |
|---|---|---|---|---|
| [alexei-led/claude-router](https://github.com/alexei-led/claude-router) (Claude Code 플러그인) | **프롬프트 위 밴드** + `/router` **패널** | 밴드: 티어 미터, 모델, `ready`, 라우팅 모드(`balanced`). 턴이 돌면 "경로와 그 이유". 패널: 다음 턴의 경로와 이유, 플랜 사용량, 컨텍스트, 이 세션 요약, 라우팅 안 했을 때 대비 추정 비용("표본 데이터, 측정된 절감 아님"이라고 명시) | `/router on`·`off`, 밴드의 Router 버튼으로 패널 열기, 분류기 선택 탭 | 확인 (README) |
| [claude-code-templates jev-model-router](https://www.aitmpl.com/component/mods/productivity/jev-model-router) | **상태 줄** + 트랜스크립트 로그 줄 | 상태 줄 `jev · balanced 0.98 → sonnet/high` 한 줄이 화면에 남고, 로그에 결정별 신뢰도·지연·정책 결과. 결정이 없어도 "ready" 줄을 남겨 "로드 안 됨"과 구분 | `logDecisions` | 확인 (소스 `policy.ts` `describeStatus`) |
| Claude Code `/goal` (내장) | **상태 표시** `◎ /goal active` + `/goal` 명령 출력 | 조건, 경과 시간, 평가한 턴 수, 토큰 사용량, 평가자의 마지막 사유 | `/goal clear` | 확인 ([공식 문서](https://code.claude.com/docs/en/goal)) |
| [GitHub Copilot auto model selection](https://docs.github.com/en/copilot/concepts/auto-model-selection) | 모델 선택기 옆, 응답 호버, 클라우드 에이전트는 응답 끝 | Copilot 앱: 선택기가 "Auto" 옆에 이번 응답에 쓴 모델을 표시. Copilot Chat: 응답에 마우스를 올리면 사용 모델(번역본). 클라우드 에이전트: 응답 끝에 모델 표시 | 사용자가 Auto 대신 특정 모델 선택 가능 | 조사·번역본 ([es](https://docs.github.com/es/copilot/concepts/models/auto-model-selection), [pt](https://docs.github.com/pt/enterprise-cloud@latest/copilot/concepts/models/auto-model-selection)) |
| [Cursor Router / Auto](https://cursor.com/docs/cursor-router) | 기본은 **숨김**. 팀 관리자가 켜면 응답 시작에 라우팅된 모델 표시 | 숨기는 이유를 "결과를 모델 이름이 아닌 성과로 판단하게"로 설명. 사용자 포럼에는 "어느 모델인지 보여 달라"는 요청 스레드가 다수 ([1](https://forum.cursor.com/t/show-which-model-auto-mode-selected-after-each-response/151947), [2](https://forum.cursor.com/t/auto-show-which-model-fulfilled-the-request/140621), [3](https://forum.cursor.com/t/fr-tell-us-what-model-auto-is-using/87491.md)) | 팀 설정 Displayed/Hidden | 조사 |
| [OpenRouter Auto Router](https://openrouter.ai/docs/guides/routing/routers/auto-router) | API 응답의 `model` 필드, 대시보드 활동 로그 | 어떤 모델이 선택됐는지 응답마다 기록. UI 라기보다 데이터 | `cost_tier` | 조사 |
| [TypeSafe 스킬 추천 쿡북](https://docs.typesafe.ai/cookbooks/skill_suggestion.md) | 메인 턴에 **한 줄 주입** (모델이 읽음) | 추천 스킬과 신뢰도 한 줄. 캐시 경계 뒤에 두어 로스터 캐시를 보존 | 임계값 | 조사 |

## 2. 사례에서 뽑은 원칙

1. **"무엇"보다 "왜"를 보인다.** claude-router 의 밴드는 경로와 이유를 함께 쓴다. jev-model-router 는 결정이 없을 때도 "무엇을 원했고 무엇을 유지했는지"를 로그에 남긴다. 숫자 없는 모델 이름 하나는 신뢰를 만들지 못한다.
2. **숨기면 요청이 쏟아진다.** Cursor 가 라우팅된 모델을 기본 숨김으로 둔 결과 포럼에 공개 요청 스레드가 반복됐다. "성과로 판단하게"라는 취지는 **옵션** 으로 두되 기본은 공개가 맞다.
3. **응답 단위 귀속.** Copilot 은 응답마다 쓴 모델을 붙인다. 세션 단위 설정 표시만으로는 "이번 답은 무엇이 했나"를 알 수 없다.
4. **한 줄은 항상, 자세한 건 패널.** 상태 줄(jev-model-router), 밴드(claude-router) 처럼 **항상 보이는 한 줄** 과, 열어 보는 패널을 나눈다. 트랜스크립트 로그는 스크롤로 사라진다.
5. **비용은 "추정"이라고 쓴다.** claude-router 는 패널의 비용을 "표본 데이터, 측정된 절감 아님"으로 명시한다. 측정 전 숫자는 추정이라고 적는다 ([MEASUREMENT.md](MEASUREMENT.md)).
6. **로드 여부가 보여야 한다.** 라우터가 대부분의 턴을 건드리지 않으므로, 침묵은 "작동 중"과 "로드 안 됨"을 구분 못 한다. ready 줄과 결정 없음 로그가 필요하다 (jev-model-router 의 교훈, JAO 도 채택).

## 3. Claude Code 모드가 쓸 수 있는 표면

플러그인(mod)이 그릴 수 있는 곳과 JAO 에서의 용도. 출처: 이 빌드(2.1.330)의 plugin-authoring 레퍼런스와 타입 선언.

| 표면 | 훅/호출 | JAO 용도 |
|---|---|---|
| 상태 줄 | `$.ui.status(text)` | 지금 쓰고 있음: `jao · build 0.98 → delegate worker sonnet/high · main medium` |
| 트랜스크립트 로그 | `$.ui.log(text)` | 지금 쓰고 있음: 결정 한 줄, ready 줄, 서브에이전트 라우팅 줄 |
| 프롬프트 위 밴드 | `ui.render` 훅, `component: 'AbovePrompt'` | **다음 턴의 경로와 이유** 한 줄. claude-router 와 같은 자리 |
| 패널(pane) | `$.ui.open({id,title})` + `ui.render` `component: 'Pane'` | 최근 결정 8개, 메인/서브 비용 분리, 힌트 번복 수, on/off |
| 도구 호출 행 장식 | `ui.render` `component: 'ToolUse'` | Agent 호출 행 아래에 `JAO: worker sonnet/high (결정 적용)` 표시 — **응답 단위 귀속** |
| 토스트 | `$.ui.toast(text)` | 위험 실행 확인 요구(`confirm`) 같은 드문 사건에만 |
| 슬래시 명령 | `$.command.register` + `command.run` | 지금 쓰고 있음: `/jao status·on·off·last` → `stats` 추가 |

## 4. JAO 적용안 (단계별)

| 단계 | 내용 | 근거가 된 사례 |
|---|---|---|
| **지금 (v0.1)** | 상태 줄 한 줄 + 로그 + `/jao` | jev-model-router |
| **v0.2 밴드** (**구현됨(v0.4)**: 평어 문장 + 숫자/숨기기 버튼, 위 예시와 문구는 다름) | 프롬프트 위 밴드: `[JAO] build 0.98 → worker sonnet/high · 메인 medium · 이유: 결과물을 새로 만드는 일, heavy 0.29`. 결정 없음이면 `JAO · 대기 (분류 없음)`. 클릭하면 패널 | claude-router(밴드+이유), jev-model-router(결정 없음도 표시) |
| **v0.2 도구 행** (**구현됨(v0.4)**: 행 아래 한 줄 `JAO · 결정 적용: worker sonnet/medium`) | Agent 호출 행에 적용된 모델·effort 와 "힌트 따름 / 모델이 다른 선택" 표시 | Copilot(응답 단위 귀속) |
| **v0.3 패널** | `/jao` 패널: 최근 결정, kind 분포, 위임 수, 메인/서브 비용(추정 표기), 힌트 번복과 사유, `recordStats` 토글 | claude-router 패널, `/goal` 의 토큰 사용량 표시 |
| **옵션** | `showRouting: always · minimal · hidden` — Cursor 식 "성과로 판단" 모드를 원하는 사용자용. 기본은 `always` | Cursor(숨김의 취지는 살리고 기본은 공개) |

구현 참고: plugin-authoring 예제 `band.tsx`(밴드), `pane.tsx`(패널), `tool-call.ts`(상태 줄). 밴드와 패널은 모바일·데스크톱·터미널 표면별 요소 테이블(`$.ui.resolve(e)`)을 쓰므로 한 번 작성해 네 표면에서 테스트한다.
