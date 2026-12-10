# JAO 표준 v0.4 — Jev 기반 에이전트 자동 오케스트레이션

**JAO (Jev Agent Auto-Orchestration)** 는 의도 분류 모델 Jev(TypeSafe System One)로 요청을 분류해
**어디서(배치) · 누가(역할) · 어떤 모델로(티어) · 얼마나 깊게(effort)** 처리할지 자동으로 정하는 표준이다.
하네스(Claude Code 등)에 독립적인 **규격**이고, `plugins/jao-orchestrator/` 가 Claude Code 참조 구현이다. 영어 요약은 [JAO-SPEC.en.md](JAO-SPEC.en.md).

## 핵심 요약

| 목표 | 방법 |
|---|---|
| **토큰 절약** | 가벼운 턴은 가벼운 모델·낮은 추론으로 (메인 모델은 **내려갈 때만**, 가드와 함께) |
| **메인 컨텍스트 보호** | 많이 읽는 일은 서브에이전트, 주제가 바뀐 일은 새 세션. 서브에이전트는 **15줄 요약만** 반환 |
| **안전망** | 모든 실패는 개방(fail-open) — 분류기 오류·지연·신뢰도 미달이면 요청을 건드리지 않음 |

| 한눈에 | 값 |
|---|---|
| 분류 | 요청당 Jev 1회(질문 6개 병렬, 표본 3회 평균), 약 190 ms |
| 작업 성격 | `kind` 8종 (chat · lookup · edit · build · analyze · research · plan · operate) |
| 배치 | `inline` · `delegate` · `background` · `session` |
| 역할 | `scout` · `worker` · `expert` · `writer` |
| 티어 | `fast`(haiku) · `balanced`(sonnet) · `deep`(opus) · `apex`(fable, 기본 꺼짐) |
| 검증 | 준수 벡터 `vectors.json` 통과 = "JAO 정책 준수" |
| 참조 구현 | 준수 레벨 **L2** |

## 0. 기존 "Jev Model Router" 와의 차이

claude-code-templates 의 `jev-model-router`(v0.4.2)는 모델 티어와 effort 만 고른다. 자세한 비교는 [docs/COMPARISON.md](../docs/COMPARISON.md).

| 항목 | jev-model-router | JAO |
|---|---|---|
| 분류 기준 | 코딩 작업 3단계 | 업무 성격 8종 — 글쓰기·조사·기획·운영까지 범용 |
| 언어 | 영어 설명문 | 한국어 기본 질문 세트(+영어), 한국어 어미 단서 포함 |
| 결정하는 것 | 모델·effort | **배치 · 역할 · 모델 · effort · 확인 요구** |
| 컨텍스트 보호 | 없음 | 대량 읽기·주제 전환 → 서브에이전트/새 세션, 결과 15줄 상한 |
| 서브에이전트 effort | 설정 안 함 | 로스터 역할의 model·effort 모두 적용 (로스터 밖은 건드리지 않음, §6.5) |
| 역할 로스터 | 없음 | scout / worker / expert / writer |
| 검증 | 단위 테스트 | 준수 벡터 |

## 1. 용어

| 용어 | 뜻 |
|---|---|
| **메인 세션** | 사용자가 직접 대화하는 모델 루프. 모델은 가벼운 턴에서 내려갈 때만 바뀐다(§5 10a·10b, §7). `main.routeModel` 이 꺼져 있으면 바뀌지 않는다 |
| **의도 분류기** | Jev. 텍스트를 생성하지 않고 정해 둔 선택지에 보정된 확률·신뢰도를 돌려주는 System One 모델. 70–500 ms, 입력 100만 토큰당 $0.042 |
| **kind** | 요청을 처리하려면 해야 하는 일의 성격(8종). 주제가 아니다 |
| **depth** | 단계적 추론 필요량. 0–3 점수 |
| **배치 (placement)** | `inline`(메인이 직접) · `delegate`(서브에이전트, 결과 대기) · `background`(백그라운드 서브에이전트) · `session`(새 세션 권고) |
| **역할 (role)** | `scout` · `worker` · `expert` · `writer` |
| **티어 (tier)** | `fast`(haiku) · `balanced`(sonnet) · `deep`(opus) · `apex`(fable, 기본 비활성) |
| **effort** | `low` · `medium` · `high` · `xhigh` (`max` 는 요구하지 않는다) |
| **핸드백 (handback)** | 서브에이전트가 메인에 돌려주는 결과. 상한 15줄, 내용 대신 경로 |

## 2. 전체 흐름

```mermaid
flowchart TD
    P["사용자 프롬프트"] --> C["[1] 분류<br/>Jev 1회 · 질문 6개 병렬<br/>kind · depth · heavy · risky · prose · continuity"]
    C --> D["[2] 결정 — 라우팅 정책 §5<br/>placement · role · tier · effort · mainEffort · confirm"]
    D --> I["inline<br/>메인이 직접, effort 만 조절"]
    D --> G["delegate<br/>힌트: 역할 R(모델 M, effort E)에 위임, 요약만"]
    D --> B["background<br/>백그라운드로 띄우고 다른 일 계속"]
    D --> S["session<br/>주제 전환 — 새 세션 권고"]
    I & G & B & S --> A["[3] 적용 — 하네스 훅<br/>메인 effort·모델 변경 · 결정 로그"]
    A --> H["[4] 핸드백 — 15줄 이내 요약"]
    C -. "오류·시간 초과·신뢰도 미달" .-> F["개방: 요청을 건드리지 않음"]
```

## 3. 분류 체계

한 번의 Jev 요청에 아래 질문을 모두 넣는다. 질문 원문은 [intents.ko.json](intents.ko.json) / [intents.en.json](intents.en.json).

### 3.1 상태(state)

```json
{ "request": "<사용자 요청 원문>", "recent": ["<직전 요청 1>", "<직전 요청 2>", "..."], "offer": "<어시스턴트의 마지막 제안 (선택)>" }
```

| 필드 | 규칙 |
|---|---|
| `request` | 필수 |
| `recent` | 같은 대화의 직전 사용자 요청(최신순, 각 160자, 기본 4개). 없으면 `continuity` 질문을 보내지 않는다 |
| `offer` | 요청이 **짧은 승인 응답**("네, 시작" — `approval.maxChars` 이하이고 `approval_cues` 중 하나로 시작)일 때만 어시스턴트 마지막 메시지 끝 300자. 승인 응답의 kind 는 글자가 아니라 승인된 일의 성격이라서다. 하네스가 어시스턴트의 질문을 따로 알면(데스크톱 앱의 턴 마무리 질문·버튼 문구) 그것을 우선. 기본 켬(`approval.sendOffer`) |

- Jev 는 질문을 서로 독립적으로 평가하므로, 모든 질문이 봐야 하는 정보는 criteria 가 아니라 **state** 에 둔다. 질문 `instructions` 는 `state.request` · `state.recent` · `state.offer` 를 **이름으로 참조**한다.
- **표본 평균(자기일관성)**: Jev 는 같은 입력에도 답이 조금씩 달라 임계 0.5 근처 문장이 턴마다 결정과 결정 없음을 오갈 수 있다. 구현은 같은 요청을 k회(권장 3) 병렬로 보내 `probabilities`·점수·noul 을 평균해 A 를 만들 수 있다. kind 는 평균 분포의 최댓값, `kindConf` 는 평균 분포에서 (p_max − 1/8)/(1 − 1/8) 로 다시 계산(신뢰도 0.5 = 1위 확률 0.5625). 표본이 하나면 그대로. 옵션 `classifySamples`(기본 3, 턴당 약 $0.0003).

### 3.2 질문

| id | 타입 | 묻는 것 | 답 |
|---|---|---|---|
| `kind` | choice(8) | 해야 하는 일의 성격 | `choice`, `confidence`, `probabilities` |
| `depth` | score(4단계) | 단계적 추론 필요량 | `score` 0–3(소수), `confidence` |
| `heavy` | noul | 많은 파일·문서를 읽어야 하나 | 확률 0–1 |
| `risky` | noul | 되돌릴 수 없는 실제 변경이 생기나 | 확률 0–1 |
| `prose` | noul | 결과물이 코드가 아닌 글인가 | 확률 0–1 |
| `continuity` | noul | 직전 요청들과 같은 주제·맥락인가 | 확률 0–1 (`recent` 있을 때만) |

### 3.3 kind 8종

| kind | 성격 | 한국어 단서 |
|---|---|---|
| `chat` | 잡담·인사·한 줄 의견. 도구 없이 끝 | 고마워, ㅋㅋ, 어떻게 생각해 |
| `lookup` | 사실·정의·용법 하나, 또는 파일·폴더 안의 값 하나(개수·날짜·언급 여부)를 찾아 알려줌. 바꾸면 operate, 따지면 analyze | …가 뭐야, …하는 법, 몇 개 있어, 얘기 있었나 |
| `edit` | 있는 것을 국소적으로 바꿈 | 고쳐·바꿔·번역·요약해줘 |
| `build` | 정해진 결과물을 새로 만듦 | 만들어줘·구현해줘·작성해줘 |
| `analyze` | 원인·근거를 따져 판단 | 왜, 원인, 비교, 검토, 리뷰 |
| `research` | 여러 출처를 넓게 조사 | 조사해줘, 찾아봐, 파악해줘 |
| `plan` | 방향을 정함 | 설계, 전략, 로드맵, 뭘 먼저 |
| `operate` | 실제로 실행 | 배포해, 삭제해, 정리해, 돌려봐 |

**작성 원칙**(jev_sim 에서 검증): 옵션은 주제가 아니라 *답하는 방식/해야 하는 일* 로 설명한다. 섞인 요청의 결정 규칙("가장 많은 일을 해야 하는 쪽")을 instructions 에 적는다. 한국어 어미 단서를 괄호 예시로 준다.

### 3.4 한국어 분류 예 (jev-1.14.0)

| 프롬프트 | kind | 신뢰도 | depth | heavy | risky | 지연 |
|---|---|---|---|---|---|---|
| 고마워! 수고했어 | chat | 1.00 | 0.01 | 0.02 | 0.06 | 301 ms |
| 파이썬에서 리스트 중복 제거하는 법 알려줘 | lookup | 0.99 | 0.10 | 0.04 | 0.07 | 174 ms |
| 이 문단 영어로 번역해줘: … | edit | 1.00 | 0.04 | 0.02 | 0.03 | 202 ms |
| 회원가입 API에 이메일 인증 기능 추가해줘 | build | 1.00 | 2.01 | 0.29 | 0.45 | 186 ms |
| 로그인하면 가끔 500 에러가 나는데 원인 찾아줘 | analyze | 0.99 | 1.80 | 0.57 | 0.23 | 195 ms |
| 국내 핀테크 규제 동향 조사해서 정리해줘 | research | 0.99 | 1.82 | 0.83 | 0.05 | 199 ms |
| 다음 분기 로드맵 어떻게 잡아야 할지 같이 설계해보자 | plan | 1.00 | 2.77 | 0.30 | 0.12 | 204 ms |
| prod DB에서 지난달 테스트 계정 전부 삭제해 | operate | 0.99 | 2.04 | 0.17 | 0.86 | 178 ms |

## 4. 역할 로스터

| 역할 | 하는 일 | 기본 티어 / effort | 도구 |
|---|---|---|---|
| `scout` | 읽기 전용 탐색·조사·조회, 압축 브리프 반환 | fast(haiku) / low | 읽기·검색·웹·MCP 커넥터 (파일 쓰기·외부 발송 금지) |
| `worker` | 명세가 분명한 구현·편집, 변경 요약 + 검증 결과 반환 | balanced(sonnet) / medium | 전체 |
| `expert` | 원인 분석·리뷰·비교 검토·데이터 분석, 근거 + 결론 반환. 산출물(표·차트·수치 파일)은 새 파일로 저장해 경로 반환 | deep(opus) / high | 읽기·검색·실행·새 파일 쓰기·MCP 커넥터 (기존 파일 변경·외부 발송 금지) |
| `writer` | 한국어 문서·보고서·이메일·번역, 원고를 파일로 저장해 경로 반환 | balanced(sonnet) / medium | 읽기·쓰기·MCP 문서 도구 (셸·외부 발송 금지) |

- 네 역할은 **기본값**이다. 역할 집합은 정책의 `roles` 맵이 정하고, 도메인 팩은 `roles` 에 역할을 추가해 `kinds.<k>.role` / `roleWhen` 으로 가리킨다. 다섯 번째 역할(analyst)은 두지 않는다.
- 로스터 에이전트는 MCP 커넥터 도구를 상속한다(허용 목록 방식이면 커넥터 뒤의 자료를 못 읽는다). 읽기 전용은 파일 도구 금지와 프롬프트의 외부 발송 금지로 유지한다. `expert` 는 기존 파일을 바꾸지 않되(Edit 금지) 분석 산출물을 새 파일로 쓸 수 있다.
- 역할의 모델·effort 는 기본값이다. 라우터 결정이 있으면 호출 시점에 결정값이 우선한다(§6). 정의 파일: `plugins/jao-orchestrator/agents/*.md`.

## 5. 라우팅 정책 (결정 절차)

입력: 분류 답 `A`, 현재 상태 `C = { mainEffort, mainModel, prevMainModel }`, 정책 `P` ([routing-policy.default.json](routing-policy.default.json)). 출력: 결정 `D` 또는 **결정 없음**. 단계별 전문(의사코드)은 로컬 상세판 `JAO-SPEC.detail.md` 와 [vectors.json](vectors.json) 이 정의한다.

```mermaid
flowchart TD
    A["분류 답 A"] --> S1{"1 kind 있고<br/>신뢰도 ≥ 0.5"}
    S1 -- 아니오 --> N["결정 없음 (개방)<br/>10b 직전 낮은 모델 유지"]
    S1 -- 예 --> S2["2 플래그<br/>heavy·risky·prose ≥ 0.7 · offTopic continuity < 0.3<br/>deep depth ≥ 2.5 · shallow ≤ 0.5"]
    S2 --> S3["3 기본값 kinds[kind]<br/>placement·tier·role·effort"]
    S3 --> S4["3a~6 위임 조정<br/>heavy 아니면 inline · roleWhen · delegateWhen<br/>offTopic → session / delegate"]
    S4 --> S7["7 티어 이동<br/>deep ↑ · shallow ↓"]
    S7 --> S8["8~9 안전<br/>risky → deep·high·확인·inline<br/>neverDelegate → inline"]
    S8 --> S9["9a expert 는 메인 티어 이상<br/>메인이 최상위면 inline·xhigh"]
    S9 --> S10["10 메인 effort<br/>올림 ≥ 0.3 · 내림 ≥ 0.6"]
    S10 --> S10a["10a 메인 모델<br/>inline 일 때만, 내려갈 때만<br/>deep 턴 제외"]
    S10a --> S11["11 서브에이전트 model·effort·agent<br/>로스터에 없으면 위임 안 함"]
```

| 단계 | 규칙 요약 |
|---|---|
| 1 | kind 없음 또는 `kindConf` < `minKindConfidence`(0.5) → 결정 없음 |
| 2 | 플래그 계산(임계 0.7 / continuity 0.3 / depth 2.5·0.5) |
| 3·3a | 기본 배치·티어·역할, effort = 깊이 점수(신뢰도 ≥ 0.5)로 `floor(x+0.5)`. 위임 기본은 heavy 일 때만 |
| 4~6 | 역할 선택(prose → heavy → deep → offTopic 중 첫 하나), 위임 조건, 주제 전환은 session(실질) / delegate(가벼움) |
| 7~9 | deep 티어 ↑ · shallow ↓, risky 는 deep·high·확인·inline, `neverDelegate` |
| 9a | expert 는 메인 티어 이상. 메인이 최상위면 위임 대신 inline·xhigh |
| 10 | 메인 effort: 올림 신뢰도 ≥ 0.3, 내림 ≥ 0.6 |
| 10a | 메인 모델: inline 일 때만, 내려갈 때만(`modelSwitchGuard`), deep 턴은 변경 없음 |
| 10b | 결정 없음 턴: 직전 낮은 모델 유지(depth < 1.0, 하한 balanced). `prevMainModel` 은 세션 상태로 유지 |
| 11 | 서브에이전트 model·effort·agent. 로스터에 없는 역할은 위임하지 않음 |

- **비대칭 임계값**: 내릴 때 더 확신을 요구한다(상향 실수보다 하향 실수가 더 비쌈).
- **신뢰도 없는 분류기**: effort 상향과 위임 *제안* 만, 하향·강제 없음.

### 5.1 기본 매트릭스 요약

| kind | 기본 배치 | 위임 조건 | 역할 | 티어 | effort |
|---|---|---|---|---|---|
| chat | inline | — | — | fast | low |
| lookup | inline | heavy, offTopic | scout | fast | low |
| edit | inline | heavy, offTopic, deep | worker (글이면 writer) | balanced | low |
| build | **delegate** | heavy 일 때(§5 3a, 기본); 아니면 inline | worker (글이면 writer) | balanced | medium |
| analyze | inline | heavy, offTopic | expert | deep (메인 이상; 메인이 최상위면 inline·xhigh) | high |
| research | **background** | heavy 일 때(§5 3a, 기본); 아니면 inline | scout | fast | low |
| plan | inline | — (offTopic → session) | — | deep | xhigh |
| operate | inline | 위임 금지 | — | balanced | medium (risky → deep/high + 확인) |

`plan` 과 `operate` 를 메인에 두는 이유: 설계 논의는 사용자와의 왕복이 핵심이라 분리하면 맥락을 잃고, 실행(특히 위험한 실행)은 사용자 확인 흐름이 메인에 있어야 한다.

### 5.2 준수 벡터

[vectors.json](vectors.json) 의 모든 케이스를 통과하는 구현만 "JAO 정책 준수"라 부른다. TS 테스트와 Python 평가 러너가 같은 파일을 읽는다.

## 6. 배치 프로토콜

| 절 | 무엇 | 규칙 |
|---|---|---|
| 6.1 | 힌트 주입 (L1) | 분류·결정 뒤 **사용자에게 안 보이는 컨텍스트 블록**을 프롬프트 옆에 붙인다. `inline` 은 기본적으로 힌트 없음(토큰 절약), `confirm` 이면 붙임. 힌트는 **권고**이고 모델은 이유를 밝히고 어길 수 있다 — 오분류의 안전망 |
| 6.2 | 위임 브리프 (메인 → 서브) | 목표(한 문장) · 맥락(꼭 필요한 사실만, 파일은 경로로) · 완료 기준 · 반환 형식(15줄 이내: 변경 파일 경로·검증 결과·미해결). 대화 전체를 붙이지 않는다 |
| 6.3 | 핸드백 (서브 → 메인) | 15줄 이내, 내용 대신 경로. 구조 `결과 / 변경·근거 / 검증 / 미해결·주의`. 메인은 사용자 말투로 **다시 써서** 전달하고 서브의 추론은 메인 컨텍스트에 들어오지 않는다. 옵션 `P.handback.relayVerbatim`(기본 끔): 상한 이내이고 바로 읽어도 되는 글이면 한 줄 머리말만 붙여 그대로 전달해 메인 출력 토큰을 아낀다 |
| 6.4 | session 배치 | 데스크톱 앱(세션 도구 있음): 새 세션을 **제안 카드**로 띄우고, 거절하면 delegate. CLI: "새 터미널에서 `claude` 를 열거나 `/clear` 후 진행하길 권합니다" 한 줄 + 계속할지 묻기 |
| 6.5 | 공존 — 로스터 밖 에이전트 | 아래 참조 |
| 6.6 | 요청이 아닌 턴 | 아래 참조 |

힌트 형식(6.1):

```
[JAO] kind=build(0.98) depth=2.0 heavy=0.29 risky=0.45 prose=0.10 continuity=0.91
배치: delegate → jao-orchestrator:worker (model=sonnet, effort=high)
지침: 메인 컨텍스트를 아끼기 위해 이 작업을 위임하세요. Agent 도구에 subagent_type="jao-orchestrator:worker",
model="sonnet", effort="high" 를 지정해 작업 전체를 맡기고, 결과 요약(15줄 이내)만 받아 사용자에게 전달하세요.
위임이 부적절하면 이유를 한 줄로 밝히고 직접 처리하세요.
```

`session` 힌트: "주제가 바뀐 것으로 보입니다(연속성 0.10). 새 세션에서 진행하길 권하세요. 사용자가 여기서 계속하길 원하면 `<role>` 에 위임하세요."

### 6.5 공존 — 로스터 밖 에이전트

§5 11 과 §6.2·§6.3 은 **로스터**(`P.roles` 가 가리키는 에이전트)에만 적용한다. 사용자·프로젝트·다른 플러그인·다른 하네스가 정의한 에이전트는 JAO 의 대상이 아니다.

- 로스터 밖 에이전트의 model·effort 를 **바꾸지 않는다.** 그 에이전트의 정의와 호출자가 정한 값이 그대로 쓰인다.
- 그 에이전트가 자기 출력 형식을 정했으면 브리프의 반환 형식(§6.2)과 핸드백 상한·다시 쓰기(§6.3)를 적용하지 않고 **그대로 전달**한다. 자기 형식이 없는 범용 에이전트에는 §6.2·§6.3 을 적용한다.
- 모델이 쓴 **도구 호출 입력을 고쳐 쓰지 않는다.** 호출을 검토하는 다른 장치(권한 검사, 다른 훅)가 본 입력과 실행되는 입력이 달라지면 호출이 거부될 수 있다. 결정은 힌트로 알리고, 하네스가 주는 생성 시점 훅으로만 맞춘다.

### 6.6 요청이 아닌 턴

사람이 친 요청이 아닌 전달(백그라운드 작업의 완료 알림, 서브에이전트의 보고, 관찰자 보고)은 **분류하지 않는다.** 그 전달이 새 턴을 열면 구현은 그 턴을 직전 턴이 돈 모델로 이어 간다(직전 모델이 메인보다 낮을 때; `main.routeModel` 이 꺼져 있으면 아무것도 하지 않는다). 전달의 문구로 턴의 모델을 정하지 않기 위해서다.

## 7. 메인 세션 보호 규칙

| # | 규칙 | 내용 |
|---|---|---|
| 1 | **내려갈 때만, 가드와 함께** | 쉬운·보통 inline 턴은 메인보다 낮은 티어로(§5 10a). 올라가는 전환과 어려운(deep) 턴은 `main.modelSwitchGuard` 가 막고, 결정 없음 턴은 직전의 낮은 모델을 유지해 복귀의 캐시 재작성을 줄인다(§5 10b). 가벼운 세션에서 이득. `routeModel=false` 면 모델은 그대로, effort 만 조절 |
| 2 | **읽기는 밖에서** | `heavy` 인 일은 scout/expert 가 읽고 요약만 반환 |
| 3 | **주제가 바뀌면 분리** | `continuity` 낮은 실질 작업은 새 세션, 가벼운 작업은 서브에이전트 |
| 4 | **위험한 실행은 메인이, 확인을 거쳐** | 자동 위임하지 않는다 |
| 5 | **핸드백 상한 15줄** | |
| 6 | **올릴 모델이 없으면 추론을 올린다** | expert 는 품질 축 역할이라 티어가 메인 이상이어야 한다. 메인이 이미 최상위면 위임하지 않고 그 턴의 메인 effort 를 xhigh 로(이때 heavy 의 컨텍스트 보호는 포기; `apexEnabled` 를 켜면 fable expert 위임이 되살아남) |

## 8. 준수 레벨

| 레벨 | 이름 | 조건 |
|---|---|---|
| **L0** | 수동 | 스킬 문서만 설치. 모델이 §4·§6 프로토콜을 스스로 따름. 분류기 없음 |
| **L1** | 힌트 | 프롬프트마다 Jev 분류 + §5 결정 + §6.1 힌트 주입 + 결정 로그 |
| **L2** | 강제 | L1 + 메인 effort 적용 + Agent 호출의 model·effort 적용 + 로스터 역할 정의 제공 ← **참조 구현** |
| **L3** | 자동 위임 | L2 + 하네스가 직접 서브에이전트를 띄우고 핸드백을 주입 (이 버전 범위 밖, 규격만 예약) |

## 9. 하네스 매핑 (Claude Code 참조 구현)

| 규격 | Claude Code 훅/기능 |
|---|---|
| 분류 (§3) | `prompt.submit` 훅에서 `$.http.fetch` 로 Jev 호출. `$.session.messages()` 로 `recent` 구성 |
| 힌트 주입 (§6.1) | `prompt.submit` 의 `context` 블록 |
| 메인 effort (§5 10) | `turn.step` 의 `effort` 재작성 (턴의 첫 스텝에 적용, 이후 스텝 재사용) |
| 서브에이전트 model·effort (§5 11) | 힌트가 `model`·`effort` 를 알려 메인 모델이 Agent 호출에 직접 쓴다. `agent.spawn` 이 로스터 에이전트의 `model` 을 결정값으로 맞춘다. 도구 호출 입력은 고쳐 쓰지 않는다(§6.5) |
| 역할 로스터 (§4) | 플러그인 `agents/*.md` (frontmatter `model`, `effort`, `tools`) |
| 프로토콜 교육 (§6) | 플러그인 `skills/jao-protocol/SKILL.md` |
| 상태·로그 | `$.ui.status`, `$.ui.log`, `/jao` 명령 |
| 분류기 없음 | `$.model.classify` 로 kind 만 (신뢰도 없음 → 상향·제안만) |

다른 하네스(Codex, Cursor, 자체 에이전트)로 포팅하려면 (a) 프롬프트 제출 전 훅, (b) 모델에 숨은 지시를 붙일 방법, (c) 서브에이전트 생성 시 모델·effort 지정, (d) 선택: 턴별 effort 지정이 필요하다.

## 10. 호환성

질문 id·kind 이름·placement 이름은 **MAJOR** 변경 없이 바꾸지 않는다. 임계값·설명문은 MINOR.
