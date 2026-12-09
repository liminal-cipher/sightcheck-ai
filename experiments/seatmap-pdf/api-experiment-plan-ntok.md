# 국립극장(NTOK) Claude API 판독 실험 계획

결과를 보기 전에 고정하는 계획이다. 이 파일을 커밋한 뒤에만 API 요청을 보낸다. 실행 중 계획과 다르게 진행한 부분은 [`experiment-report.md`](experiment-report.md)에 이유와 함께 적는다. 첫 공연장(ACC)의 계획은 [`api-experiment-plan.md`](api-experiment-plan.md)에 있다.

## 원칙

- 국립극장 도면에는 사람 정답이 아직 하나도 없다. 그래서 사람이 블라인드 표기를 하기 전까지 이 계획의 모든 숫자는 **일치율**이다. 정확도라고 부르지 않는다.
- 비교 상대(다른 실행, 로컬 OCR, 에이전트가 읽은 이름)도 정답이 아니다. 두 판독이 같다는 것은 둘 다 맞았다는 뜻이 아니다.
- 결과를 보고 조건을 고르는 규칙은 두지 않는다. 각 실험은 미리 정한 지표를 재서 보고할 뿐이다. 아래 "눈여겨볼 결과"는 보고서에서 따로 짚을 기준이고, 다음 실험을 고르는 규칙이 아니다.
- 프롬프트는 하나도 고치지 않는다. 국립극장에 맞춘 프롬프트는 이 계획에 없다.

## 질문

1. 첫 공연장에서 고른 판독기(Sonnet 5.5, effort `high`, 기존 프롬프트)를 그대로 다른 공연장의 래스터 도면에 써도 되는가? (N1, N2)
2. 같은 판독기가 벡터 도면의 글자 그림 라벨도 읽는가? (N3)
3. 숫자가 7 px인 저해상도 도면(하늘)은 읽히는가? 상위 모델(Opus)은 다른가? (N4)
4. 숫자 높이에 따라 판독이 어떻게 달라지는가? 하늘의 결과를 설명할 수 있는가? (N5)
5. 프롬프트 문장이나 모델을 바꾸면 답이 달라지는가? (N6, N7)

## 고정 조건

| 항목 | 값 |
| --- | --- |
| 실행 도구 | `claude_preread.py` (항목 하나당 요청 하나, Message Batch). 코드는 고치지 않았다 |
| 모델 | Sonnet 5.5 (`claude-sonnet-5-5`). N4·N7만 Opus 5.5, Haiku 5.5를 추가 |
| effort | `high` (모든 실행) |
| 프롬프트 | [`prompts/seat-reader-api.md`](prompts/seat-reader-api.md) (SHA-256 `44d68010…`). N6만 바꿔 쓴 프롬프트 두 개 |
| thinking | adaptive |
| max_tokens | 16000 (thinking 포함) |
| SDK | `anthropic` Python 2.8.0 |
| 실행 폴더 | `output/ntok-api/<도면>/<실행 이름>/` (첫 공연장의 `output/phase-abc`와 분리) |

이 조건은 첫 공연장의 750칸 판독(`output/phase-abc/api-sonnet-high-cells/run.json`)과 같다. 모델·effort를 다시 고르지 않는다. 첫 공연장 계획의 선택 규칙과 안정성 확인으로 이미 정했기 때문이다.

**알려진 프롬프트 불일치.** 프롬프트는 첫 공연장에 맞춰 쓴 것이다. 그대로 쓰는 것이 이 실험의 조건이므로 고치지 않고 기록만 한다.

- 도면을 "국립아시아문화전당 극장 2·3"이라고 소개한다.
- 구역 값이 `main`, `BOX-1`, `BOX-2`, `OP`, `other`, `unknown`뿐이다. 국립극장의 구역(해오름 `A구역`, 하늘 `A`~`G` 등)은 이 값에 없다.
- 행은 "행 끝의 원 안 라벨"로 설명한다. 해오름 행 표시는 통로의 `N열`이고, 하늘에는 행 표시가 없고, 달오름 라벨은 행 글자가 좌석 라벨 안에 있다.
- 그래서 N1·N2·N4~N7은 **번호만** 비교한다. 구역·행 답은 실행 파일에 남기지만 채점하지 않는다. N3는 라벨 전체(행 글자 + 번호)를 비교한다.

## API로 보내는 이미지

- 국립극장이 웹사이트에 공개한 좌석 배치도 PDF에서 만든 이미지다. 첫 공연장도 같은 방식(공개 도면의 조각)으로 사용자 승인 아래 Anthropic API로 보냈다. 국립극장 도면은 아직 API로 보낸 적이 없다. 사용자가 남은 API 잔액으로 실험을 계획해 실행하라고 지시했고(2026-12-08), 그때 국립극장 도면의 좌석 칸 이미지가 Anthropic API로 나간다는 점을 알렸다. 반대 의견은 없었다.
- 공식 웹사이트에 공개된 자료라도 재배포나 학습 허용이 확인된 것은 아니다. 이미지와 판독 결과는 Git에 넣지 않는 `output/`에만 둔다.
- 요청 하나에는 첫 공연장과 같이 이미지 두 장이 들어간다: 도면 전체(대상 칸에 빨간 모서리 표시)와 확대 조각(빨간 사각형).

| 도면 | 요청 수(실행 하나) | 도면 전체 이미지 | 확대 조각 |
| --- | ---: | --- | --- |
| 해오름 | 1,209 (N1·N2), 150 (N5~N7) | 645×2576 px PNG, 시각 토큰 약 2,208 | 원래 해상도 약 562~602 px. N5는 약 253~273 px |
| 하늘 | 494 (N4) | 2000×2074 px PNG(원본 크기). API가 시각 토큰 약 4,760개 크기로 줄임 | 약 337~357 px |
| 달오름 | 512 (N3) | 2289×1617 px, 시각 토큰 약 4,750 | 약 240~250 px |

## 입력 만들기

### 칸 찾기 (`ntok_raster.py`)

해오름·하늘 PDF는 JPEG 한 장을 담고 있다. 이 JPEG를 그대로 꺼내 `output/ntok-api/<도면>/plan.jpg`로 쓴다. 기존 회색 칸 검출기(`image_baseline.detect_shapes`)는 흰 칸을 못 찾으므로(조사에서 12개, 1개), 흰 칸 검출기를 새 모듈에 따로 만들었다. 첫 공연장 코드는 바꾸지 않았다.

- 밝기가 기준보다 어두운 픽셀을 잉크로 보고, 잉크로 둘러싸인 흰 영역마다 회전 사각형을 잰다. 칸 크기에 맞고, 사각형을 거의 채우고, 안에 잉크(번호)가 있는 것을 칸으로 본다. 기준값은 조사에서 정한 값 그대로다.
- **해오름**: 숫자 칸 1,209개(1층 738, 2층 246, 3층 225). 파란 휠체어 아이콘은 조각 24개가 아이콘 12개로 묶인다. 1,209 + 12 = 1,221로 파일명 숫자와 같다. 아이콘은 따로 세고 판독하지 않는다. 숫자 칸이 아이콘 위에 있으면 검출이 멈추게 했다(0개). 층은 칸의 세로 위치에서 가장 넓은 틈 두 곳으로 나눈다.
- **하늘**: 작은 숫자 칸 494개. 바깥 띠의 정사각 칸 109개(잉크 있는 칸 75개)는 휠체어 자리·통로 계단과 섞여 있어 판단을 보류하고 뺐다. 크기가 맞는 칸 중 2개는 E 구역 휠체어 그림 안의 빈틈이었다(바깥 테두리가 회색). 바깥 고리 밝기 중앙값이 235 미만인 칸은 빼도록 했다(다른 칸은 모두 254). 이 규칙은 그 2개를 보고 만들었다.
- 하늘 범례는 좌석 621 + 장애인석 6 = 627이다. 검출한 494는 621보다 127개 적다. 바깥 띠 좌석과 일부 기울어진 칸을 놓쳤다. **검출 재현율은 모른다.** N4는 검출한 494칸만 읽으므로 하늘 도면 전체에 대한 결과가 아니다.

### 행 조각 (해오름 구조 검사용)

해오름의 구역·행 이름은 한글(`A구역`, `3열`)이라 영어 OCR로 읽지 못하고, 모델 답도 채점하지 않는다. 그래서 이름 대신 위치만으로 "행 조각"을 만든다.

- 이웃 칸이 자기 행 방향으로 0.6~1.45칸 떨어져 있고, 행에 수직인 방향으로 0.35칸 이내면 잇는다. 이어진 무리 하나가 통로 사이의 한 행 조각이다.
- 조각은 104개, 조각에 든 칸은 1,102개다. 나머지 107칸(BOX석 세로열, 혼자 있는 칸)은 검사하지 않는다.
- 조각 안 번호는 1씩 이어져야 한다. `check_seatmap.check`를 수정 없이 써서 중복 번호, 순서 어긋남, 이웃 칸 번호 차이를 잡는다. 조각을 곧게 편 좌표를 넘기므로 행이 휜 것은 문제가 되지 않는다.
- 조각이 실제 행과 맞는지는 로컬 OCR 번호로 확인했다. 경고가 나온 조각은 모두 OCR이 `11`을 `1`로 읽은 곳이었고, 그 밖의 번호는 모두 1씩 이어졌다. 사람 확인은 아니다.

### 이미지 그리기 (`make_ntok_items.py`)

첫 공연장의 그리기 코드(`run_experiment.jpeg_context`, `write_seat_crop`)를 그대로 부른다. 다른 점은 세 가지다.

1. **도면 전체 이미지**: 해오름 페이지(5689×22707)는 API가 받는 긴 변 2,576 px보다 길다. 그래서 API가 줄일 크기(긴 변 2,576 px, 시각 토큰 4,784개 이하)로 먼저 줄인 뒤 모서리 표시를 그린다. 표시의 크기(선 3 px, 길이 18 px)는 첫 공연장과 같다. 하늘은 첫 공연장처럼 원본 크기로 보내고 API가 줄인다. 프롬프트가 "도면 한 페이지 전체"라고 하므로 층 하나만 잘라 보내지 않는다.
2. **확대 조각의 여백**: 첫 공연장은 36 px 칸(이웃 간격 39 px) 둘레에 100 px를 뒀다. 여기서는 같은 칸 수(이웃 간격의 100/39배)를 둔다. 해오름은 약 242 px, 하늘은 약 59 px다.
3. **작은 숫자 확대**: 도면의 숫자 높이 중앙값이 18 px보다 작으면 조각을 키워 숫자가 18 px가 되게 한다. 18 px는 로컬 OCR이 작은 글자를 다시 읽을 때 쓰는 높이(`image_baseline.NUMBER_RETRY_HEIGHT`)다. 해오름 숫자는 40 px라 그대로 두고, 하늘 숫자는 7 px라 18/7배(LANCZOS)로 키운다. 하늘 조각은 회전하지 않는다(옆으로 누운 숫자도 그대로).

숫자 높이는 로컬 OCR 입력을 만들 때 칸마다 잰 잉크 높이의 중앙값이다(해오름 40 px, 하늘 7 px).

### 로컬 OCR (`ntok_raster.py --ocr`, API 없음)

비교용 판독이다. `local-ocr.mjs`를 수정 없이 실행했다.

- 칸마다 숫자만 떼어 내 높이 18 px로 맞춘 모자이크를 읽는다. 해오름은 칸의 흰 안쪽에 둘러싸인 잉크만, 하늘은 "무대 중심에서 먼 쪽이 위"로 돌린 칸 안쪽을 쓴다(조사와 같은 방식).
- 채택 기준은 첫 공연장과 같다: 한 덩어리, 1~3자리 숫자, 신뢰도 60 이상.
- **해오름**: 1,209칸 중 1,204칸 채택. 행 조각 검사에서 OCR 번호만으로 77칸에 경고가 나왔다(중복 34, 이웃 차이 80, 순서 20; 한 칸에 여러 이유). 원인은 `11`을 `1`로 읽은 것이다.
- **하늘**: 494칸 중 73칸만 채택. 조사에서처럼 채택한 답에도 틀린 것이 섞여 있을 수 있다.

## 실험

모든 실행은 위 고정 조건을 쓰고, 표에 적은 한 가지만 바꾼다. 비용은 "예산"의 추정 방식으로 계산한 Batch 가격 추정이다.

### N1 해오름 전체 판독

- **질문**: 바꾸지 않은 판독기가 두 번째 공연장의 래스터 도면에서도 번호를 읽는가?
- **입력**: 해오름 숫자 칸 1,209개 전부, 한 번씩. `output/ntok-api/haeorum/items-n1.json`.
- **지표**:
  - 읽은 칸 / 답하지 않은 칸의 수와 비율. "읽음"은 `is_seat`이 `yes`이고 번호가 1~3자리 숫자 하나인 답이다. 나머지(좌석 아님, 판단 불가, 번호 없음, 요청 실패)는 "답 없음"이다.
  - 로컬 OCR과의 번호 일치: OCR이 채택한 1,204칸에서 같음 / 다름 / 한쪽만 답.
  - 행 조각 구조 검사: 경고 칸 수, 이유별 수, 중복 번호가 있는 조각 수.
  - 확신(`confidence`) 분포.
- **눈여겨볼 결과**: 답 없음이 1%(12칸)를 넘는 경우. OCR과 둘 다 읽었는데 번호가 다른 칸 중 구조 검사가 OCR 쪽을 가리키지 않는 칸. 구조 검사 경고가 OCR의 `11` 오독으로 설명되지 않는 칸.
- **비용**: 약 $5.40

### N2 해오름 안정성

- **질문**: 같은 조건으로 다시 읽으면 답이 바뀌는가?
- **입력**: N1과 같은 1,209칸, 같은 이미지.
- **지표**: 칸 단위로 N1과 같은 결과(같은 번호, 또는 둘 다 답 없음)의 수. 다른 칸은 종류별(번호 다름, 한쪽만 답)로 센다.
- **눈여겨볼 결과**: 결과가 바뀐 칸이 하나라도 있는 경우. 첫 공연장 Sonnet `high`는 70칸 × 다섯 번에서 바뀐 답이 없었다.
- **비용**: 약 $5.40

### N3 달오름 벡터 도면의 라벨 (다른 에이전트가 구현)

- **질문**: 같은 판독기가 벡터 도면에 그림으로 그려진 좌석 라벨(예: `C12`)을 읽는가? 사람 이름표 없이 글자 모양 묶음을 확인할 수 있는가?
- **입력**: 달오름 1·2층 좌석 512개(1층 350, 2층 162). 글자 윤곽 라벨 492개와 텍스트 번호인 BOX석 20개다. `output/ntok-api/dalorum/label-items.json`(SHA-256 `fdd1bb83e0f4fb778a8e881e8efc51d3de13c25b0d4c5257f4e47436912c493b`, 이미지 해시 전체의 요약 `f4ca87b7cee5dd51b1ac6cb7647e2aa219db3b8393753e4c816c9827a4a95714`).
- **요청 하나**: 페이지 전체 이미지(2289×1617 px, 시각 토큰 약 4,750)와 라벨 조각(약 240~250 px 정사각). 페이지를 1.25 px/pt로 그려 가장 작은 글자도 18 px 이상이다. 빨간 사각형은 수정하지 않은 `seat_crop_bounds`·`write_seat_crop`로 그린다.
- **조건**: 위 고정 조건 그대로. 실행 이름 `api-sonnet-high-labels`, 폴더 `output/ntok-api/dalorum/`.
- **지표** (`score_label_readings.py`):
  1. 답 하나를 라벨 문자열 하나로 만든다. 행과 번호의 공백을 지우고, 번호에 숫자가 아닌 글자가 있으면 번호가 라벨 전체, 아니면 행 + 번호다. 행이 번호 안의 라벨과 다르면 `row_conflict`로 센다.
  2. **글자 모양 묶음의 순수성**: 라벨 문자열의 글자 수가 라벨의 글자 윤곽 수와 같으면 "정렬됨"이다. 글자 모양 묶음(42개)마다, 정렬된 모든 라벨에서 그 자리에 같은 글자를 받았으면 "일관됨"이다. 정렬된 라벨이 없는 묶음은 따로 센다. 텍스트 번호 20개는 빼고 수를 적는다. 한계: 길이가 같은 잘못된 답도 정렬된다.
  3. **에이전트 이름표와의 일치**: `glyph-names.agent-unverified.csv`로 만든 라벨(텍스트 좌석은 번호만)과 완전히 같은 수. 검증되지 않은 두 판독 사이의 일치로만 적는다. 정확도가 아니다.
  4. 실패한 요청, 답이 없는 항목, "확신하는 좌석이 아닌" 답(`is_seat`이 `yes`가 아님, 확신이 `high`가 아님, 빈 문자열), 라벨이 어느 필드에 담겼는지(`label_in_number`, `row_plus_number`, `number_only`, `empty`, `failed`).
  5. 일관된 묶음에만 모델이 제안한 이름을 `glyph-names.model-suggested.csv`에 쓴다. 사용자가 채울 `glyph-names.csv`에는 절대 쓰지 않는다.
- **알려진 불일치**: 프롬프트는 첫 공연장 극장을 소개하고 행 끝의 원 안 라벨을 설명한다. 달오름 라벨은 행 글자가 좌석 라벨 안에 있다.
- **눈여겨볼 결과**: 일관되지 않은 묶음(섞였거나 모델이 흔들린 묶음). 에이전트 이름표와 다른 라벨.
- **비용**: 약 $3.0~3.2 (`plan`에 `--assume-output-tokens 300`이면 $3.54). 제출 상한 `--max-cost 8`. 예산 상한 $8.

### N4 하늘 작은 숫자

- **질문**: 숫자가 7 px인 도면을 18 px로 키운 조각으로 읽을 수 있는가? Opus는 Sonnet과 다른가?
- **입력**: 하늘 숫자 칸 494개 전부(18/7배로 키운 조각). `output/ntok-api/haneul/items-n4.json`.
- **실행**: Sonnet 5.5 `high`, Opus 5.5 `high`. 그리고 Sonnet을 같은 조건으로 한 번 더(N4b, 아래).
- **지표**: 모델별 답 없음 비율. 두 모델의 칸 단위 일치(같은 번호, 번호 다름, 한쪽만 답, 둘 다 답 없음). OCR이 채택한 73칸에서 각 모델과 OCR의 일치. 검출 494 / 범례 좌석 621.
- **눈여겨볼 결과**: 두 모델이 둘 다 읽었는데 번호가 다른 칸. OCR과 다른 칸. 답 없음이 5%를 넘는 모델.
- **한계**: 검출 재현율을 모른다. 하늘 번호의 순서 규칙(줄마다 방향이 바뀌는 것으로 보임)을 확인하지 않아 구조 검사를 하지 않는다.
- **비용**: Sonnet 약 $3.33, Opus 약 $6.66

### N4b 하늘 안정성 (이 에이전트가 추가한 실행)

- **질문**: 작은 숫자에서는 같은 조건의 반복 판독이 흔들리는가? N2(큰 숫자)와 비교한다.
- **입력·조건**: N4 Sonnet과 같다. 실행 이름 `n4-sonnet-high-r2`.
- **지표**: N4 Sonnet과 칸 단위로 같은 결과의 수.
- **비용**: 약 $3.33. 예산이 모자라면 가장 먼저 뺀다.

### N5 숫자 높이에 따른 판독

- **질문**: 숫자 높이가 작아지면 모델 판독이 어떻게 변하는가? 하늘(7 px)의 결과를 해상도로 설명할 수 있는가?
- **입력**: 고정 표본 150칸(아래 "표본"). 해오름 도면 전체를 숫자 높이 중앙값이 7, 10, 14, 18 px가 되게 LANCZOS로 줄인 사본 네 개에서 조각을 만든다. 18 px 미만이면 N4와 같이 조각을 18 px 숫자로 다시 키운다. 그래서 7·10·14 px 조각은 18 px 조각과 크기가 같고 담긴 정보만 다르다. 도면 전체 이미지는 N1과 같은 것을 쓴다. 원래 크기(40 px)의 판독은 N1이다.
- **실행**: 네 개(`n5-sonnet-high-h07`, `-h10`, `-h14`, `-h18`), 모두 Sonnet `high`.
- **지표**: 높이별 답 없음 비율. 높이별로 N1과의 칸 단위 일치. 같은 150칸에서 N2와 N1의 일치를 반복 판독의 기준선으로 함께 적는다.
- **눈여겨볼 결과**: N1과의 일치가 N2 기준선보다 낮아지기 시작하는 높이. 7 px에서의 답 없음과 불일치가 N4(하늘)와 비슷한지.
- **한계**: 줄인 사본은 실제 저해상도 스캔과 같지 않다(JPEG 압축, 인쇄 상태가 다르다). 하늘과 해오름은 글꼴과 칸 모양도 다르다.
- **비용**: 네 실행 합계 약 $2.48 (실행당 $0.62)

### N6 프롬프트 문장

- **질문**: 문장만 바꾼 프롬프트로 읽어도 같은 답이 나오는가?
- **입력**: 고정 표본 150칸, N1과 같은 이미지.
- **실행**: [`prompts/seat-reader-api-paraphrase-1.md`](prompts/seat-reader-api-paraphrase-1.md), [`-2.md`](prompts/seat-reader-api-paraphrase-2.md) (기존 파일, 수정 없음). 실행 이름 `n6-sonnet-high-p1`, `-p2`.
- **지표**: 각각 N1과의 칸 단위 일치, 답 없음 비율.
- **눈여겨볼 결과**: N1과 다른 칸이 N2 기준선(같은 150칸)보다 많은 경우.
- **비용**: 두 실행 합계 약 $1.34

### N7 모델 비교

- **질문**: 두 번째 공연장에서 Haiku와 Opus는 Sonnet과 같은 답을 내는가?
- **입력**: 고정 표본 150칸, N1과 같은 이미지.
- **실행**: Haiku 5.5 `high`, Opus 5.5 `high`. 실행 이름 `n7-haiku-high`, `n7-opus-high`.
- **지표**: 각각 N1과의 칸 단위 일치, 답 없음 비율.
- **눈여겨볼 결과**: Haiku가 N1과 다른 칸(첫 공연장에서 Haiku는 반복할 때 답이 바뀌었다). Opus와 Sonnet이 둘 다 읽었는데 다른 칸.
- **비용**: Haiku 약 $0.03, Opus 약 $1.34

## 표본

### 고정 표본 150칸 (N5~N7)

- 해오름 숫자 칸에서 층마다 50칸. 시드 20261210.
- 규칙: 층마다 칸을 `cell_id` 순으로 정렬하고 `random.Random(20261210)`으로 50개를 뽑는다(1층, 2층, 3층 순서로 같은 생성기를 이어 쓴다).
- 파일: `output/ntok-api/haeorum/sample-150.json`. 판독 결과를 보기 전에 만들었다.
- 층별 무작위 표본이다. 1층(738칸)과 2·3층(246·225칸)을 같은 수로 뽑았으므로 도면 전체 비율과 다르다.

### 사람 블라인드 표기 (정답용)

모델·OCR 답을 보이지 않는 기존 블라인드 형식(`make_blind_review.py`의 화면과 JSON)을 쓴다. 구역 선택지와 도움말만 도면에 맞게 바꿨다. 두 표본 모두 **목적 표집**이다. 위치나 모양이 다른 칸을 일부러 넣었으므로 도면 전체 정확도가 아니다.

- **해오름 60칸** (시드 20261211 + 층 번호, 전체 순서는 20261211로 섞음):

  | 층 | 행 조각의 끝 칸(블록 경계·행 끝) | 조각에 없는 칸(BOX석·혼자 있는 칸) | 조각 안쪽 칸 | 합계 |
  | --- | ---: | ---: | ---: | ---: |
  | 1층 | 8 | 6 | 10 | 24 |
  | 2층 | 6 | 4 | 8 | 18 |
  | 3층 | 6 | 4 | 8 | 18 |

  범주는 검출 위치로만 정했고 판독 결과는 쓰지 않았다. 사람에게는 그 층만 잘라 폭 1,600 px로 그린 도면과 N1의 확대 조각을 보여 준다. 표기 항목은 좌석 여부, 구역, 열 번호, 좌석 번호다.
- **하늘 40칸** (시드 20261212): 칸의 긴 변 방향으로 나눈다. 가로(기울기 20° 이하) 14, 세로(70° 이상, A·G 구역처럼 숫자가 누운 칸) 12, 비스듬함 14. 사람에게는 모델과 같은 도면 전체 이미지와 확대 조각을 보여 준다. 검출된 칸에서만 뽑으므로 놓친 칸은 표본에 들어갈 수 없다.
- 파일: `output/ntok-api/<도면>/blind-review.html`(표기 화면), `blind-review-samples.json`(표본). 결과는 화면의 "결과 저장"으로 `<도면>-blind-review-result.json`을 받아 같은 폴더에 둔다.
- 채점은 사람이 표기를 마친 뒤 오프라인으로 한다. 번호와 좌석 여부만 본다. 판독기마다 맞음 / 틀림 / 답 없음을 따로 센다.

  ```powershell
  & $seatmapPython experiments/seatmap-pdf/score_ntok_readings.py human --plan haeorum --labels experiments/seatmap-pdf/output/ntok-api/haeorum/haeorum-blind-review-result.json
  & $seatmapPython experiments/seatmap-pdf/score_ntok_readings.py human --plan haneul --labels experiments/seatmap-pdf/output/ntok-api/haneul/haneul-blind-review-result.json
  ```

- 오답 0개여도 단측 95% 하한은 n=60에서 약 95.1%, n=40에서 약 92.8%다.
- 사람 정답이 생기기 전까지 N1~N7의 모든 숫자는 일치율이다.

## 예산

사용자의 API 잔액은 약 $100이다. 국립극장 API 실험 전체의 상한은 **$75**(Batch 가격)이고, 그중 N3는 $8, 나머지(N1, N2, N4~N7)는 $65까지 쓴다.

| 순서 | 실험 | 실행 | 모델 | 항목 | 추정 (Batch) | 누적 추정 | 제출 상한 `--max-cost` |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: |
| 1 | N1 | `n1-sonnet-high` | Sonnet | 1,209 | $5.40 | $5.40 | 8 |
| 2 | N3 | `api-sonnet-high-labels` | Sonnet | 512 | $3.20 | $8.60 | 8 |
| 3 | N4 | `n4-sonnet-high` | Sonnet | 494 | $3.33 | $11.93 | 4.5 |
| 4 | N4 | `n4-opus-high` | Opus | 494 | $6.66 | $18.59 | 9 |
| 5 | N5 | `n5-sonnet-high-h07` | Sonnet | 150 | $0.62 | $19.21 | 1 |
| 6 | N5 | `n5-sonnet-high-h10` | Sonnet | 150 | $0.62 | $19.83 | 1 |
| 7 | N5 | `n5-sonnet-high-h14` | Sonnet | 150 | $0.62 | $20.45 | 1 |
| 8 | N5 | `n5-sonnet-high-h18` | Sonnet | 150 | $0.62 | $21.07 | 1 |
| 9 | N7 | `n7-haiku-high` | Haiku | 150 | $0.03 | $21.10 | 0.1 |
| 10 | N7 | `n7-opus-high` | Opus | 150 | $1.34 | $22.44 | 2 |
| 11 | N6 | `n6-sonnet-high-p1` | Sonnet | 150 | $0.67 | $23.11 | 1 |
| 12 | N6 | `n6-sonnet-high-p2` | Sonnet | 150 | $0.67 | $23.78 | 1 |
| 13 | N2 | `n2-sonnet-high-r2` | Sonnet | 1,209 | $5.40 | $29.18 | 8 |
| 14 | N4b | `n4-sonnet-high-r2` | Sonnet | 494 | $3.33 | $32.51 | 4.5 |
| | 합계 | | | 5,612 | $32.51 | | |

추정 방식:
- 입력 토큰은 이미지 크기에서 공식 계산(28×28 조각, 고해상도 상한)으로 센 시각 토큰에, 첫 공연장에서 잰 프롬프트·형식 토큰(항목당 1,057 = 5,869 − 4,731 − 81)을 더했다.
- 출력 토큰은 항목당 150으로 잡았다. 첫 공연장에서 잰 값(Sonnet 41, Opus 42~46, Haiku 44~109)보다 크게 잡았다. 처음 보는 도면이라 thinking이 늘 수 있어서다.
- N3를 뺀 합계는 $29.31로 $65 안이다. 전체 $32.51는 $75 안이다. 남는 금액으로 계획에 없는 실행을 하지 않는다. 더 하려면 이 계획을 고쳐 다시 커밋한다.
- `--max-cost`는 `claude_preread.py`가 `--assume-output-tokens 500`으로 계산한 상한에 대해 거는 값이다. 2026-12-09에 N3를 뺀 13개 실행 모두 `plan`(API 키 없이, 보낸 것 없음)을 돌렸다. 출력한 상한은 N1·N2 각 $6.94, N4 Sonnet·N4b 각 $3.96, N4 Opus $7.92, N5 각 $0.81, N7 Haiku $0.04, N7 Opus $1.72, N6 $0.87·$0.85, 합계 $36.44다. 실행 설정은 `output/ntok-api/<도면>/<실행>/run.json`에 고정되었고, 첫 요청의 모양은 같은 폴더의 `request-preview.json`에 있다.
- `plan`의 입력 추정은 프롬프트를 글자 수/3으로 세므로 위 추정(첫 공연장에서 잰 1,057토큰)보다 항목당 약 470토큰 적다. 첫 공연장에서도 `plan`은 입력을 약 9% 적게 셌다.

멈춤 규칙:
1. 표의 14개 실행은 앞선 실행의 결과를 기다리지 않고 함께 제출해도 된다. 제출 상한(`--max-cost`)을 모두 더해도 $50.1로 전체 상한 $75 안이고, N3를 뺀 합($42.1)도 $65 안이기 때문이다. `claude_preread.py`는 상한을 넘는 실행을 제출하지 않는다.
2. `collect`가 끝날 때마다 실제 비용을 적고 합계를 낸다. 실제 비용의 합이 $75(N3를 뺀 합은 $65)를 넘으면 그 뒤로는 아무것도 제출하지 않는다.
3. 어떤 실행의 실제 비용이 추정의 1.5배를 넘으면 그 사실과 실제 토큰 수를 `experiment-report.md`에 적는다. 이 규칙들은 비용만 보고, 판독 결과는 보지 않는다.
4. 예산 때문에 빼야 하면 순서의 뒤에서부터 뺀다(N4b → N2 → N6 → …).

## 실행 명령

PowerShell, 저장소 루트에서. `$seatmapPython`은 `experiments/seatmap-pdf/.venv/Scripts/python.exe`다. 입력 만들기(1~3)는 API를 쓰지 않으며 이미 실행했다. 다시 실행하면 같은 파일을 만든다(있는 이미지는 건너뛴다).

```powershell
# 1~3: 입력 (API 없음)
& $seatmapPython experiments/seatmap-pdf/ntok_raster.py haeorum --ocr
& $seatmapPython experiments/seatmap-pdf/ntok_raster.py haneul --ocr
& $seatmapPython experiments/seatmap-pdf/make_ntok_items.py haeorum
& $seatmapPython experiments/seatmap-pdf/make_ntok_items.py haneul

# 4: 실행마다 plan(키 없이, 보내지 않음) -> submit -> collect. 예: N1
$he = 'experiments/seatmap-pdf/output/ntok-api/haeorum'
& $seatmapPython experiments/seatmap-pdf/claude_preread.py plan --name n1-sonnet-high --model sonnet --effort high --output-dir $he --cells "$he/items-n1.json" --assume-output-tokens 500
& $seatmapPython experiments/seatmap-pdf/claude_preread.py submit --name n1-sonnet-high --model sonnet --effort high --output-dir $he --cells "$he/items-n1.json" --assume-output-tokens 500 --max-cost 8
& $seatmapPython experiments/seatmap-pdf/claude_preread.py collect --name n1-sonnet-high --output-dir $he
```

실행별 인자 (`--effort high --assume-output-tokens 500`은 모두 같다):

| 실행 | `--output-dir` | `--model` | `--cells` | 그 밖 |
| --- | --- | --- | --- | --- |
| `n1-sonnet-high` | haeorum | sonnet | `items-n1.json` | |
| `api-sonnet-high-labels` (N3) | dalorum | sonnet | `label-items.json` | N3를 준비한 에이전트의 명령 그대로(`--assume-output-tokens 300 --max-cost 8`) |
| `n4-sonnet-high` | haneul | sonnet | `items-n4.json` | |
| `n4-opus-high` | haneul | opus | `items-n4.json` | |
| `n5-sonnet-high-h07` ~ `-h18` | haeorum | sonnet | `items-n5-h07.json` ~ `items-n5-h18.json` | |
| `n7-haiku-high` | haeorum | haiku | `items-sample150.json` | |
| `n7-opus-high` | haeorum | opus | `items-sample150.json` | |
| `n6-sonnet-high-p1` | haeorum | sonnet | `items-sample150.json` | `--prompt experiments/seatmap-pdf/prompts/seat-reader-api-paraphrase-1.md` |
| `n6-sonnet-high-p2` | haeorum | sonnet | `items-sample150.json` | `--prompt experiments/seatmap-pdf/prompts/seat-reader-api-paraphrase-2.md` |
| `n2-sonnet-high-r2` | haeorum | sonnet | `items-n1.json` | |
| `n4-sonnet-high-r2` (N4b) | haneul | sonnet | `items-n4.json` | |

`--max-cost` 값은 "예산" 표에 있다. `collect`는 Batch가 끝나지 않았으면 상태만 출력한다. 끝난 뒤 다시 실행한다.

```powershell
# 5: 채점 (API 없음). 있는 실행만 집계해 output/ntok-api/scores.json에 쓴다
& $seatmapPython experiments/seatmap-pdf/score_ntok_readings.py all
& $seatmapPython experiments/seatmap-pdf/score_label_readings.py   # N3, 다른 에이전트의 명령
```

## 이 계획에 넣지 않은 것

- **휠체어석**: 해오름 아이콘 12개와 하늘 휠체어 자리 6개는 판독하지 않는다.
- **하늘의 바깥 띠 정사각 칸**(109개)과 검출하지 못한 칸: 판단을 보류한 칸은 보내지 않는다.
- **프롬프트 수정**: 국립극장 구역·행에 맞춘 프롬프트, 휠체어 문구 수정은 시험하지 않는다.
- **구역·행 판독의 채점**: 프롬프트의 구역 값이 국립극장과 맞지 않으므로 N1·N2·N4~N7의 구역·행 답은 채점하지 않는다. 해오름 구역·행은 행 조각(위치)으로만 검사한다. 이름(`A구역 3열`)은 붙이지 않는다.
- **하늘의 구조 검사**: 번호 순서 규칙을 확인하지 않았다.
- **effort 비교, Fable 5.2**: 첫 공연장에서 effort가 결과와 비용을 바꾸지 않았다.
- **사람 정답 표기 자체**: 화면만 준비했다. 표기는 사용자가 한다.

## 해석 한계

- 일치율은 정확도가 아니다. 두 판독기가 같은 방식으로 틀리면 일치로 보인다.
- 로컬 OCR은 해오름에서 `11`을 `1`로 읽는 체계적 오류가 있다. OCR과의 불일치가 모델의 오류라는 뜻이 아니다.
- 검출 기준과 행 조각 규칙은 이 도면들을 보면서 정했다. 하늘의 회색 테두리 규칙은 칸 2개를 보고 만들었다.
- 하늘의 검출 재현율과 해오름 행 조각의 정확성은 사람이 확인하지 않았다.
- 고정 표본 150칸과 N5 사본은 실제 다른 도면이 아니다.

## 추가 실행 (2차 계획)

1차 계획의 14개 실행을 제출한 뒤에 덧붙인 실행이다. 각 절은 그 실행을 제출하기 전에 커밋한다. 절마다 쓴 시점에 어떤 결과를 이미 보았는지 적는다.

예산 규칙은 하나를 더한다: "이미 `collect`한 실행의 실제 비용 + 아직 `collect`하지 않았거나 제출하지 않은 실행의 제출 상한(`--max-cost`)"이 $75를 넘으면 제출하지 않는다. 1차 계획의 N3 $8, 나머지 $65 구분은 추가 실행에는 쓰지 않고 전체 $75만 본다.

### N11 달오름 라벨 판독의 반복과 모델 비교 (N3 추가 실행)

- **질문**: N3의 라벨 판독은 같은 조건으로 다시 읽어도 같은가(N11a)? Opus 5.5는 Sonnet과 같은 라벨을 읽는가(N11b)? 글자 모양 묶음의 "일관됨" 판정이 실행이나 모델에 따라 바뀌는가?
- **입력**: N3와 같은 512개 항목과 같은 이미지(`output/ntok-api/dalorum/label-items.json`, SHA-256 `fdd1bb83…`, 이미지 요약 `f4ca87b7…`). 새로 그리지 않는다.
- **실행**:
  - N11a: 고정 조건 그대로 한 번 더. 실행 이름 `api-sonnet-high-labels-r2`.
  - N11b: 모델만 Opus 5.5(`claude-opus-5-5`)로 바꾼다. effort `high`, 프롬프트, thinking, `max_tokens`는 같다. 실행 이름 `api-opus-high-labels`.
  - 두 실행 모두 2026-12-09에 `plan`(API 키 없이, 보낸 것 없음)을 돌려 `run.json`을 고정했다.
- **지표** (`score_label_readings.py --compare-with`; 라벨 문자열을 만드는 규칙은 N3와 같다):
  1. 항목마다 N3(`api-sonnet-high-labels`)와 라벨 문자열이 같은지: 같음 / 다름 / 한쪽만 답 / 둘 다 답 없음. 둘 다 답한 항목에서 같음의 비율, 다섯 필드(`is_seat`, `zone`, `row`, `number`, `confidence`)가 모두 같은 항목 수도 적는다.
  2. N3의 지표(묶음 순수성, 에이전트 이름표와의 일치, 실패·확신하지 않는 답, 라벨이 담긴 필드)를 각 실행에 대해 따로 잰다. N11b에서는 Opus만으로 잰 글자 모양 묶음 순수성(일관됨 / 일관되지 않음 / 정렬된 라벨 없음)이 핵심이다.
  3. 묶음 42개의 일관됨 판정을 N3와 비교한다: 두 실행 모두 일관되고 글자가 같음 / 모두 일관되지만 글자가 다름 / 한쪽만 일관됨 / 둘 다 아님.
  4. N11a는 안정성(같은 판독기의 반복), N11b는 두 모델 사이의 일치다. 어느 것도 정확도가 아니다.
- **눈여겨볼 결과**: N11a에서 라벨이 바뀐 항목이 하나라도 있는 경우(첫 공연장 Sonnet `high`는 70칸 × 다섯 번에서 바뀐 답이 없었다). 실행이나 모델에 따라 일관됨 판정이나 제안 글자가 달라지는 묶음. 두 모델이 둘 다 읽었는데 라벨이 다른 항목.
- **비용** (Batch 가격 추정): N11a 약 $3.1(`plan` 상한 $3.54, `--assume-output-tokens 300`), N11b 약 $6.3(`plan` 상한 $7.09). 합계 약 $9.4. 제출 상한 `--max-cost`는 N11a 5, N11b 9.
- **출력**: 각 실행 폴더에 `label-scores.json`, `label-readings.csv`, `label-compare-api-sonnet-high-labels.json`과 그 실행의 `glyph-names.model-suggested.csv`. N3의 제안 파일(`output/ntok-api/dalorum/glyph-names.model-suggested.csv`)은 덮어쓰지 않는다(다른 실행의 파일이면 스크립트가 거부한다).
- **작성 시점**: 이 절은 N3 Batch를 제출한 뒤, N3 판독 결과를 하나도 보기 전에 썼다.

```powershell
$da = 'experiments/seatmap-pdf/output/ntok-api/dalorum'
& $seatmapPython experiments/seatmap-pdf/claude_preread.py submit --name api-sonnet-high-labels-r2 --model sonnet --effort high --cells "$da/label-items.json" --output-dir $da --assume-output-tokens 300 --max-cost 5
& $seatmapPython experiments/seatmap-pdf/claude_preread.py submit --name api-opus-high-labels --model opus --effort high --cells "$da/label-items.json" --output-dir $da --assume-output-tokens 300 --max-cost 9
& $seatmapPython experiments/seatmap-pdf/claude_preread.py collect --name api-sonnet-high-labels-r2 --output-dir $da
& $seatmapPython experiments/seatmap-pdf/claude_preread.py collect --name api-opus-high-labels --output-dir $da
& $seatmapPython experiments/seatmap-pdf/score_label_readings.py "$da/api-sonnet-high-labels-r2" --compare-with "$da/api-sonnet-high-labels" --suggestions "$da/api-sonnet-high-labels-r2/glyph-names.model-suggested.csv"
& $seatmapPython experiments/seatmap-pdf/score_label_readings.py "$da/api-opus-high-labels" --compare-with "$da/api-sonnet-high-labels" --suggestions "$da/api-opus-high-labels/glyph-names.model-suggested.csv"
```

### N8 해오름 전체를 Opus로 (모델 사이 불일치로 오류 찾기)

- **질문**: 사람 정답 없이, 두 모델(Sonnet N1, Opus N8)이 다르게 읽은 칸이 오류 후보를 찾는 데 쓸모가 있는가? 다른 칸은 몇 개이고, 행 조각 구조 검사는 그중 어느 쪽을 가리키는가?
- **입력**: N1과 같은 1,209칸, 같은 이미지(`items-n1.json`). 새로 그리지 않는다.
- **조건**: 모델만 Opus 5.5(`claude-opus-5-5`)로 바꾼다. 나머지는 고정 조건 그대로. 실행 이름 `n8-opus-high`.
- **지표** (`score_ntok_readings.py all`):
  1. 답 없음 비율, 확신 분포, 행 조각 구조 검사(N1과 같은 지표).
  2. N1과의 칸 단위 일치(같음 / 다름 / 한쪽만 답 / 둘 다 답 없음).
  3. 둘 다 읽었는데 번호가 다른 칸마다 구조 검사 경고가 어느 쪽 답에 붙는지: N8만 / N1만 / 둘 다 / 둘 다 아님(`differ_vs_n1-sonnet-high_segment_flags`). 같은 방식으로 각 실행과 로컬 OCR을 비교한다(`differ_vs_local_ocr_segment_flags`). 이 집계는 1차 실행(N1, N2)에도 같이 나온다.
  4. N2와 N1의 차이(같은 모델의 반복)와 나란히 적는다. 모델 사이 차이가 반복 차이보다 많은지 본다.
- **눈여겨볼 결과**: 두 모델이 둘 다 읽었는데 다른 칸. 그중 구조 검사가 어느 쪽도 가리키지 않는 칸(구조로 설명되지 않는 불일치). 두 모델이 같은 번호를 읽었는데 구조 검사 경고가 붙는 칸(같은 방식으로 틀렸을 수 있는 칸).
- **한계**: 두 모델이 같은 답을 내도 정답이라는 뜻은 아니다. 구조 경고도 오류의 증거가 아니라 후보다. 사람 블라인드 표기가 생기면 이 후보가 실제 오류였는지 확인할 수 있다(`human` 모드가 N8도 채점한다).
- **비용**: 약 $10.79 (입력 약 4.49M 토큰 × $2/M, 출력 150 × 1,209 × $10/M). `plan` 상한 $13.88(`--assume-output-tokens 500`). 제출 상한 `--max-cost 14`.

### N9 Haiku를 전체 칸에 (가장 싼 모델로 충분한가)

- **질문**: Haiku 5.5는 Sonnet·Opus와 같은 번호를 얼마나 읽는가? 비용은 Sonnet의 약 1/20이다. 이 비용 차이를 쓸 만한 일치인가?
- **입력**: 해오름 1,209칸(`items-n1.json`, N9a)과 하늘 494칸(`items-n4.json`, N9b). 각각 N1, N4와 같은 이미지.
- **조건**: 모델만 Haiku 5.5(`claude-haiku-5-5`). 나머지는 고정 조건 그대로. 실행 이름은 두 도면 모두 `n9-haiku-high`(폴더가 다르다).
- **지표**:
  - 해오름: 답 없음 비율, 구조 검사, N1(Sonnet)·N8(Opus)과 각각의 칸 단위 일치, 다른 칸의 구조 경고 쪽.
  - 하늘: 답 없음 비율, N4 Sonnet·N4 Opus와 각각의 칸 단위 일치, OCR 채택 73칸에서 OCR과의 일치.
  - 실행별 실제 비용(입력·출력 토큰)과, 같은 칸을 읽은 Sonnet 실행의 실제 비용의 비.
- **눈여겨볼 결과**: N7(150칸)에서 본 Haiku의 일치가 전체 칸에서도 비슷한지. Haiku만 다르게 읽은 칸이 구조 검사에 걸리는지. 하늘의 작은 숫자에서 답 없음이나 불일치가 Sonnet보다 많은지.
- **한계**: 첫 공연장에서 Haiku는 반복할 때 답이 바뀌었다. 한 번의 실행이라 이 흔들림은 재지 않는다.
- **비용**: N9a 약 $0.27, N9b 약 $0.17. `plan` 상한 $0.35, $0.20. 제출 상한 `--max-cost` 0.5, 0.3.

### N10 하늘 조각을 더 크게 (숫자 36 px)

- **질문**: 7 px 숫자를 18 px가 아니라 36 px로 키운 조각을 주면 판독이 달라지는가? 원본 정보는 같고 크기만 다르다.
- **입력**: N4와 같은 494칸, 같은 도면 전체 이미지. 확대 조각만 36/7배(약 5.14배, LANCZOS)로 새로 그렸다(`make_ntok_items.py haneul --n10` → `items-n10.json`, `crops-x36/`, 약 674~715 px). 여백·빨간 사각형 그리기는 N4와 같다. 회전하지 않는다.
- **조건**: Sonnet 5.5 `high`, 고정 조건 그대로. 실행 이름 `n10-sonnet-high-x36`.
- **지표**: 답 없음 비율. N4 Sonnet과의 칸 단위 일치. 이 차이를 N4b(같은 조건의 반복)와 N4 Sonnet의 차이와 나란히 적는다. OCR 채택 73칸에서 OCR과의 일치.
- **눈여겨볼 결과**: N4와 다른 칸이 N4b 기준선보다 많은지. 답 없음이 줄거나 느는지.
- **한계**: 업스케일은 정보를 더하지 않는다. 차이가 나도 모델이 큰 이미지를 다르게 처리한다는 뜻이지, 더 정확하다는 뜻은 아니다(사람 표기 전까지).
- **비용**: 약 $3.56. `plan` 상한 $4.19. 제출 상한 `--max-cost 4.5`.

### N8~N10 예산과 순서

| 순서 | 실험 | 도면 | 실행 | 모델 | 항목 | 추정 (Batch) | `plan` 상한 (출력 500) | `--max-cost` |
| ---: | --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| 1 | N8 | 해오름 | `n8-opus-high` | Opus | 1,209 | $10.79 | $13.88 | 14 |
| 2 | N9a | 해오름 | `n9-haiku-high` | Haiku | 1,209 | $0.27 | $0.35 | 0.5 |
| 3 | N9b | 하늘 | `n9-haiku-high` | Haiku | 494 | $0.17 | $0.20 | 0.3 |
| 4 | N10 | 하늘 | `n10-sonnet-high-x36` | Sonnet | 494 | $3.56 | $4.19 | 4.5 |
| | 합계 | | | | 3,406 | $14.79 | $18.62 | 19.3 |

- 추정 방식은 1차 계획과 같다(시각 토큰 + 항목당 1,057 토큰, 출력 150 토큰).
- 위 예산 규칙을 따른다. 제출 직전에 "collect한 실행의 실제 비용 + 아직 collect하지 않은 실행(N11 포함)의 `--max-cost`"를 다시 계산한다. 넣었을 때 $75를 넘으면 그 실행과 뒤의 실행은 제출하지 않는다. 빼는 순서는 뒤에서부터다: N10 → N9b → N9a → N8.
- 이 규칙은 비용만 본다. 1차 실행의 판독 결과로 N8~N10을 고르거나 빼지 않는다.
- 네 실행 모두 2026-12-09에 `plan`(API 키 없이, 보낸 것 없음)을 돌려 `run.json`을 고정했다.

### N8~N10 작성 시점

이 절은 1차 실행 13개를 제출하는 동안, 1차 실행 결과를 하나도 `collect`하기 전에 썼다. 1차 판독 결과는 보지 않았다. 이미 알고 있던 것은 1단계의 로컬 OCR 집계(해오름 1,204/1,209 채택, `11`→`1` 오독; 하늘 73/494 채택)와 검출 수뿐이다. N10 조각은 그리기 확인을 위해 한 장(입력 이미지)을 눈으로 보았다.

```powershell
$he = 'experiments/seatmap-pdf/output/ntok-api/haeorum'
$hn = 'experiments/seatmap-pdf/output/ntok-api/haneul'
& $seatmapPython experiments/seatmap-pdf/make_ntok_items.py haneul --n10   # API 없음, 이미 실행함
& $seatmapPython experiments/seatmap-pdf/claude_preread.py submit --name n8-opus-high --model opus --effort high --output-dir $he --cells "$he/items-n1.json" --assume-output-tokens 500 --max-cost 14
& $seatmapPython experiments/seatmap-pdf/claude_preread.py submit --name n9-haiku-high --model haiku --effort high --output-dir $he --cells "$he/items-n1.json" --assume-output-tokens 500 --max-cost 0.5
& $seatmapPython experiments/seatmap-pdf/claude_preread.py submit --name n9-haiku-high --model haiku --effort high --output-dir $hn --cells "$hn/items-n4.json" --assume-output-tokens 500 --max-cost 0.3
& $seatmapPython experiments/seatmap-pdf/claude_preread.py submit --name n10-sonnet-high-x36 --model sonnet --effort high --output-dir $hn --cells "$hn/items-n10.json" --assume-output-tokens 500 --max-cost 4.5
# 실행마다 collect 뒤 채점 (API 없음)
& $seatmapPython experiments/seatmap-pdf/score_ntok_readings.py all
```
