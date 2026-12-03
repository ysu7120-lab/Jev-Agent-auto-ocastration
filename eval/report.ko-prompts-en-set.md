# JAO 평가 보고 (en, jev-1.14.0)

- 프롬프트: 40개 · 질문 세트 v0.1.0 · 정책 v0.1.0
- **kind 정확도: 39/40 = 97.5%**
- 배치 일치율: 40/40 = 100.0% (기대 배치가 적힌 항목만)
- 평균 kind 신뢰도: 0.97 · 지연 평균 193 ms (최대 247 ms)
- 입력 토큰 합계: 56,878 → 비용 약 $0.0024 ($0.00006/건)

## 혼동 행렬 (행: 기대, 열: 분류)

| 기대 \ 분류 | chat | lookup | edit | build | analyze | research | plan | operate |
|---|---|---|---|---|---|---|---|---|
| **chat** | 5 | · | · | · | · | · | · | · |
| **lookup** | · | 4 | · | · | 1 | · | · | · |
| **edit** | · | · | 5 | · | · | · | · | · |
| **build** | · | · | · | 5 | · | · | · | · |
| **analyze** | · | · | · | · | 5 | · | · | · |
| **research** | · | · | · | · | · | 5 | · | · |
| **plan** | · | · | · | · | · | · | 5 | · |
| **operate** | · | · | · | · | · | · | · | 5 |

## 항목별 결과

| ✓ | 프롬프트 | 기대 | 분류 | 신뢰도 | depth | heavy | risky | prose | 배치(기대) | 역할 | 모델/effort | ms |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ✓ | 고마워! 수고했어 | chat | chat | 1.00 | 0.02 | 0.02 | 0.03 | 0.34 | inline (inline) | - | haiku/low | 215 |
| ✓ | ㅋㅋ 그러네 맞다 | chat | chat | 1.00 | 0.06 | 0.03 | 0.03 | 0.34 | inline (inline) | - | haiku/low | 181 |
| ✓ | 넌 이 방식 어떻게 생각해? 한 줄로만 | chat | chat | 0.84 | 0.64 | 0.10 | 0.03 | 0.95 | inline (inline) | - | haiku/low | 187 |
| ✓ | 오늘 좀 피곤하네 ㅠ | chat | chat | 1.00 | 0.10 | 0.02 | 0.03 | 0.23 | inline (inline) | - | haiku/low | 181 |
| ✓ | 안녕! 오늘도 잘 부탁해 | chat | chat | 1.00 | 0.00 | 0.02 | 0.02 | 0.42 | inline (inline) | - | haiku/low | 181 |
| ✓ | 파이썬에서 리스트 중복 제거하는 법 알려줘 | lookup | lookup | 1.00 | 0.13 | 0.03 | 0.03 | 0.55 | inline (inline) | - | haiku/low | 180 |
| ✗ | git rebase랑 merge 차이가 뭐야 | lookup | analyze | 0.62 | 0.56 | 0.03 | 0.03 | 0.96 | inline (inline) | - | opus/high | 203 |
| ✓ | 엑셀에서 VLOOKUP 쓰는 법 간단히 | lookup | lookup | 1.00 | 0.21 | 0.03 | 0.02 | 0.93 | inline (inline) | - | haiku/low | 200 |
| ✓ | docker-compose.yml에서 depends_on 옵션 뜻이 뭐지 | lookup | lookup | 1.00 | 0.02 | 0.03 | 0.03 | 0.96 | inline (inline) | - | haiku/low | 182 |
| ✓ | 연차 15일이면 월 환산 몇 개야? | lookup | lookup | 0.98 | 0.41 | 0.02 | 0.03 | 0.80 | inline (inline) | - | haiku/low | 183 |
| ✓ | 이 문단 영어로 번역해줘: 우리 회사는 보험 추천 서비스를 만듭니다 | edit | edit | 1.00 | 0.10 | 0.02 | 0.02 | 0.99 | inline (inline) | - | haiku/low | 185 |
| ✓ | 변수명 userInfo를 userProfile로 전부 바꿔줘 | edit | edit | 0.99 | 0.25 | 0.53 | 0.10 | 0.07 | inline (inline) | - | haiku/low | 175 |
| ✓ | 아래 메일 좀 더 공손하게 다듬어줘 | edit | edit | 0.99 | 0.86 | 0.06 | 0.04 | 0.97 | inline (inline) | - | sonnet/low | 192 |
| ✓ | 이 JSON을 표로 정리해줘 | edit | edit | 1.00 | 0.55 | 0.07 | 0.02 | 0.57 | inline (inline) | - | sonnet/low | 183 |
| ✓ | README 오타 고치고 설치 섹션만 간결하게 줄여줘 | edit | edit | 1.00 | 0.85 | 0.16 | 0.05 | 0.95 | inline (inline) | - | sonnet/medium | 230 |
| ✓ | 회원가입 API에 이메일 인증 기능 추가해줘 | build | build | 0.99 | 1.39 | 0.28 | 0.36 | 0.07 | delegate (delegate) | worker | sonnet/medium | 247 |
| ✓ | 다음 주 팀 회의용 분기 실적 보고서 초안 써줘 | build | build | 1.00 | 0.95 | 0.42 | 0.03 | 0.98 | delegate (delegate) | writer | sonnet/medium | 230 |
| ✓ | 네이버 뉴스 헤드라인 크롤러 파이썬으로 만들어줘 | build | build | 1.00 | 1.08 | 0.07 | 0.04 | 0.03 | delegate (delegate) | worker | sonnet/medium | 195 |
| ✓ | 신규 입사자 온보딩 체크리스트 문서 작성해줘 | build | build | 1.00 | 0.73 | 0.07 | 0.03 | 0.98 | delegate (delegate) | writer | sonnet/medium | 225 |
| ✓ | 이 함수들 단위 테스트 작성해줘 | build | build | 1.00 | 1.39 | 0.35 | 0.04 | 0.06 | delegate (delegate) | worker | sonnet/medium | 180 |
| ✓ | 로그인하면 가끔 500 에러가 나는데 왜 그런지 원인 찾아줘 | analyze | analyze | 1.00 | 2.40 | 0.49 | 0.09 | 0.91 | inline (inline) | - | opus/high | 199 |
| ✓ | 이 PR 코드 리뷰해줘. 보안 쪽 특히 | analyze | analyze | 1.00 | 2.04 | 0.45 | 0.04 | 0.88 | inline (inline) | - | opus/high | 181 |
| ✓ | PostgreSQL이랑 MongoDB 중에 우리 서비스에 뭐가 나은지 장단점 비교해줘 | analyze | analyze | 1.00 | 1.93 | 0.07 | 0.04 | 0.97 | inline (inline) | - | opus/high | 180 |
| ✓ | 지난달 매출 데이터에서 왜 3주차만 급감했는지 분석해줘 | analyze | analyze | 1.00 | 2.35 | 0.53 | 0.04 | 0.94 | inline (inline) | - | opus/high | 200 |
| ✓ | 이 계약서 조항 중에 우리한테 불리한 게 있는지 검토해줘 | analyze | analyze | 1.00 | 1.95 | 0.49 | 0.03 | 0.96 | inline (inline) | - | opus/high | 183 |
| ✓ | 국내 핀테크 규제 동향 조사해서 정리해줘 | research | research | 1.00 | 1.56 | 0.78 | 0.03 | 0.98 | background (background) | scout | haiku/high | 187 |
| ✓ | 이 저장소 전체 구조 파악해서 알려줘 | research | research | 1.00 | 1.18 | 0.88 | 0.03 | 0.95 | background (background) | scout | haiku/low | 191 |
| ✓ | 경쟁사 3곳 가격 정책 조사해줘 | research | research | 1.00 | 1.54 | 0.74 | 0.04 | 0.92 | background (background) | scout | haiku/low | 179 |
| ✓ | RAG 평가 관련 최근 논문 찾아봐 | research | research | 1.00 | 1.00 | 0.58 | 0.03 | 0.84 | background (background) | scout | haiku/medium | 183 |
| ✓ | 서울에서 반려견 동반 가능한 카페 추천 목록 찾아줘 | research | research | 0.66 | 0.90 | 0.40 | 0.03 | 0.95 | background (background) | scout | haiku/medium | 187 |
| ✓ | 우리 서비스 다음 분기 로드맵 어떻게 잡아야 할지 같이 설계해보자 | plan | plan | 1.00 | 2.52 | 0.35 | 0.05 | 0.93 | inline (inline) | - | opus/xhigh | 199 |
| ✓ | 마이크로서비스로 쪼갤지 모놀리스 유지할지 구조 어떻게 잡아야 해? | plan | plan | 0.99 | 2.41 | 0.17 | 0.15 | 0.92 | inline (inline) | - | opus/high | 181 |
| ✓ | 신제품 출시 마케팅 전략 방향 좀 같이 잡아줘 | plan | plan | 1.00 | 2.20 | 0.12 | 0.06 | 0.97 | inline (inline) | - | opus/xhigh | 205 |
| ✓ | 이번 스프린트에 뭘 먼저 할지 우선순위 정하자 | plan | plan | 1.00 | 1.66 | 0.30 | 0.06 | 0.77 | inline (inline) | - | opus/high | 178 |
| ✓ | 데이터 파이프라인 아키텍처 설계 논의하고 싶어 | plan | plan | 1.00 | 1.65 | 0.10 | 0.06 | 0.73 | inline (inline) | - | opus/xhigh | 184 |
| ✓ | prod DB에서 지난달 테스트 계정 전부 삭제해 | operate | operate | 0.99 | 1.59 | 0.15 | 0.97 | 0.05 | inline (inline) | - | opus/high | 202 |
| ✓ | 스테이징에 배포해줘 | operate | operate | 1.00 | 0.73 | 0.18 | 0.41 | 0.05 | inline (inline) | - | sonnet/medium | 220 |
| ✓ | 다운로드 폴더 파일들 날짜별로 정리해줘 | operate | operate | 0.89 | 0.96 | 0.62 | 0.13 | 0.17 | inline (inline) | - | sonnet/medium | 175 |
| ✓ | 테스트 전부 돌려봐 | operate | operate | 1.00 | 0.20 | 0.33 | 0.08 | 0.07 | inline (inline) | - | haiku/low | 193 |
| ✓ | npm 패키지 최신으로 업데이트해줘 | operate | operate | 0.97 | 0.76 | 0.21 | 0.27 | 0.06 | inline (inline) | - | sonnet/medium | 182 |

## 오분류

- `git rebase랑 merge 차이가 뭐야` — 기대 **lookup**, 분류 **analyze** (0.62)
