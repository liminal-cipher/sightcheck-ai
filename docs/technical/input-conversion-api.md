# 입력 자료와 HTTP API

> 도면을 3D 모델로 바꾸는 데 필요한 입력 자료와, 변환·시야 계산·운영자 저장·게시를 맡는 HTTP API의 계약.
>
> 지금 유효한 문서 · 2026-10-01 작성, 2026-12-09 코드와 대조 · [문서 목차](../README.md)

변환 응답의 엔진 버전은 0.2.0, 서버 health의 엔진 버전은 0.3.0이다. 경로·오류 코드·한도는 `server/api.mjs`, `server/repository.mjs`, `src/conversion.js`, `src/model.js`와 `tests/`의 테스트를 기준으로 적었다.

## 입력 자료

### 현재 화면과 같은 결과를 얻기 위한 입력

현재 화면은 **실측 좌표에 공통 무대·조명·좌석 자산을 결합한 스타일 표현**이다. 실제 공연장의 모든 외관을 사진처럼 복원한 결과가 아니다. 이 수준의 시야 시뮬레이션에는 Blender가 필요하지 않다.

| 자료 | 필요한 내용 | 현재 활용 | 누락 시 |
| --- | --- | --- | --- |
| 좌석 평면도 1장 | 정투영·균일 축척 PNG/JPEG/WebP, 무대 전면과 좌석 중심이 보임 | 로컬 OCR 후보 → 사람 확인 → 2D 좌표 | 축척 없는 예매 그림·원근 사진은 이 변환 경로 사용 불가 |
| 실제 거리 | 무대 전면 두 끝의 픽셀 좌표와 실제 폭(m), 무대 깊이 | 픽셀→미터 변환 및 무대 구성 | 거리 계산 불가, 실측 필요 |
| 높이 자료 | 좌석별 바닥 높이, 무대 바닥 높이, 분석할 전면 영역 높이 | 카메라 눈높이 및 가림 계산 | 좌석 높이를 0으로 임의 채우지 않음 |
| 가림 구조물 | 난간·기둥·타워·세트의 중심 좌표와 폭·높이·깊이, 공연 배치 | 화면과 광선 계산에 같은 박스 사용 | 현장 조사로 확인; 누락 구조물을 자동 발견하지 않음 |
| 현장 대조 사진 | 대표 좌석의 정면 사진, 좌석명·공연 배치·촬영일·눈높이·렌즈 정보 | 운영자 사진 첨부와 현장 대조 기록 | 결과는 검수 전 추정으로 유지 |

운영자가 가진 도면이 건축 PDF/DWG라면 우선 **동일 축척의 평면도 이미지를 추출**한다. 제품에는 PDF/DWG 자동 파서, 원근 보정, 여러 층 도면의 자동 정합이 없다. 별도의 [좌석 배치도 판독 실험](../../experiments/seatmap-pdf/experiment-guide.md)은 제품 변환 경로에 통합되지 않았다. `/index.html`의 도면 변환 화면은 올린 이미지를 긴 변 2,000px 이하로 균일 축소하므로 **화면에 표시되는 이미지 좌표**를 사용한다. 원본 이미지에서 만든 좌표를 축소본과 섞으면 안 된다.

좌석 전체를 사진으로 찍을 필요는 없다. 파일럿에서는 난간 앞·뒷줄, 양끝, 기둥 옆 등 가림 경계의 대표 좌석 20개를 우선 대조한다. 사진 수는 복원 정확도를 보장하는 숫자가 아니라 첫 검수 계획이다. 촬영 시 카메라 위치·렌즈·수직 화각을 기록하고 비교 모델과 정렬한다. 스마트폰 '1배'가 수직 60°라는 뜻은 아니다.

### 입력 수준별 가능한 결과

| 입력 수준 | 가능한 결과 | 판단 |
| --- | --- | --- |
| 사진 한 장 | 외관 참고·현재 좌석의 실사진 안내 | 정확한 좌석별 3D 시야 생성 불가 |
| 축척 없는 예매 좌석도 | 좌석명 후보 추출 | 배열 그림의 간격을 실제 거리로 사용하면 안 됨 |
| 축척 도면 + 거리·높이 + 구조물 치수 | 경량 공간·좌석 카메라·고정 구조물 가림 | 이번에 구현한 경로 |
| 위 자료 + 대표 좌석 실사진 | 가림 오류 수정과 운영자 검수 | 유료 파일럿 전에 필요한 경로 |
| 겹쳐 찍은 다수 사진/영상 + 실측 기준 + 보정 | 사진 기반 외관 복원 후보 | COLMAP 등 별도 오프라인 파이프라인, 미구현 |

## 실행과 화면 흐름

설치 후 `npm run build`, `npm start`. `npm start`(`scripts/serve.mjs`)는 기본적으로 `127.0.0.1:4173`에서만 열린다. 포트는 `SIGHTCHECK_PORT`, 받을 주소는 `SIGHTCHECK_HOST`로 바꾼다. `127.0.0.1`·`localhost`·`::1`이 아닌 주소는 24자 이상의 `SIGHTCHECK_ADMIN_TOKEN`이 없으면 시작을 거부한다. 빌드는 API를 `dist/server/api.mjs`로 번들하고, `serve.mjs`는 `/server/…` 아래의 이 번들을 정적 파일로 내주지 않는다(404).

개발은 `npm run dev`로 같은 API를 Vite 개발 서버에 붙여 쓴다. 개발 서버는 CORS 헤더를 보내지 않고, 데이터 폴더를 정적 파일로 내주지 않는다.

`/index.html`의 도면 변환 흐름: 공연장 관리 → 변환 예시 불러오기 → 도면의 좌석 중심·기준점·치수 확인 → 사용 권한 및 검토 체크 → 변환 API 실행 → 변환 모델로 시야 보기. 예시는 직접 제작한 가상 도면이다. 실제 도면은 도면 선택 → AI 문자·좌표 후보 추출 → CSV에서 문자 중심을 실제 좌석 중심으로 수정 → 바닥 높이·구역·행 입력 → 무대 두 끝 지정 → 치수·구조물 입력 → 변환한다. OCR 결과에는 높이를 넣지 않는다. 누락된 값을 사람이 채워야 한다.

API는 **원본 사진을 받는 무조건적 image-to-3D 생성 API가 아니다.** 브라우저에서 자료를 읽고 검토한 좌표·치수를 API에 전달하는 구조다. 변환 작업은 원본 이미지·요청을 저장하지 않는다. `/index.html`의 사진 대조 기록과 적용 모델은 해당 브라우저 `localStorage`에 저장한다. `/operator.html`에서 저장한 모델·사진·검수·게시 기록과 원본 도면 그림은 서버의 `data/` 또는 `SIGHTCHECK_DATA_DIR` 폴더에 보관한다.

## API 공통 규칙

### 요청 본문

- 본문이 있는 요청은 `Content-Type: application/json`이어야 한다. 아니면 415다.
- 본문은 JSON 객체여야 한다. 읽을 수 없거나 배열이면 400이다.
- 본문 크기 한도는 기본 3MiB(3×1024×1024바이트)다. 로그인(`/api/v1/auth`)과 관객 사용 기록(`…/metrics`), 원본 도면 그림 삭제는 4KiB, 원본 도면 그림 올리기는 9MiB다. 넘으면 413이다. 오류 문장에는 "3MB", "4KB"처럼 적힌다.

### 운영자 인증

- **로컬 모드**(`SIGHTCHECK_ADMIN_TOKEN` 없음): 서버와 같은 PC에서 `127.0.0.1`·`localhost`·`[::1]` 주소로 연 요청만 운영자로 본다. 프록시를 거친 요청(`Forwarded`, `Via`, `X-Forwarded-*` 헤더가 있는 요청)은 같은 PC에서 왔더라도 운영자로 보지 않는다(403).
- **토큰 모드**(`SIGHTCHECK_ADMIN_TOKEN` 24자 이상): `POST /api/v1/auth`로 로그인해 받은 세션 쿠키(8시간) 또는 `Authorization: Bearer <token>` 헤더가 필요하다(없으면 401). 세션 쿠키에는 항상 `HttpOnly; SameSite=Strict; Secure`가 붙는다. 토큰 모드는 HTTPS 프록시 뒤에서 쓰는 것을 전제로 한다.
- 틀린 토큰(로그인 본문 또는 Bearer 헤더)은 1초 뒤에 답한다. 이렇게 기다리는 틀린 시도가 이미 10개이면 새 틀린 시도는 바로 429 `RATE_LIMITED`로 거절한다. 주소별 차단은 하지 않으며, 맞는 토큰은 기다리지도 거절되지도 않는다.
- `GET`·`HEAD`가 아닌 요청에 다른 출처의 `Origin`이 있거나 `Sec-Fetch-Site: cross-site`이면 403이다.

### 동시 수정

공연을 바꾸는 요청은 모두 `expectedRevision`(공연의 현재 `revision`)을 받는다. 다른 요청이 먼저 저장해 값이 다르면 409 `REVISION_CONFLICT`로 거절하고 아무것도 바꾸지 않는다. 운영자 화면은 이때 저장을 덮어쓰지 않고 최신 내용을 불러오라고 안내한다.

### 오류 응답

오류 본문은 `{"error": "안내 문장", "code": "코드", "field": "입력 이름"}`이다. `field`는 문제가 된 입력을 알 때만 붙는다. 사용자에게 보여 줄 수 있는 검증 문장만 그대로 돌려주고, 그 밖의 오류는 경로나 내부 정보를 숨긴 일반 문장과 500을 돌려준다(자세한 내용은 서버 로그에 남긴다).

| 상태 | `code` | 경우 |
| --- | --- | --- |
| 400 | `INVALID_INPUT` | JSON을 읽지 못함, 요청 주소(URL)를 해석하지 못함 |
| 401 | `AUTH_REQUIRED` | 토큰 모드에서 로그인하지 않았거나 `Authorization: Bearer` 헤더의 토큰이 틀림 |
| 401 | `AUTH_FAILED` | 틀린 토큰으로 로그인(`POST /api/v1/auth`) |
| 403 | `AUTH_REQUIRED` 또는 `INVALID_INPUT` | 로컬 모드에서 이 PC 밖이나 프록시를 거친 요청(`AUTH_REQUIRED`, 로그인 경로는 `INVALID_INPUT`), 다른 출처의 브라우저 요청(`INVALID_INPUT`) |
| 404 | `NOT_FOUND` | 없는 API 경로, 공간 프로젝트·공연·게시·복제할 공연·지울 원본 도면이 없음, 저장소에 없는 사진 ID, 저장된 파일이 사라짐, 공개 승인되지 않은 사진 |
| 405 | `INVALID_INPUT` | 그 경로가 받지 않는 메서드 |
| 409 | `REVISION_CONFLICT` | `expectedRevision`이 현재 공연과 다름 |
| 409 | `STALE_EVIDENCE` | 대조하려는 사진이 지금 배치(구조물·좌석·관람 대상)에서 찍은 것이 아님 |
| 410 | `PUBLICATION_STOPPED` | 게시를 멈췄거나, 배치·회차가 바뀌었거나, 게시한 좌석에 "차이 있음" 대조가 새로 남아 재검토 중 |
| 413 | `INVALID_INPUT` | 본문 크기 한도 초과 |
| 413 | `PHOTO_TOO_LARGE` | 현장 사진의 data URL이 2.2MiB 초과이거나 풀어 낸 사진이 1.5MiB 초과 |
| 413 | `PLAN_IMAGE_TOO_LARGE` | 원본 도면 그림이 6MiB 초과 |
| 415 | `INVALID_INPUT` | `Content-Type`이 JSON이 아님 |
| 415 | `UNSUPPORTED_IMAGE` | 현장 사진이나 원본 도면 그림이 PNG·JPEG·WebP가 아님 |
| 422 | `INVALID_INPUT` | 입력 값 문제(범위, 필수 값, 개수 한도 등) |
| 422 | `INVALID_IMAGE` | 현장 사진이나 원본 도면 그림을 읽을 수 없거나 내용이 선언한 형식과 다름 |
| 422 | `REVIEW_REQUIRED` | 검수 게시에 필요한 "사진과 일치" 기록이 없는 좌석이 있음 |
| 429 | `RATE_LIMITED` | 틀린 토큰 대기열이 가득 참, 한 게시의 관객 사용 기록이 1분에 300개를 넘음 |
| 500 | `STORE_UNREADABLE` | 저장소 파일 `state.json`을 읽을 수 없음 |
| 500 | `STORAGE_ERROR` | 파일 읽기·쓰기 같은 저장소 오류 |
| 500 | `SERVER_ERROR` | 그 밖의 서버 오류 |
| 503 | `STORE_BUSY` | 다른 작업이 저장소를 15초 넘게 쓰고 있음 |

## 경로

ID(`:id`, `:slug`, `:assetId`)는 소문자 16진수와 `-`로 된 UUID다. "운영자"는 위 인증이 필요하다는 뜻이다.

| 메서드와 경로 | 인증 | 하는 일 |
| --- | --- | --- |
| `GET /api/health` | 없음 | 엔진 버전과 한도 |
| `GET /api/v1/auth` | 없음 | 인증 방식과 지금 로그인 여부 |
| `POST /api/v1/auth` | 없음 | 로그인. 본문 `{"token"}`. 로컬 모드에서는 이 PC의 요청에만 성공 |
| `DELETE /api/v1/auth` | 없음 | 로그아웃(세션 쿠키 삭제) |
| `POST /api/v1/convert` | 운영자 | 도면 좌표 → 모델·카메라 |
| `POST /api/v1/sightline` | 운영자 | 한 좌석의 가림 계산 |
| `GET /api/v1/projects` | 운영자 | 공간 프로젝트(공연장) 목록 |
| `POST /api/v1/projects` | 운영자 | 공연장 만들기(201) |
| `GET /api/v1/projects/:id` | 운영자 | 공연장과 그 안의 공연 전체 |
| `POST /api/v1/projects/:id/events` | 운영자 | 공연 만들기(201) |
| `PATCH /api/v1/events/:id` | 운영자 | 공연 이름·적용 회차·모델·좌석 대응표 저장 |
| `POST /api/v1/events/:id/evidence` | 운영자 | 현장 사진 올리기 |
| `POST /api/v1/events/:id/reviews` | 운영자 | 현장 대조 결과 남기기 |
| `POST /api/v1/events/:id/publish` | 운영자 | 게시 |
| `POST /api/v1/events/:id/unpublish` | 운영자 | 게시 중지 |
| `GET /api/v1/events/:id/stats` | 운영자 | 이 공연의 모든 게시를 합친 관객 사용 횟수 |
| `PUT /api/v1/events/:id/plan-image` | 운영자 | 원본 도면 그림 올리기·바꾸기 |
| `DELETE /api/v1/events/:id/plan-image` | 운영자 | 원본 도면 그림 지우기 |
| `GET /api/v1/assets/:assetId` | 운영자 | 저장한 사진·원본 도면 그림 파일 |
| `GET /api/v1/publications/:slug` | 없음 | 관객 위젯이 읽는 게시 자료 |
| `GET /api/v1/publications/:slug/assets/:assetId` | 없음 | 관객에게 공개하기로 한 현장 사진 |
| `POST /api/v1/publications/:slug/metrics` | 없음 | 관객 사용 기록 1건 |

### GET /api/health

`ok: true`, `engineVersion: "0.3.0"`, `storage: "filesystem"`, 변환 한도 `maxSeats: 300`, 공연장 모델 한도 `maxVenueSeats: 5000`, `authMode: "local"` 또는 `"token"`을 반환한다.

### POST /api/v1/convert

입력 예시는 [engine-demo.json](../../public/engine-demo.json)이다.

```json
{
  "inputType": "rectified_plan",
  "name": "우리 공연장",
  "image": {"width": 1000, "height": 930},
  "calibration": {
    "stageLeft": [242, 110], "stageRight": [758, 110],
    "stageWidthM": 8.6, "audienceSide": 1
  },
  "stage": {"depthM": 3.6, "heightM": 0.6, "targetHeightM": 2.4},
  "seats": [
    {"label": "A1", "xPx": 338, "yPx": 455, "floorM": 0, "section": "1층", "row": 0}
  ],
  "obstacles": [
    {"id": "rail", "name": "전면 난간", "position": [0, 2.9, 8.0575],
     "size": [8.75, 1, 0.1], "layout": "all"}
  ],
  "rightsConfirmed": true,
  "positionsReviewed": true,
  "measurementsReviewed": true
}
```

기준점은 평면도의 무대 전면을 바라볼 때 왼쪽→오른쪽이다. 이미지 y는 아래가 양수다. 두 점을 잇는 벡터를 이미지에서 오른쪽으로 90° 돌린 방향에 객석이 있으면 `audienceSide: 1`, 반대면 `-1`이다. 서버는 잘못된 방향의 좌석을 거부한다. 픽셀 간 거리 20 미만인 기준점, 잘못된 숫자·중복 좌석·미검토 입력, 객체가 아닌 좌석 항목(`null` 등)도 422로 거부하고 `field`에 문제가 된 입력(예: `seats[0]`)을 적는다.

월드 좌표는 m 단위이며 x=무대 좌우, y=지면 기준 높이, z=객석 방향이다. 무대 전면의 분석 평면은 `[0, stage.heightM + 0.08, -0.25]`에서 시작한다. 구조물 `position`은 중심이고 `size`는 폭·높이·깊이이다. 이 변환 경로의 `schemaVersion` 2는 축에 정렬한 불투명 박스를 사용한다.

응답은 `model`(`schemaVersion` 2), `cameras`(좌석명·위치·정면 표적·수직 화각 60°·눈높이 1.2m), `report`(좌석 수·미터/픽셀·모델 JSON 크기·주의 조건)이다. `status`는 항상 `needs_site_review`. 이 응답이 현장 정확도를 인증하지 않는다. 외부 JSON에 `verified`를 넣어도 검수 완료로 신뢰하지 않는다.

현재 도면 변환은 평면 위치의 회전·이동·균일 축척 변환이다. 사진의 원근·국소 왜곡·늘어난 그림·층마다 다른 축척에는 적용할 수 없다. 서로 다른 층을 같은 이미지에 적절히 정렬해 준비하는 것도 현재는 운영자의 작업이다.

### POST /api/v1/sightline

```json
{"model": "변환 응답의 model 객체로 대체", "seatLabel": "C3", "layout": "theatre", "eyeHeightM": 1.2}
```

`model`은 `schemaVersion` 1·2·3 중 하나다. 지원 배치(`layout`)는 `theatre`/`concert`이고, 앉은 눈높이는 0.9~1.45m다. `layout`은 1·2에서 `layout` 값이 붙은 구조물을 고를 때만 쓰인다. 3의 구조물은 모두 `all`이라 `layout`에 따라 바뀌지 않는다. `schemaVersion` 3은 선택적인 `targetId`(관람 대상)도 받는다.

| 응답 값 | `schemaVersion` 1·2 | `schemaVersion` 3 |
| --- | --- | --- |
| `visible`, `lowerVisible` | 무대 전면 25×13 표본 중 가리지 않은 비율, 그중 아래쪽 표본의 비율(%) | 관람 대상 25×13 표본에서 같은 비율(%) |
| `distance` | 좌석과 무대 전면 중앙 사이의 수평 거리(m) | 눈 위치와 관람 대상 중심 사이의 3차원 거리(m) |
| `angle` | 좌석이 무대 중앙축에서 좌우로 벗어난 수평 각도(°) | 좌석이 향한 방향(`yaw`)과 관람 대상 중심 쪽 방향 사이의 수평 각도(°) |
| `causes` | 가림 원인 구조물별 표본 수 | 같음 |

이 값은 무대 전체의 정확한 면적 비율·만족도·화면 안에 들어오는 영역의 비율이 아니다. 현재는 화각 안의 표본만 따로 걸러 계산하지 않는다.

### 공간 모델 `schemaVersion` 3

운영자 화면과 공연장·공연 API가 저장하는 모델이다. 1·2 모델을 받으면 3으로 바꿔 저장한다.

- `venueType`: `theatre`(극장), `cinema`(영화관), `stadium`(경기장).
- `seats`: 1~5,000석. 좌석마다 `label`, `x`, `z`, `floor`(바닥 높이), `row`, `section`, `yaw`(좌석이 향한 방향, °).
- `targets`: 관람 대상 1~12개. 대상마다 `id`, `name`, 중심 `position`, 폭·높이 `size`, `rotation`(°). `activeTargetId`가 기본 대상이다.
- `obstacles`: 설치물 150개 이하. 중심 `position`, 폭·높이·깊이 `size`, `rotation`(°)을 받는 회전 박스다. 휘어진·구멍 난·유리 난간은 그대로 표현하지 못한다.
- 무대 크기 `stageWidth`(2~200m), `stageDepth`(1~150m), `stageHeight`(0~3m)와 `targetHeight`(0.1~20m): 값이 없거나 `null`이면 기본값(8.6, 3.6, 0.6, 2.4)을 넣는다. 값을 주었는데 범위 밖이거나 숫자가 아니면 422 `INVALID_INPUT`이고 `field`에 그 이름을 적는다. 운영자 화면의 **다른 도면 불러오기**도 같은 검사로 이런 파일을 거절한다.
- 3에서 무대 크기 값은 가림 계산(`visible`·`distance`·`angle`)에 쓰이지 않는다. 관객 위젯의 3D 화면도 벽과 바닥을 좌석과 관람 대상의 위치로 정하므로 이 값을 쓰지 않는다. 쓰는 곳은 운영자 화면의 입력 칸과 3D 미리보기의 "무대 폭" 치수 표시, 그리고 1·2 모델을 3으로 바꿀 때 첫 관람 대상의 크기와 위치를 정하는 것이다.

### 공연장과 공연

- `POST /api/v1/projects` 본문: `name`(1~40자), 선택 `model`. 모델이 없으면 가상 예시 공간으로 시작한다. 공연장은 100개까지다.
- `POST /api/v1/projects/:id/events` 본문: `name`(1~80자), 선택 `cloneEventId`. 복제하면 모델과 좌석 대응표만 복사하고, 현장 사진·대조 기록·게시·원본 도면 그림은 복사하지 않는다. 공연장마다 공연은 100개까지다.
- `PATCH /api/v1/events/:id` 본문: `expectedRevision`과 바꿀 값(`name`, `sessionLabel`(적용 회차), `model`, `seatMapping`). `seatMapping`은 예매 사이트의 좌석 ID(`externalId`)와 모델 좌석 이름(`seatLabel`)의 대응표로, 5,000개까지다.
- 저장할 때마다 `revision`이 1 오른다. 응답은 `{"event": …}`다.

### 현장 사진과 대조

- `POST /api/v1/events/:id/evidence` 본문: `expectedRevision`, `seatLabel`, `photoDataUrl`(JPEG·PNG·WebP를 base64로 쓴 data URL, 풀었을 때 1.5MiB 이하), `capturedAt`(`YYYY-MM-DD` 형식의 글자. 글자가 아니거나 날짜가 아니면 422), `eyeHeightM`(0.9~1.45), `lens`, `note`, `sharePhoto`(관객에게 보일지, 올릴 때만 정함), 선택 `targetId`. 공연마다 사진은 100개까지다.
- 사진 오류는 원본 도면 그림과 같은 방식으로 답하고 `field`는 `photoDataUrl`이다. data URL이 2.2MiB를 넘거나 풀어 낸 사진이 1.5MiB를 넘으면 413 `PHOTO_TOO_LARGE`, JPEG·PNG·WebP가 아니면 415 `UNSUPPORTED_IMAGE`, base64 data URL이 아니거나 내용이 형식과 맞지 않으면 422 `INVALID_IMAGE`, 사진이 없으면 422 `INVALID_INPUT`이다. 413 `INVALID_INPUT`은 요청 본문 전체가 3MiB를 넘을 때뿐이다.
- `POST /api/v1/events/:id/reviews` 본문: `expectedRevision`, `evidenceId`, `status`(`matched` 또는 `mismatch`), `note`. 사진을 찍은 뒤 배치가 바뀌었으면 409 `STALE_EVIDENCE`다. 공연마다 대조 기록은 1,000개까지다.
- 게시 중인 좌석과 관람 대상에 `mismatch`를 남기면 그 게시는 재검토 상태가 되어 410으로 멈춘다.

### 게시

- `POST /api/v1/events/:id/publish` 본문: `expectedRevision`, `mode`(`demo` 또는 `reviewed`), `seatLabels`(공개할 좌석), `rightsConfirmed: true`, `reviewer`(게시 책임자), `allowedOrigins`(위젯을 넣을 예매 사이트 origin, 12개까지). 적용 회차를 먼저 저장해야 한다.
- `reviewed`는 고른 좌석마다, 지금 배치와 기본 관람 대상에 대한 마지막 대조가 `matched`이고 그 대조의 사진이 눈높이 1.2m로 찍은 것이어야 한다. 하나라도 없으면 422 `REVIEW_REQUIRED`이며 좌석을 걸러 주지 않는다. `reviewed` 게시에는 기본 관람 대상만 들어간다.
- `demo`는 사진 대조 없이 게시한다. 관객 화면에 시연이라는 표시는 따로 나오지 않는다.
- 게시할 때마다 새 `slug`가 생기고 같은 공연의 예전 게시는 멈춘다. 멈춘 게시는 오래된 링크에 410을 답하고 사용 횟수를 합산하는 데 필요한 값만 남긴다.
- 게시는 그 시점 모델의 복사본에서 고른 좌석만 담는다. 배치(좌석·관람 대상·설치물·공간 종류)나 적용 회차가 바뀌면 게시가 멈춘다(410). 사진, `matched` 대조, 원본 도면 그림을 더하거나 공연 이름을 바꾸는 것만으로는 멈추지 않는다. 무대 크기(`stageWidth`·`stageDepth`·`stageHeight`·`targetHeight`)를 바꿔도 멈추지 않는다. 3에서는 이 값이 계산에도 관객 위젯의 3D 화면에도 쓰이지 않기 때문이다(위 `schemaVersion` 3 참고).

### 관객용 경로

- `GET /api/v1/publications/:slug`: `{"publication": …}`. 게시 책임자, 사용 횟수, 내부 ID는 빼고 준다. `evidence`에는 "사진과 일치" 대조가 있는 좌석의 촬영일·눈높이·렌즈와, 관객에게 공개하기로 한 사진의 `assetId`만 담는다.
- `GET /api/v1/publications/:slug/assets/:assetId`: 그 게시에 공개 사진으로 들어간 파일만 준다. 다른 파일은 404다.
- `POST /api/v1/publications/:slug/metrics` 본문: `{"kind": "view" | "compare" | "ticket_out"}`. 로그인이 필요 없으므로 게시마다 1분에 300개까지만 받는다(넘으면 429). 없는 게시에는 404, 멈춘 게시에는 410으로 먼저 답하므로, 지어낸 주소로는 실제 게시의 한도를 채울 수 없다. 횟수는 서버 메모리에 모았다가 5초 안에 저장한다. `npm start` 서버를 끌 때(SIGINT·SIGTERM)는 진행 중인 쓰기를 기다린 뒤 남은 횟수를 저장한다.

### 예매 사이트에 넣기

04 게시 단계가 주는 코드는 두 줄이다. 예매 사이트는 이 두 줄을 위젯을 둘 자리에 그대로 붙인다.

```html
<div data-sightcheck-publication="게시 slug" style="max-width:460px"></div>
<script src="https://시야체크 서버 주소/sightcheck-embed.js"></script>
```

- `public/sightcheck-embed.js`는 `data-sightcheck-publication`이 붙은 요소마다 위젯 iframe(`/viewer.html?publication=…`)을 한 번씩 만든다. 한 페이지에 위젯이 둘이거나 스크립트가 두 번 들어가도 된다. 위젯 서버 주소는 스크립트 자신의 주소에서 정하므로, 스크립트 주소를 절대 주소로 적으면 다른 서버에서 붙여도 된다.
- iframe은 높이 312px로 시작하고, 위젯이 알려 주는 높이에 맞춰(200~1200px) 모든 화면에서 위젯과 같은 높이를 유지한다. 예전에 붙인 고정 높이 iframe 코드도 그대로 동작하지만 높이는 따라가지 않는다.
- 04 게시 화면에는 좌석도 연결 방법이 나오지 않는다. 예매 사이트의 좌석도는 관객이 좌석을 누를 때 그 요소의 `element.sightcheck.selectSeat(좌석 이름)`을 부른다. 예매 사이트의 좌석 ID를 쓰면 `element.sightcheck.selectExternalSeat(ID)`이며, 공연의 `seatMapping`으로 좌석 이름을 찾는다.
- 위젯이 보내는 알림은 그 요소에 `sightcheck` DOM 이벤트로 오고, 내용은 `event.detail`이다. `detail.type`은 `ready`(`seatLabels`), `seat-changed`(`seatLabel`), `compare-changed`(`a`, `b`), `selection-unavailable`(게시하지 않은 좌석), `unavailable`(게시 중지·불러오기 실패), `resize`(`height`) 중 하나다.
- 스크립트 대신 직접 부를 수도 있다. `SightCheck.create({container, publicationId, baseUrl, onEvent})`는 `selectSeat`, `selectExternalSeat`, `destroy`, `iframe`을 돌려준다. `baseUrl`을 빼면 스크립트의 서버를 쓴다. 가상 예매 화면(`/integration.html`)이 이 방식을 쓴다.
- 위젯과 예매 사이트는 `postMessage`로 `{namespace: "sightcheck", version: 1, type, publicationId, …}`를 주고받는다. 위젯은 `allowedOrigins`에 적은 출처와 자기 출처의 부모 창에서 온 `select-seat`만 받고, 알림도 그 출처로만 보낸다. 처음 불러오기에 실패하면 `unavailable`과 `resize`만 출처를 가리지 않고 보낸다.
- `npm start`로 띄운 서버는 `/viewer.html`에 `Content-Security-Policy: frame-ancestors 'self'`와 `allowedOrigins`를 붙인다. 적은 사이트에서만 위젯을 넣을 수 있다.

### 원본 도면 그림

공연장이 공개한 원본 좌석 도면 그림을 공연마다 하나 저장한다. 운영자만 본다.

- `PUT /api/v1/events/:id/plan-image` 본문: `expectedRevision`, `dataUrl`(`data:image/png;base64,…`처럼 base64로 쓴 PNG·JPEG·WebP), `name`(화면에 보일 파일 이름, 제어 문자를 지우고 앞뒤 공백을 뺀 뒤 1~120자), 선택 `width`·`height`(1~20,000 사이 정수 픽셀). 그림은 base64를 풀었을 때 6MiB까지다. 파일의 첫 바이트가 선언한 형식과 맞아야 한다.
- 응답의 `event.planImage`는 `assetId`, `name`, `mime`, `bytes`, (보냈다면) `width`·`height`, `uploadedAt`이다. 저장 파일 이름은 서버가 새로 만든다.
- 다시 올리면 새 파일로 바꾸고 예전 파일은 저장이 끝난 뒤 지운다. 저장에 실패하면 새 파일을 지우고 예전 그림을 그대로 둔다.
- `DELETE /api/v1/events/:id/plan-image` 본문: `expectedRevision`. 지울 그림이 없으면 404 `NOT_FOUND`다.
- 둘 다 `revision`을 1 올리지만 게시를 멈추지 않는다. 그림 파일은 운영자 인증이 필요한 `GET /api/v1/assets/:assetId`로만 받을 수 있고, 게시 자료나 관객용 사진 경로에는 들어가지 않는다. 공연을 복제할 때 복사하지 않는다.
- 운영자 화면은 좌석도 패널의 **좌석 | 원본 도면** 전환으로 이 그림을 보여 주고, 409를 받으면 최신 공연을 불러와 한 번 더 보내므로 그림 때문에 편집 충돌이 나지 않는다([시연 순서](demo-walkthrough.md#운영자-화면에서-게시하기)).

| 오류 | 상태 | `code` | `field` |
| --- | --- | --- | --- |
| `dataUrl` 없음 | 422 | `INVALID_INPUT` | `dataUrl` |
| PNG·JPEG·WebP가 아닌 형식(GIF, SVG 등) | 415 | `UNSUPPORTED_IMAGE` | `dataUrl` |
| data URL이 아님, base64가 아님·잘림, 내용이 형식과 다름, 16바이트 미만 | 422 | `INVALID_IMAGE` | `dataUrl` |
| 6MiB 초과 | 413 | `PLAN_IMAGE_TOO_LARGE` | `dataUrl` |
| 본문 9MiB 초과(삭제는 4KiB 초과) | 413 | `INVALID_INPUT` | 없음 |
| `name`이 비었거나 120자 초과 | 422 | `INVALID_INPUT` | `name` |
| `width`·`height`가 범위 밖 정수이거나 정수가 아님 | 422 | `INVALID_INPUT` | `width`·`height` |
| `expectedRevision`이 다름 | 409 | `REVISION_CONFLICT` | 없음 |

### 저장소의 동작

- 저장소는 데이터 폴더의 `state.json` 하나와 `assets/` 폴더의 사진·그림 파일이다.
- 같은 데이터 폴더를 쓰는 여러 프로세스(예: 서버가 켜진 채 `npm run demo`)는 `state.lock` 파일로 차례를 지킨다. 10초 넘게 남은 잠금은 멈춘 프로세스의 것으로 보고 지운다. 여러 프로세스가 같은 잠금을 동시에 지우지 않도록, 보조 파일 `state.lock.break`를 만든 하나만 잠금의 나이를 다시 확인한 뒤 지운다. 그래서 `state.lock.break`가 잠깐 보일 수 있다. 15초를 기다려도 차례가 오지 않으면 503 `STORE_BUSY`다.
- 쓰기는 임시 파일에 써서 디스크에 확정(fsync)한 뒤 `state.json`과 바꾼다. 바꾸기 직전의 정상본은 `state.json.bak`으로 남긴다. 저장에 실패하면 임시 파일과 그 요청이 만든 사진 파일을 지운다.
- `state.json`을 읽을 수 없으면 덮어쓰지 않고 모든 요청에 500 `STORE_UNREADABLE`을 답한다. 운영자가 서버 로그를 보고 `state.json.bak`으로 직접 복구한다.

## 경량화의 실제 의미

20석 예시(`engine-demo.json`)를 변환한 모델의 JSON은 2,411바이트(약 2.4KB)다. 이는 **좌표·치수 모델 데이터만의 크기**다. Three.js를 포함한 화면 JS, 스타일, OCR WASM·언어 모델까지 2.4KB라는 뜻은 아니다. 화면 JS와 OCR 파일은 최초에 별도로 읽으며 OCR은 실행할 때 내려받는다. 저장용 JSON을 변경하면 공통 자산으로 모든 좌석을 다시 표시한다.

좌석은 등받이·방석·팔걸이를 합친 극장 의자 모양 하나를 `InstancedMesh` 하나로 모든 좌석에 재사용하고, 화면 변화가 있을 때 렌더링한다. 바닥이 높은 좌석 아래의 받침 상자도 상자 하나를 늘리고 옮겨 쓰는 `InstancedMesh`이며, 바닥을 5m 칸으로 나눠 칸마다 하나씩 만든다. 좌석 시점 카메라가 뒤쪽 칸을 그리지 않고 건너뛰게 하기 위해서다. 도면 모델이 최대 300석, 운영자 모델이 최대 5,000석을 받는다는 입력 한도와, 실제 모바일에서 그만큼의 좌석을 원활하게 조작한다는 검증은 다르다. 대형 경기장에는 좌석 구역 분할·`LOD`·정적 이미지 캐시와 성능 실측이 추가로 필요하다.

## 검증 범위

`npm test`(2026-12-09 기준 73개)가 이 문서의 계약을 확인한다. 주요 파일은 다음과 같다.

- [conversion.test.js](../../tests/conversion.test.js): 도면→기존 모델 좌표·가림 일치, 회전/이동 불변, 사진만 있는 입력·높이 누락·미검토·중복 거부, 검수 상태 위조 불신, HTTP 변환/계산/오류 응답.
- [workflow.test.js](../../tests/workflow.test.js): 저장·복제, 동시 수정 거절, 게시와 재검토, 인증·쿠키·출처 검사, 프록시 요청, 틀린 토큰 지연과 `AUTH_FAILED`, 모든 404의 `NOT_FOUND`, 범위 밖 무대 크기의 422와 `field`, 본문 크기, 오류 문장 숨김, 여러 프로세스의 잠금과 멈춘 잠금 지우기, 저장 실패 정리, 손상된 저장소, 사용 기록 모음과 제한(없는 게시는 한도에 넣지 않음), 서버를 끌 때 진행 중인 쓰기 기다리기, 멈춘 게시 정리.
- [plan-image.test.js](../../tests/plan-image.test.js): 원본 도면 그림의 저장·교체·삭제, 그림과 현장 사진의 오류 코드와 `field`, 글자가 아닌 촬영일 거절, 토큰 모드 인증, 게시에 들어가지 않음, 저장 실패 때 파일 정리.
- [plan-view.test.js](../../tests/plan-view.test.js): 운영자 화면의 원본 도면 보기(맞춤·확대 단계·끌기 범위), 올리기 전 형식·크기·가로세로 확인, 그림만 바뀐 버전을 편집 충돌로 보지 않는 규칙.
- `dev-server.test.js`, `serve.test.js`: 개발 서버의 CORS·데이터 폴더 차단, `serve.mjs`의 서버 번들 차단과 잘못된 URL 처리.

합성 입력의 검증이며 실제 공연장 OCR 인식률과 시야 정확도 실적이 아니다. 날짜별 결과는 [검증 기록](verification-log.md)에 있다.

주요 코드: [conversion.js](../../src/conversion.js), [model.js](../../src/model.js), [api.mjs](../../server/api.mjs), [repository.mjs](../../server/repository.mjs), [engine-studio.js](../../src/engine-studio.js).
