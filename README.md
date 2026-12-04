# JAO — Jev Agent Auto-Orchestration

> 의도 분류 모델 **Jev** 로 요청마다 *어디서 · 누가 · 어떤 모델 · 얼마나 깊게* 처리할지 자동으로 정해,
> 구독형 Claude 의 **토큰을 아끼고 메인 대화의 컨텍스트를 지키는** 표준과 Claude Code 참조 구현.

[English summary below](#english) · 표준 문서: [spec/JAO-SPEC.md](spec/JAO-SPEC.md) · 플러그인: [plugins/jao-orchestrator](plugins/jao-orchestrator/README.md) · 기존 라우터와 비교: [docs/COMPARISON.md](docs/COMPARISON.md)

---

## 왜 필요한가

구독형 Claude(Pro/Max) 사용자 대부분이 **Fable 같은 최상위 모델 하나로 모든 일을 처리** 합니다. 두 가지 손실이 생깁니다.

1. **토큰 소진** — 인사, 간단한 질문, 오타 수정에도 가장 비싼 모델과 깊은 추론을 씁니다.
2. **컨텍스트 오염** — 대화 주제와 무관한 질문, 저장소 전체를 읽는 조사가 메인 대화에 그대로 쌓여 성능이 떨어집니다.

JAO 는 요청을 **보내기 전에 200 ms 안에 분류** 하고, 가벼운 일은 가벼운 모델·낮은 추론으로, 많이 읽는 일과 주제가 다른 일은 **서브에이전트나 새 세션으로 분리** 해 요약만 받습니다. 메인 모델은 바꾸지 않습니다(프롬프트 캐시 보호). 분류 1회 비용은 약 $0.00008 입니다.

## 어떻게 동작하나

```
프롬프트 ─► Jev 분류 (1회 호출, 6개 질문 병렬, ~190 ms)
             kind(8종) · depth(0~3) · heavy · risky · prose · continuity
        ─► 라우팅 정책 ─► 배치 · 역할 · 모델 티어 · effort
        ─► 메인 모델에 숨은 힌트: "jao-orchestrator:worker 에 sonnet/high 로 위임하고 15줄 요약만 받으라"
        ─► 훅이 서브에이전트 호출의 model/effort 와 메인 effort 를 실제로 적용
```

| 요청 성격 (kind) | 기본 배치 | 담당 | 예 |
|---|---|---|---|
| `chat` 잡담·인사 | 메인, effort low | — | "고마워!" |
| `lookup` 사실 하나 | 메인, low (많이 찾아야 하면 scout) | scout | "VLOOKUP 쓰는 법" |
| `edit` 국소 수정·번역·요약 | 메인, low (여러 파일이면 worker/writer) | worker / writer | "이 문단 영어로" |
| `build` 새로 만들기 | **서브에이전트 위임** | worker (글이면 writer) | "이메일 인증 기능 추가해줘" |
| `analyze` 원인·비교·리뷰 | 메인, high (많이 읽으면 expert) | expert | "왜 500 에러 나지" |
| `research` 넓은 조사 | **백그라운드 서브에이전트** | scout | "규제 동향 조사해줘" |
| `plan` 설계·전략 | 메인, xhigh | — | "로드맵 같이 잡자" |
| `operate` 실행 | 메인 (위험하면 확인 먼저) | — | "prod DB 삭제해" |
| 주제가 바뀐 실질 작업 | **새 세션 권고** | — | 연속성 < 0.3 |

역할 로스터: `scout`(haiku/low, 읽기 전용) · `worker`(sonnet/medium) · `expert`(opus/high, 기존 파일 변경 금지·산출물은 새 파일) · `writer`(sonnet/medium, 한국어 문서 전담). 요청의 추론 깊이에 따라 티어와 effort 가 위아래로 움직입니다.

## 한국어 실측

`eval/prompts.ko.jsonl` 의 40개 프롬프트(개발·업무·글쓰기·개인, kind 당 5개)를 `jev-1.14.0` 에 보낸 결과 — [eval/report.ko.md](eval/report.ko.md):

| 지표 | 값 |
|---|---|
| kind 정확도 | **40/40 (100%)** |
| 기본 정책 배치 일치 | 40/40 |
| 평균 kind 신뢰도 | 0.98 |
| 지연 평균 / 최대 | 187 ms / 242 ms |
| 비용 | 40건 합계 $0.0032 (건당 $0.00008) |
| 라우팅 1회 비용 실측 | 2,116 토큰 = $0.000089 (짧은 요청 + 직전 4개) · 1,000회 $0.089 · 하루 100회면 월 약 $0.27 → [eval/cost-report.md](eval/cost-report.md) |
| 같은 40건을 영어 질문 세트로 | 39/40, 평균 신뢰도 0.97 → [eval/report.ko-prompts-en-set.md](eval/report.ko-prompts-en-set.md). 한국어 세트의 이점은 1건과 신뢰도 소폭 |
| 모델이 스스로 배정할 때 (CLAUDE.md 식 규칙) | 흔한 한 줄 규칙: haiku 75~78%, sonnet 88% (edit→worker, plan→expert 로 체계적 오배정). JAO 한국어 정의를 주면 두 모델 모두 100% → [eval/selfroute/](eval/selfroute/) |

기존 블로그들이 "한국어 분류 정확도 미확인"으로 남겨 둔 부분을 채웁니다. 질문 세트는 한국어 어미 단서('~해줘', '왜 ~한지', '조사해줘')를 포함해 작성했고, 영어 세트도 함께 제공합니다.

## 설치 (Claude Code 플러그인)

터미널 세션에서:

```
/plugin install jao-orchestrator --marketplace ysu7120-lab/Jev-Agent-auto-ocastration
```

데스크톱 앱: 프롬프트 옆 **+** → **Plugins** → **Add marketplace** 에 `ysu7120-lab/Jev-Agent-auto-ocastration` → **Add plugin**.
개발 중이라면 `claude --plugin-dir plugins/jao-orchestrator`.

설정은 `~/.claude/settings.json` 의 `pluginConfigs` 에 둡니다(마켓플레이스 설치 시 키는 `jao-orchestrator@jao`, `--plugin-dir` 는 `jao-orchestrator`):

```json
{
  "pluginConfigs": {
    "jao-orchestrator@jao": {
      "typesafeApiKey": "<console.typesafe.ai 에서 발급>",
      "locale": "ko"
    }
  }
}
```

키는 `typesafeApiKey` 대신 환경 변수 `TYPESAFE_API_KEY` 로 줘도 됩니다. TypeSafe 키가 없으면 Claude Code 내장 분류기로 동작하되 **권고와 상향만** 합니다(신뢰도가 없어 하향·강제는 하지 않음). 전체 옵션은 [플러그인 README](plugins/jao-orchestrator/README.md).

세션 안에서 `/jao status` · `/jao last` · `/jao stats` · `/jao band` · `/jao off`. 처음에는 `mode: "shadow"` 와 `recordStats: true` 로 두고 결정만 기록해 보는 것을 권합니다. 라우터는 아무것도 바꾸지 않고 원장(`~/.claude/jao/stats.jsonl`, 프롬프트 원문은 저장하지 않음)만 쌓습니다.

## 저장소 구성

```
spec/                         표준 (하네스 독립)
  JAO-SPEC.md                 규격 본문 (한국어) · JAO-SPEC.en.md 영어 요약
  intents.ko.json / .en.json  Jev 질문 세트 — 분류의 정의
  routing-policy.default.json 기본 라우팅 정책 — 결정의 정의
  vectors.json                준수 벡터 22개 — 어떤 구현이든 통과해야 함
plugins/jao-orchestrator/     Claude Code 참조 구현 (준수 레벨 L2)
  hooks/                      policy.ts(결정) · jev.ts(API) · jao-orchestrator.tsx(훅) · ui-text.ts(사용자용 문구) · generated.ts(spec 생성물)
  agents/                     scout · worker · expert · writer
  skills/jao/SKILL.md         메인 모델이 따르는 위임·핸드백 프로토콜
  tests/policy.test.ts        41개 테스트 (벡터 포함) — claude plugin test
eval/                         평가 — run_eval.py (--vectors / 라이브), prompts.ko.jsonl, report.ko.md
tools/sync_intents.py         spec JSON → generated.ts
docs/COMPARISON.md            jev-model-router 와의 비교
docs/DECISIONS.md             설계 결정 기록 (메인 모델 고정 · 로컬 분류기 미지원 · 상향 재시도 보류 · 측정 우선)
docs/MEASUREMENT.md           결과 측정 방향 (지표 · 기준선 · 3단계 방법)
docs/UI-REFERENCES.md         라우팅 결정을 보여 주는 UI 사례와 JAO 적용안
docs/VISIBILITY.md            서브에이전트 가시성: 지금 보이는 곳 · 기록 위치 · 연결 세션 매핑 설계안(보류)
docs/HARNESS-VS-PLUGIN.md     같은 JAO 를 플러그인 · 클래식 훅 · Agent SDK · 엔진 내장 중 어디에 구현하나
docs/ECOSYSTEM.md             awesome-jev 기준 유사 프로젝트 23개 비교와 JAO 에 추가할 것(우선순위)
tools/show_subagents.py       세션이 띄운 서브에이전트 기록(subagents/*.meta.json·jsonl) 뷰어
tools/session_cost.py         세션 비용 분해: 메인 vs 서브에이전트, "메인이 직접 했다면" 대비 절감 (예: eval/session-cost-example.md)
```

표준을 바꾸는 순서: `spec/*.json` 수정 → `python tools/sync_intents.py` → `claude plugin test plugins/jao-orchestrator` → `python eval/run_eval.py --vectors`.

## 다른 하네스로 포팅

JAO 는 Claude Code 전용이 아닙니다. 필요한 훅은 네 가지입니다: (a) 프롬프트 제출 전 가로채기, (b) 모델에 숨은 지시 붙이기, (c) 서브에이전트 생성 시 모델·effort 지정, (d) 선택: 턴별 effort. `spec/intents.*.json` 과 `routing-policy.default.json` 을 그대로 읽고 `vectors.json` 을 통과하면 "JAO 정책 준수"입니다. Python 참조 로직은 `eval/run_eval.py` 의 `decide()` 입니다.

## 로드맵

- **L3 자동 위임**: 메인 모델의 판단 없이 훅이 직접 서브에이전트를 띄우고 핸드백을 주입.
- **세션 도구 연동**: 데스크톱 앱의 세션 제안 카드를 `session` 배치에서 자동으로 띄우기.
- **운영 지표**: 세션당 메인 출력 토큰·위임 횟수·힌트 번복률을 `/jao stats` 로.
- **영어 평가 세트** `eval/prompts.en.jsonl`.

## 라이선스

MIT. 분류 백엔드 [Jev](https://typesafe.ai/blog/introducing-system-one-models-and-jev) 는 TypeSafe AI 의 서비스입니다. 이 프로젝트는 [claude-code-templates 의 jev-model-router](https://www.aitmpl.com/component/mods/productivity/jev-model-router) 에서 fail-open·비대칭 임계값·메인 모델 고정 원칙을 이어받았습니다.

---

## English

**JAO (Jev Agent Auto-Orchestration)** is a harness-independent standard, plus a Claude Code reference plugin, for routing every request by intent. One Jev call (~190 ms, ~$0.00008) answers six questions — kind of work (8 classes), reasoning depth, reading load, risk, prose vs code, topic continuity — and a published policy turns them into a **placement** (main loop, roster subagent, background subagent, or a new session), a **role** (scout / worker / expert / writer), a **model tier** and an **effort**. The main model is never swapped mid-session (prompt cache); heavy and off-topic work leaves the main context and returns as a 15-line summary.

Compared with the existing `jev-model-router` (which picks only model and effort with coding-shaped criteria), JAO adds placement and context protection, a general-purpose Korean-first taxonomy with an English set, a four-role roster, subagent effort enforcement, 22 conformance vectors and a live eval harness. On 40 Korean prompts across dev, business, writing and personal domains, Jev classified 40/40 kinds correctly with mean confidence 0.98.

Install: `/plugin install jao-orchestrator --marketplace ysu7120-lab/Jev-Agent-auto-ocastration`, then set `typesafeApiKey` under `pluginConfigs["jao-orchestrator@jao"]` (set `locale` to `en` for the English question set). Spec: [spec/JAO-SPEC.en.md](spec/JAO-SPEC.en.md).
