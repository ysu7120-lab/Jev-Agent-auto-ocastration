# jev-model-router 와 JAO 비교

출발 질문: *"현재 Jev Model Router 는 너무 개발 한정적이라는 생각인데, 틀렸다면 수정해 달라."*

**결론: 절반은 맞고 절반은 보정이 필요하다.**
Jev 자체는 개발 한정적이지 않다(한국어 비개발 요청 40건을 100% 분류했다). 개발 한정적인 것은 jev-model-router 가 Jev 에 보내는 **설명문(criteria)** 과, 그 결과로 **모델·effort 만 고르는 설계 범위** 다. 그리고 그 라우터의 핵심 원칙 몇 가지는 옳아서 JAO 가 그대로 이어받았다.

비교 대상: [claude-code-templates `jev-model-router` v0.4.2](https://www.aitmpl.com/component/mods/productivity/jev-model-router) (2026-11-29 기준 소스 `hooks/jev-model-router.ts`, `hooks/policy.ts`).

## 1. 맞는 지적

### 1.1 분류 기준이 코딩 작업으로만 쓰여 있다
`policy.ts` 의 티어 설명문 원문:

| 티어 | 원문 |
|---|---|
| fast | "Mechanical and local: read or summarise a file, run one command, rename a symbol, answer something already in context." |
| balanced | "Ordinary engineering: implement a well-specified change across a few files, write tests, fix a clearly described bug, review a small diff." |
| deep | "Hard or high-stakes: architecture and design, debugging a failure whose cause is unknown, security, data migrations, concurrency, anything touching production or money." |

질문 문장도 *"Which is the cheapest tier that can complete this **coding task** well?"* 다. "분기 보고서 초안 써줘", "경쟁사 가격 정책 조사해줘", "신제품 마케팅 전략 잡자"는 어느 설명문에도 맞지 않는다. Jev 는 그래도 가장 가까운 티어를 고르지만(확률은 낮게), 그 결정은 **난이도** 만 담고 "이건 조사라서 메인 컨텍스트 밖에서 읽어야 한다"는 정보는 없다.

### 1.2 영어 전용
설명문·로그·설정 설명이 모두 영어다. Jev 가 한국어 입력을 영어 설명문에 맞춰 분류하는 것은 가능하지만, 한국어 요청의 어미 단서('…해줘' vs '…가 뭐야' vs '조사해줘')는 설명문에 없어서 활용되지 않는다. 한국어 정확도도 측정된 바 없었다(오픈위키 블로그가 "미확인"으로 적은 그대로).

### 1.3 모델과 effort 만 고른다 — 오케스트레이션이 아니다
결정하는 것은 `tier → model`, `effort`, `risky → deep 강제` 세 가지다. 다음은 하지 않는다.

- **배치**: 메인이 직접 할지, 서브에이전트에 넘길지, 새 세션으로 분리할지.
- **컨텍스트 보호**: 많이 읽어야 하는 일을 밖으로 보내거나, 결과 분량을 제한하거나, 주제 전환을 감지하는 것.
- **역할**: 어떤 종류의 서브에이전트가 맡을지. 서브에이전트가 생성될 때 모델만 바꿔 끼운다.
- **서브에이전트 effort**: README 에 "Agent 도구에 effort 매개변수가 없다"고 적혀 있다. 2.1.330 기준으로는 Agent 도구에 `effort` 가 있고 `tool.call` 훅으로 재작성할 수 있다. JAO 는 이를 쓴다.

## 2. 보정할 지적

### 2.1 Jev 는 범용이다
JAO 질문 세트로 한국어 40건(개발 15, 업무·글쓰기·개인 25)을 분류한 결과 kind 정확도 100%, 평균 신뢰도 0.98 ([eval/report.ko.md](../eval/report.ko.md)). "개발 한정"은 모델이 아니라 **설명문의 문제** 다. 설명문을 업무 성격으로 다시 쓰면 같은 모델이 범용 분류기가 된다.

### 2.2 설계 원칙 네 가지는 옳고, JAO 가 그대로 이어받았다
| 원칙 | 이유 | JAO 에서 |
|---|---|---|
| **메인 모델은 내려갈 때만, 가드와 함께 바꾼다** (`routeMainModel` 2026-12-07 부터 기본 on — D-001 개정; jev-model-router 는 기본 off) | 세션 중간 모델 교체는 프롬프트 캐시를 다시 쓰므로(복귀 턴당 ≈ $0.17) 가벼운 세션에서 이득이 크고(가벼운 세션 −33%), 올라가는 전환과 어려운 턴의 전환은 가드가 막고 결정 없음 턴은 직전 낮은 모델을 유지한다 | §7 규칙 1 · §5 10a·10b. `routeModel=false` 가 이전 동작 |
| **비대칭 임계값** (상향 0.3, 하향 0.6) | 어려운 일을 약하게 처리하는 실수가 더 비싸다 | 동일 값 사용 |
| **개방 실패 (fail-open)** | 분류기가 턴을 막으면 안 된다 | 동일. 시간 초과·오류·저신뢰 → 무변경 |
| **위험 감지로 상향 강제** | 운영·돈·되돌릴 수 없는 변경은 비용 절약 대상이 아니다 | 동일 + "자동 위임 금지, 확인 요구" 추가 |

또한 "두 프롬프트가 대기 중이면 어느 결정도 적용하지 않는" 단일 슬롯 설계, 인자 없는 슬래시 명령은 분류하지 않는 규칙, 결정이 없어도 로그를 남겨 "로드되지 않은 것과 구분하는" 습관도 그대로 가져왔다.

### 2.3 "비개발 요청에서 동작하지 않는다"는 아니다
비개발 요청도 세 티어 중 하나로 **분류는 된다**. 손실은 티어 선택의 질이 아니라 **배치 정보의 부재** 다. "조사해줘"가 balanced 로 가도 틀린 건 아니지만, 그 조사가 메인 컨텍스트에 1만 토큰을 쌓는 것을 막지는 못한다.

## 3. 항목별 비교

| 항목 | jev-model-router 0.4.2 | JAO 0.1 (jao-orchestrator) |
|---|---|---|
| Jev 질문 | 3개: tier(choice 3) · effort(score 4) · risky(noul) | 6개: kind(choice 8) · depth(score 4) · heavy · risky · prose · continuity(noul) |
| 분류 기준 언어 | 영어, 코딩 작업 서술 | 한국어 기본(+영어), 업무 성격 서술 + 한국어 어미 단서 |
| 상태(state) | `{ prompt }` | `{ request, recent[] }` — 직전 요청으로 주제 연속성 판단 |
| 결정 | model · effort | placement · role · tier · effort · mainEffort · confirm |
| 메인 effort | turn.step 재작성 | 동일 + 위임 턴은 `delegateEffort`(medium) |
| 메인 model | off (옵션) | off (옵션). inline 턴에만 적용 |
| 서브에이전트 model | agent.spawn 에서 분류 후 설정 | agent.spawn: 로스터 역할에만 턴 결정의 모델 적용. 로스터 밖 에이전트는 건드리지 않음(D-016). 도구 호출 입력은 고쳐 쓰지 않음 |
| 서브에이전트 effort | 설정 안 함 | tool.call(Agent) 로 설정 |
| 모델에 전달되는 지시 | 없음 | prompt.submit `context` 블록 — 위임·확인·세션 권고 힌트 |
| 역할 로스터 | 없음 | scout / worker / expert / writer (agents/*.md) |
| 프로토콜 교육 | 없음 | skills/jao-protocol/SKILL.md — 브리프·핸드백 형식 |
| 컨텍스트 보호 | 없음 | heavy → 위임, continuity → 세션/격리, 핸드백 15줄 상한 |
| 티어 | fast/balanced/deep → haiku/sonnet/opus(고정 ID 매핑) | fast/balanced/deep/apex → haiku/sonnet/opus/fable(별칭, apex 기본 off) |
| 백엔드 | TypeSafe · Vercel AI Gateway · 내장 분류기 | TypeSafe · 내장 분류기 (Gateway 는 신뢰도가 없어 제외) |
| 설정 | 17개 옵션 | 19개 옵션 + `/jao` 명령 |
| 검증 | 단위 테스트 | 준수 벡터 22개(TS·Python 양쪽) + 라이브 한국어 평가 세트 40건 |
| 표준 문서 | README | 하네스 독립 규격(JAO-SPEC) + 준수 레벨 L0–L3 |

## 4. JAO 가 일부러 가져오지 않은 것

- **Vercel AI Gateway 백엔드.** 신뢰도 필드가 없어 하향 판단이 불가능하고, 와이어 포맷이 비공개다. JAO 는 신뢰도가 핵심 입력이라 TypeSafe 직결(또는 호환 서버 `baseUrl`)만 지원한다.
- **고정 모델 ID 매핑** (`claude-haiku-4-5-20251001`, `claude-sonnet-5`, `claude-opus-5`). 세대가 바뀌면 낡는다. JAO 는 별칭(haiku/sonnet/opus/fable)을 그대로 넘기고, 고정이 필요하면 옵션에 전체 ID 를 적게 한다.

## 5. 두 플러그인을 함께 쓰면

둘 다 `turn.step` 의 effort 와 `agent.spawn` 의 model 을 재작성하므로 **충돌** 한다(나중에 로드된 쪽이 이긴다). 하나만 설치한다. jev-model-router 사용자가 옮겨 올 때 옵션 대응:

| jev-model-router | jao-orchestrator |
|---|---|
| `typesafeApiKey`, `typesafeBaseUrl`, `typesafeModel` | 동일 |
| `fastModel` / `balancedModel` / `deepModel` | 동일 (+ `apexModel`, `apexEnabled`) |
| `minUpgradeConfidence` / `minDowngradeConfidence` | 정책 파일 고정값(0.3 / 0.6). 바꾸려면 `spec/routing-policy.default.json` |
| `routeSubagentModel` | `routeSubagents` (로스터 역할의 model; effort 는 힌트로 메인 모델이 지정) |
| `routeMainEffort`, `routeMainModel`, `timeoutMs`, `logDecisions` | 동일 |
| `gatewayApiKey`, `gatewayBaseUrl`, `gatewayModel`, `provider: gateway` | 없음 |
| — | `locale`, `injectHints`, `hintInline`, `enforceRoster`, `contextWindow`, `minKindConfidence` |
