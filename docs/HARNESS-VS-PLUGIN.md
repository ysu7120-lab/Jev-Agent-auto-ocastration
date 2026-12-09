# 플러그인(mod) vs 하네스 자체 수단 — 같은 JAO 를 어디에 구현하나

질문(2026-12-02): "이 기능을 Claude 의 메인 하네스 형태로 쓰면 플러그인 없이도 충분히 적용 가능할 것이다. 플러그인과 하네스 구현의 차별점은?"

**짧은 답**: 맞다. JAO 의 L1(분류 + 힌트)과 L2 의 서브에이전트 부분은 플러그인 없이 Claude Code 의 공식 설정 훅만으로 구현된다. 플러그인이 더 하는 것은 **메인 턴의 effort 조절, 화면(밴드·패널·상태 줄), `/jao` 명령, 인프로세스 상태** 네 가지다. 그리고 JAO 의 핵심 가치인 질문 세트·정책·준수 벡터는 어느 쪽에도 속하지 않는 **규격** 이라, 구현 방식은 바꿔 끼울 수 있다.

근거: 이 빌드(2.1.330)의 엔진 타입 선언(`ClassicResultFields`, `PreToolUseResult`), 공식 문서 [hooks](https://code.claude.com/docs/en/hooks) · [statusline](https://code.claude.com/docs/en/statusline) · [mods](https://code.claude.com/docs/en/plugins/mods/overview) · [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) · [model-config](https://code.claude.com/docs/en/model-config). 2026-12-02 확인.

## 1. 다섯 가지 구현 자리

| | A 설정·프롬프트만 | B 클래식 훅 | C 플러그인(mod) — 현재 | D Agent SDK 자체 하네스 | E 엔진 내장 |
|---|---|---|---|---|---|
| 무엇으로 | CLAUDE.md + 스킬 + `.claude/agents/*.md` | `settings.json` 의 `hooks` 가 실행하는 스크립트 + B 의 전부 | 인프로세스 TypeScript 훅 모듈 | `query()` 를 부르는 내 프로그램 | Anthropic 이 Claude Code 에 넣음 |
| 분류기 호출 | 없음(모델이 스스로 판단) | `UserPromptSubmit` 스크립트가 Jev 호출 | `prompt.submit` 에서 `$.http.fetch` | 내 코드가 `query()` 전에 호출 | 내부 |
| 힌트 주입 | 스킬 문서로만 | `additionalContext` ✓ | `context` 블록 ✓ | 프롬프트에 직접 ✓ | 내부 |
| 서브에이전트 model·effort | frontmatter 기본값만 | `PreToolUse` 의 `updatedInput` ✓ (도구 스키마로 검증) | `tool.call`·`agent.spawn` ✓ | `agents` 정의 + 훅 ✓ | 내부 |
| **메인 턴 effort** | ✗ (`/effort` 수동) | **✗** 바꿀 이벤트 없음 | `turn.step` ✓ | `effort` 옵션 ✓ (턴마다) | 내부 |
| 메인 모델 교체 | ✗ | ✗ (`PreModelSwitch` 는 차단만) | `turn.step` ✓ (기본 off) | `model` 옵션 ✓ | 내부 |
| 직전 맥락(recent) | ✗ | `transcript_path` 읽기 ✓ (비동기 기록이라 약간 늦을 수 있음) | `$.session.messages()` ✓ | 내가 가진 대화 ✓ | 내부 |
| 화면 | ✗ | `statusLine` 스크립트가 **파일을 읽어** 표시(간접) | 상태 줄·밴드·패널·도구 행 ✓ | 내 UI ✓ | 내부 |
| 명령 | `.claude/commands/*.md` 프롬프트 명령 | 같음 | `$.command.register` ✓ | 내 UI | 내부 |
| 상태 보존 | ✗ | 파일 | `$.store`, `$.state` | 내 코드 | 내부 |
| 지연 | 0 | 프로세스 1개 기동 + Jev ≈ 100 ms + 200 ms | Jev 200 ms | Jev 200 ms | — |
| 계약 안정성 | 공식 | **공식 문서화, 오래됨** | 타입 파일 머리말이 "EARLY ACCESS: this surface may change between releases without notice" | 공식 SDK | — |
| 설치 | 파일 복사 | `settings.json` 수정 + 스크립트 + agents 복사 | `/plugin install` 한 줄 | 앱 배포 | 없음 |
| 어디서 도나 | 모든 곳 | CLI·데스크톱·`claude -p`·SDK | 터미널 2.1.287+, 데스크톱, `claude -p`(그리기 제외) | 내 환경 | — |
| 다른 하네스로 이식 | 문서라 가능 | 훅 있는 하네스면 거의 그대로 | Claude Code 전용 | 하네스 그 자체 | — |

## 2. 축별로 본 차별점

**1) 할 수 있는 일의 경계.** 클래식 훅으로 못 하는 것은 정확히 하나, **메인 턴의 effort·모델** 이다. `UserPromptSubmit` 은 맥락을 붙이고 막을 수만 있고, `PreModelSwitch` 는 모델 교체를 막을 수만 있다(엔진 타입 `ClassicResultFields` 에 그 외 필드가 없다). JAO 의 절감 중 "chat·lookup·edit 턴에서 메인 effort 를 low 로"는 플러그인(또는 SDK)에서만 된다. 서브에이전트 쪽은 둘 다 된다: `PreToolUse` 의 `updatedInput` 이 "도구 인자를 통째로 바꾸고 스키마로 검증"하므로 Agent 호출의 `model`·`effort` 를 쓸 수 있다. 단, auto mode 에서는 훅이 입력을 바꾼 호출이 실행되지 않는다(D-016, 2026-12-09 확인). 그래서 플러그인 0.8.3 은 입력을 고쳐 쓰지 않고 `agent.spawn` 에서 로스터 에이전트의 모델만 맞춘다; 클래식 훅 구현도 auto mode 에서는 힌트로 알리는 방식만 쓸 수 있다.

**2) 보이는 것.** 클래식 훅은 화면이 없다. `statusLine` 은 "stdin 의 세션 JSON 을 받아 stdout 에 찍는 것"을 보여 주는 표시 전용이라, 훅이 결정을 파일에 쓰고 상태 줄 스크립트가 읽는 우회가 최선이다. [UI-REFERENCES.md](UI-REFERENCES.md) 의 밴드·패널·도구 행 장식은 플러그인에서만 된다.

**3) 안정성과 수명.** 클래식 훅은 수년째 공식 문서에 있는 계약이고 34개 이벤트가 문서화돼 있다. 플러그인 API 는 이 빌드의 타입 파일이 스스로 "얼리 액세스, 릴리스 사이에 예고 없이 바뀔 수 있다"고 적는다. 2.1.287 전에는 환경 변수로 켜야 했고(jev-model-router 가 그 시절 물건), 지금은 기본 on 이다. **오래 가야 하는 표준의 참조 구현으로는 클래식 훅이 더 보수적인 선택** 이고, 플러그인은 더 많은 것을 더 빨리 한다.

**4) 지연과 비용.** 클래식 훅은 이벤트마다 프로세스를 띄운다(Windows 에서 Python 기동 60–120 ms). Jev 200 ms 에 더해져도 체감 범위 안이다. 플러그인은 인프로세스라 그 몫이 없다. 토큰 비용은 같다. 둘 다 사용자 프롬프트를 Jev 로 보낸다.

**5) 설치·이식.** 플러그인은 `/plugin install` 한 줄이고, 로스터 에이전트·스킬·훅이 한 묶음으로 따라온다. 클래식 훅은 `settings.json` 편집 + 스크립트 + `.claude/agents/` 복사 세 조각이다. 대신 클래식 훅 묶음은 **훅이 있는 다른 하네스** 로 거의 그대로 옮길 수 있고, Agent SDK 하네스에서도 같은 스크립트가 돈다(SDK 는 `UserPromptSubmit`·`PreToolUse` 훅을 받는다).

**6) Windows.** 클래식 훅의 셸 폼은 Git Bash 가 있으면 그걸, 없으면 PowerShell 을 쓰고, exec 폼은 `.cmd`/`.bat` 셔틀이 아닌 실제 `.exe` 가 필요하다. 플러그인은 이 문제가 없다. 한국 사용자 비중을 생각하면 클래식 훅 참조 구현은 `python` 실행 파일 경로를 명시하는 쪽이 안전하다.

**7) 권한.** 둘 다 `disableAllHooks` 나 관리형 설정(`allowManagedHooksOnly`)에 막힌다. 차이 없음.

## 3. "메인 하네스에 넣는다"의 두 뜻

- **내 하네스(Agent SDK)**: `query(prompt, { model, effort, agents, hooks })` 라서 JAO 는 가장 쉽게 들어간다. Jev 를 `query()` 전에 부르고 결과를 `model`·`effort` 에 넣으면 끝이다. 잃는 것은 Claude Code 의 UI·슬래시 명령·플러그인 생태계·데스크톱 앱이고, API 키로 과금된다(구독 로그인 불가). 즉 "구독 사용자의 토큰 절약"이라는 JAO 의 원래 동기와는 다른 사용자다.
- **Claude Code 자체(E)**: 지금 설정만으로 되는 라우팅은 `opusplan`(플랜/실행 모드로 분기), `ultrathink`(그 턴 effort 상승), 에이전트 frontmatter(정적 기본값)뿐이고 **프롬프트 내용으로 모델을 고르는 내장 기능은 없다.** Anthropic 이 넣는다면 그것이 최선이고, 그때 가치가 남는 것은 플러그인이 아니라 `spec/` 이다. 질문 세트·정책·벡터는 어느 구현이든 그대로 쓸 수 있도록 하네스 독립으로 둔 이유가 이것이다.

## 4. 검증: 플러그인 vs "사용자가 하네스에 직접 적은 배정 규칙"

비교 기준(2026-12-03 에 확정): JAO 플러그인과, **다른 사용자들이 지금 하는 방식** — CLAUDE.md 나 에이전트 `description` 에 "이런 질문이면 서브에이전트를 어떤 모델로"라고 적어 두고 모델이 스스로 배정하게 하는 것. (JAO 를 클래식 훅으로 옮긴 경우가 아니다. 그 경우는 정의가 같은 규격에서 오므로 아래 결과가 그대로 적용된다.)

**주장 1. "직접 적는 방식은 커스텀하고 설정을 배워야 하지만, 플러그인은 설치만으로 끝난다."** → **맞다.**
직접 하려면 사용자가 (a) 분류 체계를 스스로 설계하고, (b) `.claude/agents/*.md` 를 frontmatter(`model`, `effort`, `tools`) 규칙에 맞춰 쓰고, (c) CLAUDE.md 에 배정 규칙을 적고, (d) 모델이 규칙을 지키는지 지켜보며 문구를 고쳐야 한다. 아래 실험이 보여 주듯 (a)와 (c)의 품질이 결과를 좌우하는데, 좋은 정의를 쓰는 일 자체가 학습을 요구한다. 플러그인은 분류 체계·정의·역할 로스터·프로토콜을 한 묶음으로 설치하고, 사용자가 추가로 주는 것은 TypeSafe 키 하나다.

**주장 2. "직접 적은 규칙은 한국어 정의가 없어 모호한 경우가 많고, 플러그인은 한국어 정의로 배정 정확도가 오른다."** → **맞다.**
실험으로 확인했다([eval/selfroute/](../eval/selfroute/)). 같은 한국어 요청 40개(기대 담당: direct 25 · scout 5 · worker 5 · expert 5)를 두 규칙으로 모델에게 배정시켰다. 규칙 A 는 사용자가 흔히 CLAUDE.md 에 적는 한 줄("조사·검색·자료 수집이면 scout(haiku), 코드나 문서를 만드는 일이면 worker(sonnet), 분석·리뷰·원인 파악이면 expert(opus), 그 밖의 간단한 요청은 direct"), 규칙 B 는 JAO 의 한국어 정의(`spec/intents.ko.json` 의 설명문)를 같은 네 담당에 붙인 것이다. 모델은 haiku 5.5 와 sonnet 5.5, 각 2회.

| 배정 방식 | 정확도 | 2회 반복 일치 | 틀린 유형 |
|---|---|---|---|
| 규칙 A (한 줄) · haiku | 78%, 75% | 37/40 | 번역·이름 바꾸기·문구 다듬기·표 변환·README 정리(edit) → worker, 로드맵·구조·전략·우선순위·설계 논의(plan) → expert, npm 업데이트·폴더 정리(operate) → worker, DB 비교 → scout |
| 규칙 A (한 줄) · sonnet | 88%, 88% | 40/40 | edit 5건 전부 → worker |
| **규칙 B (JAO 한국어 정의)** · haiku | **100%, 100%** | 40/40 | — |
| **규칙 B (JAO 한국어 정의)** · sonnet | **100%, 100%** | 40/40 | — |
| Jev + JAO 한국어 정의 (플러그인 실제 경로) | **100%, 100%** (2회) | 40/40 | — ([report.ko.md](../eval/report.ko.md), [selfroute/jev_rerun.md](../eval/selfroute/jev_rerun.md)) |

한 줄 규칙의 오류는 무작위가 아니라 **체계적** 이다. "문서를 만드는 일"이 "고치는 일"을 삼키고(edit → worker), "분석"이 "방향 정하기"를 삼키며(plan → expert), 실행 작업은 어디에도 없어 worker 로 간다. 그래서 짧은 수정·번역 요청까지 서브에이전트로 보내 토큰과 시간을 더 쓰고, 설계 논의를 메인 대화 밖으로 내보내 맥락을 잃는다. JAO 의 정의는 "주제가 아니라 해야 하는 일의 성격", 어미 단서, 섞인 요청의 결정 규칙을 적어 두어 두 모델 모두에서 0건 오류가 됐다.

정의의 효과와 분류기의 효과를 나누면: 정확도를 올린 것은 **정의(규격)** 이고, Jev 가 더하는 것은 메인 모델의 토큰·주의를 쓰지 않고 190 ms 에 같은 결과를 보정된 신뢰도와 함께 내는 것이다. 모델이 규칙을 적용할 때의 비용은 결정 1건당 약 1,500 토큰(추정)이라 sonnet 이면 약 $0.003, Fable 이면 약 $0.015 이고, Jev 는 $0.00009 다. 영어 질문 세트로 같은 40건을 Jev 에 보내면 39/40 이다([report.ko-prompts-en-set.md](../eval/report.ko-prompts-en-set.md)): 한국어 세트의 이점은 Jev 에서는 1건이지만, **모델이 스스로 배정하는 하네스에서는 정의가 있느냐 없느냐가 12–25%p** 를 가른다.

## 5. 결론과 제안

| 상황 | 권장 |
|---|---|
| 데스크톱 앱·CLI 사용자, 전체 기능(메인 effort·화면·명령) | **플러그인(C)** — 지금 구현 |
| 오래 가는 참조 구현, 다른 하네스 이식, `claude -p`·SDK 파이프라인 | **클래식 훅(B)** — 두 번째 참조 구현으로 추가할 가치가 있음 |
| 자체 제품·서비스에 내장 | **Agent SDK(D)** — spec 의 `decide()` 를 그대로 옮기면 됨 |
| 코드 없이 당장 | **A** — 스킬 §6 의 수동 분류표. L0 |

제안: `harness/classic-hooks/` 에 B 를 추가한다. 구성은 `jao_hook.py`(UserPromptSubmit: Jev 호출 → `additionalContext` 힌트; PreToolUse(Agent): `updatedInput` 으로 model·effort), `statusline.py`(마지막 결정 표시), `settings.example.json`, 그리고 플러그인의 `agents/`·`skills/` 를 그대로 복사. 정책 로직은 `eval/run_eval.py` 의 Python `decide()` 를 재사용하므로 새로 쓰지 않는다. 준수 레벨은 **L2−(메인 effort 제외)** 로 표기한다.
