# 결과 측정 방향

**질문**: JAO 를 켰을 때, 끄거나 단순 규칙을 쓸 때보다 **작업당 비용이 줄고 품질이 유지되는가.** 메인 컨텍스트는 실제로 덜 쌓이는가.

분류 정확도(한국어 40/40, [eval/report.ko.md](../eval/report.ko.md))는 필요조건일 뿐이다. LLMRouterBench 가 보여 준 대로 분류가 맞아도 결과가 기준선보다 나을 보장은 없다. 그래서 측정 단위는 "요청"이 아니라 **"끝까지 완료된 작업"** 이고, 비교 대상은 항상 **기준선 두 개** 다.

## 1. 지표

| 구분 | 지표 | 정의 | 어디서 얻나 |
|---|---|---|---|
| **1차** | 작업당 총 비용 | 메인 + 모든 서브에이전트의 입력·출력·캐시 토큰을 모델별 단가로 환산한 추정 비용 **+ 라우팅에 쓴 Jev 호출 비용**(턴당 1회 약 $0.00009, 로스터 밖 Agent 호출당 1회 추가; 실측 [eval/cost-report.md](../eval/cost-report.md)) | 엔진 `$.session.usage().cost`(세션 누계, 모드의 `$.model` 호출 포함), `$.agent.list()` 의 에이전트별 `usage`·`cost`; 헤드리스는 `claude -p --output-format json` 의 사용량 필드; Jev 는 응답의 `usage.input_tokens` |
| **1차** | 작업 성공률 | 과제별로 미리 정한 완료 기준(테스트 통과, 파일 존재, 출력 패턴)을 통과한 비율 | 과제 세트의 검증 스크립트 |
| 2차 | 메인 컨텍스트 증가량 | 작업 전후 메인 세션 컨텍스트 토큰 차이 | `$.session.usage().context` |
| 2차 | 메인 출력 토큰 | 메인 모델이 생성한 토큰 | 같은 곳 |
| 2차 | 위임 수·핸드백 길이 | Agent 호출 횟수, 돌아온 요약의 줄 수(15줄 상한 준수율) | `tool.call`(Agent) 훅, `agent.report` 훅 |
| 2차 | 힌트 번복률 | 힌트가 delegate 인데 메인 모델이 직접 처리한 비율(이유 로그 포함) | 힌트 주입 여부 × 그 턴의 Agent 호출 유무 |
| 2차 | 재요청률 | 위임 결과 직후 사용자가 같은 주제를 다시 요청한 비율 (D-003 의 재검토 신호) | `continuity` 높음 + 직전 턴이 위임 |
| 2차 | 지연 | 분류 지연, 첫 토큰까지 시간 | 훅의 `$.clock.now()` |
| 보조 | 수동 개입 | 사용자가 `/model`, `/effort`, `/jao off` 를 쓴 횟수 | `command.run` 훅 |

**합격 기준(초안)**: 기준선 1 대비 작업당 비용 **30% 이상 절감**, 성공률 하락 **2%p 이내**, 메인 컨텍스트 증가량 **감소**. 세 가지가 함께 성립해야 "효과 있음"으로 적는다. 하나라도 어긋나면 어긋난 kind 를 특정해 정책을 고친다.

## 2. 기준선

| 기준선 | 내용 | 뜻 |
|---|---|---|
| B1 단일 모델 | 플러그인 off, 세션 모델·effort 기본값(예: Fable/high) 그대로 | "지금 대부분의 사용자" |
| B2 단순 규칙 | 플러그인 off, `opusplan` + `CLAUDE_CODE_SUBAGENT_MODEL=haiku` + `/effort low` 로 시작 | 공식 기능만으로 흉내 낸 라우팅(오픈위키 글의 제안). 이걸 못 이기면 JAO 는 필요 없다 |
| JAO | 플러그인 on, 기본 정책 | — |

## 3. 방법 세 단계

### 단계 1 — 계측 (플러그인 안, 가장 먼저)

플러그인이 결정과 결과를 스스로 기록하게 한다. 사용자 텍스트는 저장하지 않고 **라벨·숫자만** 남긴다.

- 턴마다 한 행: `ts, kind, kindConf, placement, role, tier, effort, mainEffort, hinted, delegated, agentCalls, mainOutputTokens, contextBefore, contextAfter, costDelta, classifyMs`.
- 저장: `~/.claude/jao/stats.jsonl` (옵트인 `recordStats`, 기본 off). 세션 누계는 `$.store`.
- 조회: `/jao stats` — 이 세션의 결정 분포, 위임 수, 메인/서브 비용 분리, 힌트 번복 수.
- 구현 지점: `turn.step`(결정 적용), `tool.call`(Agent 호출), `agent.report`(핸드백 줄 수), `turn.complete`(턴 끝의 `$.session.usage()` 읽기).

**구현 현황 (플러그인 v0.2, 2026-12-03)**: 분류 행 기록(`recordStats`, `/jao stats`)과 `mode: shadow`(결정을 기록만 하고 적용하지 않음)가 들어갔다. 행 스키마(`LedgerRow`, `hooks/types.ts`): `ts, v, mode, provider, specHash(질문 세트 해시), policyVersion, promptHash, promptChars, recent, classifyMs, decided, kind, kindConf, depth, depthConf, heavy, risky, prose, continuity, placement, role, tier, effort, confirm, hinted`. 질문 세트 해시가 있어 세트를 바꾼 뒤의 행을 섞지 않고 비교할 수 있다. 아직 없는 것: 메인 출력 토큰·컨텍스트 전후·비용 증감(`turn.complete` 계측), Agent 호출 수, 핸드백 줄 수, 힌트 번복 판정.

이 단계만으로도 "내 세션에서 JAO 가 무엇을 바꿨나"를 사용자가 직접 볼 수 있다. 측정 전에는 어떤 절감 주장도 하지 않는다.

**사후 분석 도구(지금 사용 가능)**: `tools/session_cost.py` 가 세션 트랜스크립트와 `subagents/` 기록에서 메인·서브에이전트의 토큰을 모아 정가로 환산하고, "메인 모델이 직접 했다면"(같은 토큰 × 메인 단가 + 컨텍스트 지속분)과 비교한다. 이 저장소의 개발 세션 실측 예가 [eval/session-cost-example.md](../eval/session-cost-example.md) 에 있다: 서브에이전트 4개 실제 $0.27 vs Fable 직접 $10.75, 절감 40배. 컨텍스트 지속분($6.69)이 모델 단가 차이($4.06)보다 컸다는 점이 "작업 단위·컨텍스트 포함" 측정이 필요한 이유다.

### 단계 2 — 오프라인 A/B (재현 가능한 수치)

- **과제 세트**: 20개. kind 별 2~3개, 각 과제에 **기계적 완료 기준** 을 붙인다. 예: build "함수 X 구현" → 테스트 통과; research "저장소 구조 파악" → 보고에 디렉터리 5개 이상 언급; edit "번역" → 결과 파일 존재 + 언어 감지; plan 처럼 완료 기준이 주관적인 kind 는 **길이·구조 체크리스트** 로 대체하고 1차 지표에서 제외.
- **샌드박스**: 고정된 작은 저장소(픽스처)를 과제마다 복사해 쓴다.
- **실행**: 조건별로 `claude -p "<과제>" --output-format json` 을 과제당 3회(분산 측정). JAO 조건은 `--plugin-dir plugins/jao-orchestrator` 와 `TYPESAFE_API_KEY`. B2 는 환경 변수와 `--model opusplan`.
- **집계**: `eval/run_ab.py`(작성 예정) 가 JSON 출력의 사용량·비용·소요 시간과 검증 스크립트 결과를 모아 `eval/ab-report.md` 로 쓴다. 조건별 평균 ± 표준편차, 과제별 표.
- **전제**: 이 PC 의 CLI 로그인이 만료돼 있다(`claude auth login` 필요). 헤드리스 턴은 그 뒤에 돈다.

### 단계 3 — 현장 지표 (자발적 공유)

단계 1 의 `stats.jsonl` 을 사용자가 **집계값만** 공유하는 스크립트(`eval/summarize_stats.py`)를 둔다. 공유 대상은 kind 분포, 위임률, 번복률, 비용 절감률 같은 숫자뿐이며 프롬프트는 포함되지 않는다. 표준의 "운영 지표" 절(JAO-SPEC §10)이 이 숫자로 채워진다.

## 4. 해석할 때 조심할 것

- **분류 정확도와 결과는 다르다.** 분류는 맞았는데 위임한 worker 가 못 끝내면 JAO 의 실패다. 1차 지표는 항상 작업 단위다.
- **캐시 효과.** 메인 effort 변경은 캐시를 깨지 않지만, 세션 중간 모델 교체(`routeMainModel`)는 깬다. A/B 에서 `routeMainModel` 은 항상 off 로 두고, 켠 변형은 별도 실험으로 다룬다.
- **위임의 고정 비용.** 브리프 작성 + 서브에이전트의 초기 컨텍스트 로드가 있어, 짧은 작업에서는 위임이 더 비싸다. "어느 크기부터 위임이 이득인가"가 측정에서 나와야 하고, 그 값이 `edit` 의 `delegateWhen` 임계값으로 돌아가야 한다.
- **힌트 번복은 실패가 아니다.** 메인 모델이 이유를 밝히고 힌트를 거부한 사례는 분류 체계를 고칠 가장 좋은 데이터다. 번복 사유 로그를 모아 kind 설명문에 반영한다.
- **표본 수.** 과제 20개 × 3회 × 3조건 = 180회. 표준편차가 평균 차이보다 크면 결론을 내리지 않고 표본을 늘린다.

## 5. 순서

1. 단계 1 계측과 `/jao stats` (플러그인 v0.2).
2. 과제 세트 20개와 검증 스크립트 (`eval/tasks/`).
3. `eval/run_ab.py` 와 첫 A/B 보고.
4. 결과에 따라 정책 조정(임계값·kind 설명문) → 재측정.
5. 단계 3 집계 스크립트와 공유 안내.
