# 범람

범람은 보호자가 멀리 있는 가족의 침수 위험을 살피고 안부를 확인하는 웹앱입니다. 보호자는 3D 지도에서 해운대센트럴호텔 앞 횡단보도의 시연 수심을 확인합니다. 화면 속 인물의 발목이나 무릎까지 물이 닿는 모습을 보고, 가족에게 대피 카드를 보낼 수 있습니다. 피보호자가 카드를 직접 확인하면 보호자 화면에 확인 시각이 표시됩니다.

## 빠른 시작

Node.js 24와 npm을 설치한 뒤 아래 명령을 실행합니다. 가상 호우 시연은 API 키 없이 실행할 수 있습니다.

```sh
git clone https://github.com/RLDID/beomram.git
cd beomram/code/web
npm ci
npm run build
npm run preview -- --host 127.0.0.1 --port 4173 --strictPort
```

브라우저에서 [범람 실행](http://127.0.0.1:4173/)을 열어 **시연 계정**을 선택합니다. 웹앱, API, [시연 데이터](data/examples)를 읽는 메모리 SQLite가 한 프로세스에서 실행됩니다.

## 가족 카드 시연

세 기기나 서로 다른 브라우저 프로필에서 같은 서버 주소를 엽니다. 역할 세션은 쿠키를 사용하므로 한 브라우저의 일반 탭들은 같은 계정을 공유합니다.

| 화면 | 주소 | 해볼 일 |
| --- | --- | --- |
| 가상 환경 제어 | `/guardian-demo?role=operator` | **가상 시나리오**를 선택하고 **침수 위험**을 누릅니다. 강수량과 시각도 직접 조절할 수 있습니다. |
| 보호자 | `/guardian-demo?role=guardian` | **가족** 탭에서 횡단보도의 수심과 할머니 모델을 확인합니다. **어머니에게 대피 알림 보내기**로 카드를 미리 본 뒤 **이대로 보내기**를 누릅니다. |
| 피보호자 | `/guardian-demo?role=ward` | **우리 가족 소식**에 열린 카드에서 수심과 행동 안내를 읽고 **확인했어요**를 누릅니다. 보호자에게 확인 시각이 전달됩니다. |

처음에는 **현재 날씨** 모드로 열립니다. 이 모드에서는 최근 1시간 관측 강수량을 제공하고, 가상 시나리오에서 지도와 카드에 표시하는 수심은 시연용 계산값입니다. 카드는 열려 있는 웹앱으로 전달됩니다. 브라우저가 소리를 허용하면 피보호자가 카드를 확인할 때까지 경보음이 반복됩니다.

스마트폰과 노트북을 함께 쓰려면 접근을 제한한 시연망에서 `npm run preview -- --host 0.0.0.0 --port 4173 --strictPort`로 실행하고 각 기기가 노트북의 네트워크 주소로 접속합니다. 시연 계정은 비밀번호 없이 선택하는 방식입니다. 실기기 GPS를 쓰려면 HTTPS와 브라우저의 위치 권한이 필요합니다. 수록된 고정 시연 지점은 GPS 없이 사용할 수 있습니다.

## 기상·수문 API 연결

현재 날씨 화면에 실황을 표시하려면 공공데이터포털에서 **기상청 단기예보 조회서비스** 활용을 신청합니다. 저장소 루트의 [`.env.example`](.env.example)을 `.env`로 복사하고 아래 항목에 인증키의 **Decoding** 값을 입력합니다. 이 키는 서버에서만 읽습니다. [기상청 단기예보 조회서비스](https://www.data.go.kr/data/15084084/openapi.do)

```dotenv
KMA_FORECAST_SERVICE_KEY=
```

빌드를 마친 뒤 기존 서버를 종료하고 `code/web`에서 아래 명령으로 다시 시작합니다. Node가 루트의 환경 파일을 먼저 읽어 서버 프로세스에 전달합니다.

```sh
node --env-file=../../.env ./node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4173 --strictPort
```

**현재 날씨**에서 해운대의 관측 시각과 최근 1시간 강수량을 확인합니다. 서버는 초단기실황 `getUltraSrtNcst`의 `RN1`을 읽습니다. 조회할 수 없으면 화면에 **관측값 없음**이 표시됩니다.

다음 두 연동은 백엔드 수집 도구에서 별도로 사용할 수 있습니다. [수집 도구](code/backend/api/collect.js)

| 자료 | 서버 환경변수 | 제공처 |
| --- | --- | --- |
| 공식 기상특보 현황·이력 | `KMA_WARNING_SERVICE_KEY` | [기상청 기상특보 조회서비스](https://www.data.go.kr/data/15000415/openapi.do) |
| 관측소 하천 수위·공식 홍수예보 | `HRFCO_API_KEY` | [한강홍수통제소 표준수문DB](https://www.data.go.kr/data/3040409/openapi.do) |

두 서비스의 키도 저장소 루트의 `.env`에 입력할 수 있습니다. 예를 들어 기상특보 키를 추가했다면, 저장소 루트에서 다음 명령으로 특보 현황을 조회합니다.

```sh
node --env-file=.env code/backend/api/collect.js warning-status
```

## 범람 API 사용

좌표 조회 API는 위도 `lat`, 경도 `lon`을 받습니다. 서버가 실행 중일 때 [해운대 시연 지점의 침수 예측](http://127.0.0.1:4173/api/v1/flood-forecast?lat=35.16094&lon=129.16720)이나 [같은 지점의 특보](http://127.0.0.1:4173/api/v1/alerts?lat=35.16094&lon=129.16720)를 열면 JSON 응답을 확인할 수 있습니다. 기본 조회 응답의 `data_mode: "fixture"`는 시연 데이터를 뜻합니다.

가족 API의 기본 경로는 `/demo-api/v1`입니다. 브라우저가 시연 계정으로 로그인하면 서버가 역할별 세션 쿠키를 발급합니다.

| 요청 | 용도 |
| --- | --- |
| `GET /state?view=family` | 보호자·피보호자가 등록 지점의 수심과 가족 상태 조회 |
| `PUT /environment-mode` | 운영자가 `current` 또는 `scenario` 모드 선택 |
| `POST /notifications` | 보호자가 카드 보내기 |
| `POST /notifications/{id}/receipt` | 피보호자가 카드 열람(`opened`) 또는 직접 확인(`confirmed`) 기록 |

요청 본문과 응답 타입은 클라이언트와 중계 코드에 있습니다. [웹 클라이언트](code/web/src/guardian/api.ts) · [역할별 중계](code/web/server/guardian-demo.mjs)

## 지도와 데이터 출처

- 건물·도로·해안은 © OpenStreetMap contributors 자료를 사용합니다. [ODbL 1.0](https://www.openstreetmap.org/copyright)
- 지면 표고는 Neal & Hawker의 FABDEM V1-2 일부를 해운대 지역으로 발췌·변환했습니다. [원자료](https://research-information.bris.ac.uk/en/datasets/fabdem-v1-2/) · [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)
- 토지피복은 ESA WorldCover 2021 v200의 해운대 부분을 일반화했습니다. [원자료](https://doi.org/10.5281/zenodo.7254221) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

레이어별 권리 표시와 가공 내용은 [지도 데이터 이용 조건](code/web/public/operator-world/NOTICE.txt)에 있습니다.
