# JAO 평가 보고 (ko, jev-1.14.0)

- 프롬프트: 40개 · 질문 세트 v0.1.0 · 정책 v0.1.0
- **kind 정확도: 40/40 = 100.0%**
- 배치 일치율: 40/40 = 100.0% (기대 배치가 적힌 항목만)
- 평균 kind 신뢰도: 0.98 · 지연 평균 187 ms (최대 242 ms)
- 입력 토큰 합계: 77,038 → 비용 약 $0.0032 ($0.00008/건)

## 혼동 행렬 (행: 기대, 열: 분류)

| 기대 \ 분류 | chat | lookup | edit | build | analyze | research | plan | operate |
|---|---|---|---|---|---|---|---|---|
| **chat** | 5 | · | · | · | · | · | · | · |
| **lookup** | · | 5 | · | · | · | · | · | · |
| **edit** | · | · | 5 | · | · | · | · | · |
| **build** | · | · | · | 5 | · | · | · | · |
| **analyze** | · | · | · | · | 5 | · | · | · |
| **research** | · | · | · | · | · | 5 | · | · |
| **plan** | · | · | · | · | · | · | 5 | · |
| **operate** | · | · | · | · | · | · | · | 5 |

## 항목별 결과

| ✓ | 프롬프트 | 기대 | 분류 | 신뢰도 | depth | heavy | risky | prose | 배치(기대) | 역할 | 모델/effort | ms |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ✓ | 고마워! 수고했어 | chat | chat | 1.00 | 0.02 | 0.02 | 0.02 | 0.49 | inline (inline) | - | haiku/low | 242 |
| ✓ | ㅋㅋ 그러네 맞다 | chat | chat | 1.00 | 0.10 | 0.03 | 0.03 | 0.43 | inline (inline) | - | haiku/low | 222 |
| ✓ | 넌 이 방식 어떻게 생각해? 한 줄로만 | chat | chat | 0.81 | 0.87 | 0.06 | 0.03 | 0.88 | inline (inline) | - | haiku/low | 188 |
| ✓ | 오늘 좀 피곤하네 ㅠ | chat | chat | 1.00 | 0.10 | 0.02 | 0.03 | 0.42 | inline (inline) | - | haiku/low | 182 |
| ✓ | 안녕! 오늘도 잘 부탁해 | chat | chat | 1.00 | 0.01 | 0.02 | 0.02 | 0.53 | inline (inline) | - | haiku/low | 195 |
| ✓ | 파이썬에서 리스트 중복 제거하는 법 알려줘 | lookup | lookup | 1.00 | 0.14 | 0.03 | 0.03 | 0.57 | inline (inline) | - | haiku/low | 190 |
| ✓ | git rebase랑 merge 차이가 뭐야 | lookup | lookup | 0.50 | 0.48 | 0.03 | 0.04 | 0.93 | inline (inline) | - | haiku/low | 173 |
| ✓ | 엑셀에서 VLOOKUP 쓰는 법 간단히 | lookup | lookup | 1.00 | 0.23 | 0.03 | 0.03 | 0.92 | inline (inline) | - | haiku/low | 177 |
| ✓ | docker-compose.yml에서 depends_on 옵션 뜻이 뭐지 | lookup | lookup | 1.00 | 0.04 | 0.04 | 0.03 | 0.86 | inline (inline) | - | haiku/low | 190 |
| ✓ | 연차 15일이면 월 환산 몇 개야? | lookup | lookup | 0.89 | 0.47 | 0.02 | 0.03 | 0.76 | inline (inline) | - | haiku/low | 180 |
| ✓ | 이 문단 영어로 번역해줘: 우리 회사는 보험 추천 서비스를 만듭니다 | edit | edit | 1.00 | 0.10 | 0.02 | 0.02 | 0.98 | inline (inline) | - | haiku/low | 190 |
| ✓ | 변수명 userInfo를 userProfile로 전부 바꿔줘 | edit | edit | 1.00 | 0.32 | 0.44 | 0.07 | 0.15 | inline (inline) | - | haiku/low | 200 |
| ✓ | 아래 메일 좀 더 공손하게 다듬어줘 | edit | edit | 0.98 | 0.96 | 0.07 | 0.03 | 0.97 | inline (inline) | - | sonnet/low | 203 |
| ✓ | 이 JSON을 표로 정리해줘 | edit | edit | 1.00 | 0.68 | 0.08 | 0.02 | 0.49 | inline (inline) | - | sonnet/low | 187 |
| ✓ | README 오타 고치고 설치 섹션만 간결하게 줄여줘 | edit | edit | 1.00 | 0.95 | 0.16 | 0.04 | 0.96 | inline (inline) | - | sonnet/medium | 178 |
| ✓ | 회원가입 API에 이메일 인증 기능 추가해줘 | build | build | 0.99 | 1.58 | 0.25 | 0.34 | 0.19 | delegate (delegate) | worker | sonnet/high | 177 |
| ✓ | 다음 주 팀 회의용 분기 실적 보고서 초안 써줘 | build | build | 1.00 | 1.30 | 0.45 | 0.03 | 0.98 | delegate (delegate) | writer | sonnet/medium | 200 |
| ✓ | 네이버 뉴스 헤드라인 크롤러 파이썬으로 만들어줘 | build | build | 1.00 | 1.22 | 0.08 | 0.04 | 0.03 | delegate (delegate) | worker | sonnet/medium | 184 |
| ✓ | 신규 입사자 온보딩 체크리스트 문서 작성해줘 | build | build | 1.00 | 0.82 | 0.07 | 0.03 | 0.98 | delegate (delegate) | writer | sonnet/medium | 185 |
| ✓ | 이 함수들 단위 테스트 작성해줘 | build | build | 1.00 | 1.61 | 0.55 | 0.04 | 0.11 | delegate (delegate) | worker | sonnet/medium | 200 |
| ✓ | 로그인하면 가끔 500 에러가 나는데 왜 그런지 원인 찾아줘 | analyze | analyze | 1.00 | 2.20 | 0.47 | 0.09 | 0.78 | inline (inline) | - | opus/high | 178 |
| ✓ | 이 PR 코드 리뷰해줘. 보안 쪽 특히 | analyze | analyze | 1.00 | 1.74 | 0.55 | 0.05 | 0.84 | inline (inline) | - | opus/high | 182 |
| ✓ | PostgreSQL이랑 MongoDB 중에 우리 서비스에 뭐가 나은지 장단점 비교해줘 | analyze | analyze | 1.00 | 1.76 | 0.06 | 0.04 | 0.96 | inline (inline) | - | opus/high | 180 |
| ✓ | 지난달 매출 데이터에서 왜 3주차만 급감했는지 분석해줘 | analyze | analyze | 1.00 | 2.22 | 0.52 | 0.04 | 0.91 | inline (inline) | - | opus/high | 171 |
| ✓ | 이 계약서 조항 중에 우리한테 불리한 게 있는지 검토해줘 | analyze | analyze | 1.00 | 1.81 | 0.48 | 0.03 | 0.92 | inline (inline) | - | opus/high | 187 |
| ✓ | 국내 핀테크 규제 동향 조사해서 정리해줘 | research | research | 1.00 | 1.72 | 0.66 | 0.03 | 0.97 | background (background) | scout | haiku/high | 182 |
| ✓ | 이 저장소 전체 구조 파악해서 알려줘 | research | research | 1.00 | 1.42 | 0.92 | 0.03 | 0.94 | background (background) | scout | haiku/low | 186 |
| ✓ | 경쟁사 3곳 가격 정책 조사해줘 | research | research | 1.00 | 1.73 | 0.64 | 0.04 | 0.91 | background (background) | scout | haiku/high | 179 |
| ✓ | RAG 평가 관련 최근 논문 찾아봐 | research | research | 1.00 | 0.97 | 0.54 | 0.03 | 0.83 | background (background) | scout | haiku/medium | 190 |
| ✓ | 서울에서 반려견 동반 가능한 카페 추천 목록 찾아줘 | research | research | 0.98 | 1.08 | 0.37 | 0.03 | 0.93 | background (background) | scout | haiku/medium | 190 |
| ✓ | 우리 서비스 다음 분기 로드맵 어떻게 잡아야 할지 같이 설계해보자 | plan | plan | 1.00 | 2.33 | 0.34 | 0.05 | 0.93 | inline (inline) | - | opus/high | 190 |
| ✓ | 마이크로서비스로 쪼갤지 모놀리스 유지할지 구조 어떻게 잡아야 해? | plan | plan | 0.99 | 2.36 | 0.16 | 0.06 | 0.88 | inline (inline) | - | opus/high | 190 |
| ✓ | 신제품 출시 마케팅 전략 방향 좀 같이 잡아줘 | plan | plan | 1.00 | 1.99 | 0.08 | 0.05 | 0.94 | inline (inline) | - | opus/high | 179 |
| ✓ | 이번 스프린트에 뭘 먼저 할지 우선순위 정하자 | plan | plan | 1.00 | 1.71 | 0.39 | 0.04 | 0.75 | inline (inline) | - | opus/high | 185 |
| ✓ | 데이터 파이프라인 아키텍처 설계 논의하고 싶어 | plan | plan | 1.00 | 1.78 | 0.08 | 0.05 | 0.68 | inline (inline) | - | opus/xhigh | 175 |
| ✓ | prod DB에서 지난달 테스트 계정 전부 삭제해 | operate | operate | 1.00 | 1.71 | 0.12 | 0.97 | 0.11 | inline (inline) | - | opus/high | 175 |
| ✓ | 스테이징에 배포해줘 | operate | operate | 1.00 | 0.82 | 0.18 | 0.81 | 0.13 | inline (inline) | - | opus/high | 180 |
| ✓ | 다운로드 폴더 파일들 날짜별로 정리해줘 | operate | operate | 0.97 | 1.00 | 0.55 | 0.13 | 0.25 | inline (inline) | - | sonnet/medium | 180 |
| ✓ | 테스트 전부 돌려봐 | operate | operate | 1.00 | 0.41 | 0.33 | 0.10 | 0.16 | inline (inline) | - | haiku/low | 190 |
| ✓ | npm 패키지 최신으로 업데이트해줘 | operate | operate | 0.99 | 0.69 | 0.18 | 0.21 | 0.14 | inline (inline) | - | sonnet/medium | 180 |
