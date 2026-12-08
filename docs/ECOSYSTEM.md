# Jev 생태계 안의 JAO — awesome-jev 기준 유사 프로젝트 비교와 제안

조사일 2026-12-03. 출처: [yibie/awesome-jev](https://github.com/yibie/awesome-jev) (2,666 스타, 2026-12-01 갱신). 카테고리 파일 4개(Classification & Routing 82, Agent Decisions 71, Infra/SDKs 141, Discussions 118)에서 코딩 에이전트·라우팅·오케스트레이션 관련 후보 109개를 뽑고, 그중 23개의 README 를 조사 에이전트 3개가 읽었다. 스타·최근 커밋은 14개를 GitHub API 로 직접 확인했다("확인"). 나머지 수치는 README 요약을 거친 것이라 인용 전 원문 확인이 필요하다("보고").

## 1. 지도 — JAO 와 같은 자리에 있는 것들

### A. Claude Code 플러그인·훅형 라우터 (JAO 와 같은 형태)

| 프로젝트 | 정하는 것 | 방식 | JAO 와 다른 점 | 활성도 (확인) |
|---|---|---|---|---|
| [Ruivalim/decision-router](https://github.com/Ruivalim/decision-router) | 모델 (haiku/sonnet/opus) | CLI + Claude Code 명령 + Pi 확장. choice, **순서 뒤집은 choice(평균)**, 0–4 복잡도 score 를 병렬 3개. 복잡도 하한을 코드에 둠. minConfidence 0.3 | 훅이 아니라 명령이라 자동 적용이 없다. 배치·effort 없음 | 0 스타, 2026-10-04 |
| [Yaxin9Luo/spending-effort-with-jev](https://github.com/Yaxin9Luo/spending-effort-with-jev) | 턴별 effort, 서브에이전트 effort 상한 | 훅으로 그 턴의 effort 덮어씀. 분포 70% 이상이 한 단계 이상 떨어진 쪽일 때만 전환, **임계값을 10회 응답 후 자동 조정**, 같은 메시지 재질문 안 함, `/effort-ledger`, 상태줄 게이지, `zh` 옵션 | effort 만. 모델·배치 없음. 중국어 평가 포함 | 7 스타, 2026-10-15 |
| [trungnt13/claude-system1](https://github.com/trungnt13/claude-system1) | 요청별 effort | "선택된 모델 요청 전" 훅. 과제·지침·최근 대화·현재 effort 를 보내고 선택지 중 하나. 실패 시 기존 effort 복원, 지수 쿨다운 | effort 만. 신뢰도 임계값 없음 | 0 스타 (보고) |
| [shimo4228/jev-skill-router](https://github.com/shimo4228/jev-skill-router) | 적합한 **스킬** | `UserPromptSubmit` 클래식 훅. 기본 **shadow 모드**(로그만). 2단계 choice + noul 게이트 0.30. 결정 로그에 프롬프트 해시·길이·**질문 문구 해시** 만 저장. 일본어로 측정, 임계값 미보정이라 밝힘 | 스킬 선택이지 모델·배치가 아님 | 23 스타, 2026-10-10 |
| [BillionsBobby/JevRouter](https://github.com/BillionsBobby/JevRouter) | 모델·서브에이전트·스킬·MCP 도구·CLI·플러그인을 **한 후보 집합** 으로 | CLI/SDK/HTTP/MCP. 정책 임계값 미달이면 `no_decision`. 권한·가용성·위험은 하드 필터. 추가 전용 영수증 + 로컬 대시보드. **"CJK 는 되지만 점수가 낮아 영어가 안전"** 이라고 명시 | 훅 자동 적용이 아니라 에이전트가 호출하는 도구. 배치 개념은 있으나 실행은 에이전트 몫 | 475 스타, 2026-11-29 |

### B. 프록시형 라우터 (`ANTHROPIC_BASE_URL` 을 가로챔)

| 프로젝트 | 정하는 것 | 특징 | 측정 | 활성도 (확인) |
|---|---|---|---|---|
| [gargpratyush/jev-router](https://github.com/gargpratyush/jev-router) | 4티어(Fast/Balanced/Strong/Long) → CLI 별 모델 | 새 턴당 Jev 1회, 도구 루프는 티어 유지, 메인·서브 분리. **큰 대화에서 캐시 낭비가 더 큰 하향은 거부** | 수치 없음 | **677 스타**, 2026-09-19 |
| [adarshmishra07/jcm-router](https://github.com/adarshmishra07/jcm-router) | 모델 + effort 5단, 서브에이전트 별도 | model/effort choice + `is_followup` noul(0.55). `switchPaysOff`(전환 비용 차 $0.25 이하만), 100K 컨텍스트 게이트, 크래시 3회면 passthrough, `report`/`tune` 로 로그 재생 | **초기 버전은 309건에서 손해($106.73 vs $87.19)** 를 공개. 현재 순절감 없음 | 9 스타, 2026-09-17 |
| [ruban-24/switchboard](https://github.com/ruban-24/switchboard) | 티어 + effort, 대화당 1회 고정 | 분류 중앙값 0.55 s, 1,000건당 $0.62 | 절감 수치 없음 | 18 스타, **2026-10-22 아카이브** |
| [xinyao27/jevonian](https://github.com/xinyao27/jevonian) | route(plan/execute/utility/chat)·모델·thinking·provider | Jev 입력에 세션 상태 스냅샷(연속 에러 수, 컨텍스트 여유, **캐시 전환 페널티**, 쿼터, 캐시 적중률) | 통제 실험 아님이라 명시 | 30 스타, 2026-10-09 |
| [WXK-AI/jev-opus](https://github.com/WXK-AI/jev-opus) | effort 만, 모델은 Opus 고정 | 시작 시 분류 + **매 도구 배치 후 로컬 증거(도구 에러·테스트 실패)로 재결정**, 다운그레이드는 긍정 증거 필요. effort 를 메시지 문장으로 넣어 프리픽스 보존 | 캐시 읽기 24.5k→32.3k 관측 | 19 스타, 2026-10-10 |
| [JevAgentHarness](https://github.com/JevAgentHarness/JevAgentHarness) | strong/fast 2티어 + effort, **스텝마다** | p(hard) ≥ 0.75 면 strong. shadow/guard/acting 모드. 위험 명령 탐지 | **Terminal-Bench 2.0**: mini-swe-agent 비용 −64% 성공률 66.2→63.5, pi −31%/52.7→56.8, Terminus-2 비용 +27%(inconclusive). 신뢰구간 넓음 | 94 스타, 2026-10-16 |

### C. 컨텍스트 관리 (JAO 의 "컨텍스트 보호"와 보완 관계)

| 프로젝트 | 하는 일 | JAO 와의 관계 | 활성도 (확인) |
|---|---|---|---|
| [tamaratran/fast-jev-compaction](https://github.com/tamaratran/fast-jev-compaction) | 압축 요약 대신 Jev 가 불필요하다고 한 도구 호출·결과만 삭제 (`session.compact` 함수 훅, noul 2개, keep 0.5) | 같은 세션 병용 가능. 역할 안 겹침 | **8,042 스타**, 2026-09-18 |
| [tamaratran/jev-pruner](https://github.com/tamaratran/jev-pruner) | 긴 Bash 출력을 모델이 보기 전에 줄 단위로 줄임 (`tool.call` 훅). 76k자→4k자 사례 | 병용 가능. 핸드백 축소 설계에 참고 | 171 스타, 2026-09-30 |
| [yottayoshida/lossless-compaction](https://github.com/yottayoshida/lossless-compaction) | 오래된 도구 결과를 파일로 옮기고 id 로 되읽음. 정답 102 vs 96 (108문항, 보고) | 병용 가능. Jev 없이도 동작 | 보고 |
| [compozy/yoshi](https://github.com/compozy/yoshi) | 프록시가 불필요한 대화 구간 생략 | 입력 −34% 대신 39.8 s→210.5 s 로 느려짐. 아이디어만 | 보고 |

### D. 인프라·품질 도구

| 프로젝트 | 하는 일 | JAO 에서의 쓰임 | 활성도 (확인) |
|---|---|---|---|
| [lawrence3699/jev-style](https://github.com/lawrence3699/jev-style) | 0.8B/2B 로컬 결정 모델을 **`/v1/systemone` 호환** 으로 서빙. JevBench 0.8B 64.1%, 2B 74.9% vs 호스팅 Jev 86.6% (보고) | D-002(로컬 분류기 미지원)를 지키면서 `typesafeBaseUrl` 로 꽂을 수 있는 후보. 스모크 테스트와 임계값 재보정 필요 | 140 스타, 2026-11-04 |
| [simota/tenbin](https://github.com/simota/tenbin) | 질문 린트(복합질문·state 경로 누락·토큰 예산), 라벨로 임계값 보정 | `spec/intents.ko.json` 린트에 바로 사용 가능(오프라인·무료) | 5 스타, 2026-11-18 |
| [gecm0/jev-mod](https://github.com/gecm0/jev-mod) | 엔진에 `$.jev` 를 추가해 다른 mod 가 공유 | 선택 어댑터 후보. 3커밋·0스타라 의존은 이르다 | 보고 |
| [Yeachan-Heo/oh-my-claudecode](https://github.com/Yeachan-Heo/oh-my-claudecode) | 다중 에이전트 오케스트레이션 + 선택적 Jev 판정(shadow/active/off) | 모델 라우팅 판정이 겹쳐 병용 시 충돌 가능(추정). shadow 모드 패턴 참고 | 보고 (41k 스타) |
| [Kiln: autoresearch 로 Jev 최적화](https://kiln.tech/blog/auto_optimizing_jev_with_autoresearch) | 모델 고정, 입력 구성을 자동 최적화해 오류 절반·비용 1/7 | 라벨 6만 건 규모라 당장은 원칙만: "문구보다 입력 구성, 노이즈 넘는 이득만 채택" | 블로그 |

## 2. JAO 와의 차이

**조사 범위에서 JAO 만 하는 것** (23개 README 기준):
- **배치**(메인/서브에이전트/백그라운드/새 세션)와 **역할 로스터** 를 정하고, 힌트·메인 effort·서브에이전트 model/effort 를 **한 플러그인** 에서 적용. 다른 곳은 모델이나 effort 중 하나, 또는 스킬 선택만 한다. BillionsBobby/JevRouter 가 후보 집합에 서브에이전트를 넣지만 실행은 에이전트에게 맡긴다.
- 질문 6개를 **한 번의 호출** 에 묶는다. 가장 가까운 것이 decision-router 의 3개 병렬.
- **한국어 질문 세트와 실측**(40/40). BillionsBobby 는 CJK 점수가 낮다고 영어를 권하고, jev-skill-router 는 일본어로 재되 임계값을 보정하지 못했다고 적었다.
- 하네스 독립 **규격 + 준수 벡터 + 두 구현(TS·Python)**. 다른 곳은 구현만 있다.
- 핸드백 15줄 상한, 주제 전환 감지(continuity).

**남이 더 잘하는 것**:
- **정직한 측정**: JevAgentHarness 는 Terminal-Bench 2.0 수치(성공률이 떨어진 설정 포함)를, jcm-router 는 손해 본 버전($19.53 손실)을 README 에 적었다. JAO 는 분류 정확도와 작업 단위 비용·품질을 [MEASUREMENT.md](MEASUREMENT.md) 에 적는다(D-004).
- **shadow 모드**: jev-skill-router·OMC·JevAgentHarness 는 "동작을 바꾸지 않고 로그만" 모드를 기본 또는 옵션으로 둔다.
- **캐시 비용을 돈으로 계산한 전환 게이트**: jcm-router `switchPaysOff`, jevonian 의 캐시 전환 페널티, gargpratyush 의 "캐시 낭비 큰 하향 거부".
- **안전 장치**: 전환 횟수 상한·안정 턴(Jev-Auto-Router), 크래시 3회 후 passthrough(jcm-router), 실패 시 effort 복원과 지수 쿨다운(claude-system1).
- **결정 기록**: 프롬프트 해시·길이·질문 문구 해시(jev-skill-router), 추가 전용 영수증 + 로컬 대시보드(JevRouter), `/effort-ledger` 수락률(spending-effort).
- **증거 기반 재결정**: jev-opus 는 도구 에러·테스트 실패를 보고 effort 를 올리고, 긍정 증거 없이는 내리지 않는다.
- **위치 편향 제거**: decision-router 의 순서 뒤집은 choice 평균 (jev_sim 의 `KC_JEV_ORDER_CHECK` 와 같은 아이디어인데 JAO 에는 아직 없다).
- **임계값 자동 보정**(spending-effort-with-jev) 과 **질문 린트**(tenbin).

## 3. JAO 에 추가할 것 — 우선순위

| 순위 | 제안 | 근거(출처) | 비용 | 메모 |
|---|---|---|---|---|
| **P0-1** | `mode: shadow / active / off` 옵션. shadow 는 분류·결정·로그만 하고 힌트·effort 를 적용하지 않는다 | jev-skill-router, OMC, JevAgentHarness | 작음(훅 분기) | D-004 "측정 전에는 주장하지 않는다"와 맞물림. 첫 1주 기본값 후보 |
| **P0-2** | 결정 기록에 **질문 세트 해시·정책 버전·프롬프트 해시·길이** 를 남긴다. 사용자 텍스트는 저장하지 않음 | jev-skill-router, JevRouter 영수증 | 작음 | MEASUREMENT 단계 1 의 `stats.jsonl` 스키마에 반영 |
| **P0-3** | 서브에이전트 라우팅 안전 장치: 같은 턴 전환 상한 1회, resume 된 에이전트는 모델 유지, Jev 연속 실패 3회면 그 세션은 passthrough | Jev-Auto-Router, jcm-router | 작음 | 비대칭 임계값 위에 얹는 규칙 |
| **P1-1** | **저신뢰(kind 신뢰도 < 0.6)일 때만** 옵션 순서를 뒤집어 두 번째 호출 후 확률 평균 | decision-router, jev_sim `KC_JEV_ORDER_CHECK` | 호출 비용 2배는 경계 사례에만 | "git rebase vs merge"(0.50) 같은 사례가 대상 |
| **P1-2** | tenbin 린터를 `spec/intents.ko.json`·`en` 에 돌리고 결과를 `eval/` 에 기록 | tenbin | 0(오프라인) | 복합 질문·state 경로 누락 점검 |
| **P1-3** | 힌트 번복률로 **임계값 자동 보정**(옵트인). 번복이 잦은 kind 의 `delegateWhen` 임계값을 올림 | spending-effort-with-jev | 중간 | P0-2 결정 기록이 전제 |
| **P1-4** | 증거 기반 재결정의 실패 기준 후보: "같은 턴에서 도구 오류 2회 이상 또는 테스트 실패 보고" → 서브에이전트 effort 한 단계 상향, 하향은 통과 증거가 있을 때만 | jev-opus | 중간 | **D-003 보류의 재검토 입력**. 기준이 정의됐으므로 측정 후 판단 |
| **P2-1** | jev-style 을 `typesafeBaseUrl` 호환 서버로 스모크 테스트하고, 통과하면 "로컬 서버 사용법" 문서 추가. 정확도 차이(64 vs 87%)만큼 임계값 재보정 | jev-style | 중간 | D-002 는 유지(플러그인 밖) |
| **P2-2** | 병용 가이드: jev-pruner(도구 출력 축소), lossless/fast-jev-compaction(압축) 과 JAO 를 함께 쓸 때의 역할 분담. OMC 와는 충돌 가능 명시 | 각 README | 문서만 | |
| **P2-3** | **awesome-jev 에 JAO 제출** (Classification & Routing, `agent: claude-code`, `type: plugin`). 제출 형식이 README 에 있다 | awesome-jev | 작음 | 한국어 실측과 규격이 차별점 |
| **P2-4** | 한국어 40건 평가 세트를 JevBench 형식의 공개 벤치마크로 내놓기 | JevBench, BillionsBobby 의 CJK 언급 | 중간 | 생태계에 없는 한국어 데이터 |

**채택하지 않을 것**: 프록시 형태(`ANTHROPIC_BASE_URL` 점유, 플러그인과 충돌, switchboard 는 이미 아카이브), jev-mod 의존(초기), yoshi 식 대화 생략(지연 5배).

## 4. 확인하지 못한 것

- 다른 프로젝트의 Jev 질문·옵션 설명 원문(대부분 README 에 없음). jcm-router `src/routing-policy.ts` 와 JevAgentHarness 결정 지점 설정은 원문을 읽을 가치가 있다.
- 보고된 수치(Terminal-Bench, lossless-compaction 정답 수 등)는 README 요약 경유라 인용 전 원문 확인 필요.
- jev-style 의 응답 필드가 JAO 의 `parseAnswers` 와 그대로 맞는지는 실제 호출로만 확인된다.
