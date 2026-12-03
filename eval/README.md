# eval — JAO 평가

두 가지를 측정한다.

1. **정책 준수** — `spec/vectors.json` 의 22개 벡터를 Python 참조 로직(`run_eval.py` 의 `decide()`, TS `policy.ts` 의 1:1 미러)으로 통과하는지.
2. **분류 정확도** — `prompts.<locale>.jsonl` 의 프롬프트를 실제 Jev 에 보내 kind 정확도·혼동 행렬·배치 일치율·신뢰도·지연·비용을 측정하고 `report.<locale>.md` 로 남긴다.

```powershell
python eval/run_eval.py --vectors
```

```powershell
python eval/run_eval.py --env-file .env --locale ko
```

`TYPESAFE_API_KEY` 는 환경 변수 또는 `--env-file`(`.env` 형식)로 준다. 키는 읽기만 하고 출력하지 않는다. 옵션: `--limit N`, `--model jev-1.14.0`, `--base-url`, `--policy <json>`, `--out <path>`.

## 라우팅 비용 실측

```powershell
python eval/run_cost.py --env-file .env --repeats 3
```

프롬프트 길이(2자~12,000자)·직전 맥락 포함 여부·로케일(ko/en)별로 Jev 를 실제 호출해 `usage.input_tokens` 와 지연을 재고 `cost-report.md` / `cost-report.json` 으로 남긴다. 2026-12-02 결과: 질문 세트 고정 1,912 토큰(en 1,407), 직전 4개 +193, 1,000자당 +697, 일반 턴 2,116 토큰 = $0.000089, 지연 190~240 ms. 상세: [cost-report.md](cost-report.md).

## 프롬프트 파일 형식

한 줄에 JSON 하나. `#` 로 시작하는 줄은 주석.

```json
{"text": "회원가입 API에 이메일 인증 기능 추가해줘", "kind": "build", "placement": "delegate"}
{"text": "이 함수 왜 느려?", "kind": "analyze", "placement": "inline", "recent": ["이 함수 리팩터링해줘"]}
```

- `kind` 필수 — 기대 분류.
- `placement` 선택 — 기본 정책에서 기대하는 배치. 적힌 항목만 일치율에 들어간다.
- `recent` 선택 — 직전 요청 목록(최신순). 주면 `continuity` 질문이 함께 평가된다.

## 현재 결과 (ko, jev-1.14.0, 2026-11-29)

40개 프롬프트, kind 정확도 **40/40**, 배치 일치 40/40, 평균 신뢰도 0.98, 지연 평균 187 ms, 비용 $0.0032. 상세: [report.ko.md](report.ko.md).

가장 낮은 신뢰도는 "git rebase랑 merge 차이가 뭐야"(lookup 0.50 — analyze 와 갈림)였다. `minKindConfidence` 0.5 를 정확히 넘겨 결정이 났지만, 비교형 질문은 lookup 과 analyze 의 경계에 있다는 신호다. 세트를 넓힐 때 이런 경계 사례를 늘려야 한다.

## 세트를 넓힐 때

- kind 당 최소 5개, 도메인(개발·업무·글쓰기·개인·데이터)을 섞는다.
- 경계 사례를 넣는다: 비교형 lookup, 글쓰기 build(prose), 여러 파일 edit(heavy), 주제 전환(recent 포함).
- 기대 배치는 **기본 정책** 기준으로 적는다. 정책을 바꾸면 기대값도 다시 본다.
