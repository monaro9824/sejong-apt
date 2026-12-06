# 세종·대전·청주·서울 아파트 실거래가

국토교통부 실거래가 공개 자료로 만든 아파트 시세 지도 앱(웹앱, 홈 화면 설치 가능)입니다.

- 앱: `index.html` (카카오맵, 바텀시트 UI, 관심 단지·비교·전세가율)
- 데이터: `data/<지역코드>.json` — GitHub Actions(`.github/workflows/update-data.yml`)가 매일 한국 시간 새벽 5시에 `scripts/update.mjs`로 자동 갱신
- 단지 위치: `data/geo.json` — 카카오 로컬 API로 미리 계산
- 동 경계: `geo-*.json` — 통계청 SGIS(공공누리 제1유형) 행정동 경계를 가공한 vuski/admdongkor 데이터(CC BY 4.0)

## 필요한 비밀값 (Settings → Secrets and variables → Actions)
- `MOLIT_KEY`: 공공데이터포털 인증키(아파트 매매 실거래가 상세, 아파트 전월세 실거래가 활용신청 필요)
- `KAKAO_REST_KEY`: 카카오 디벨로퍼스 REST API 키

## 수동 실행
Actions → 실거래 데이터 업데이트 → Run workflow
