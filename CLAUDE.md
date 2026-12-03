# 프로젝트: CartLog (크롬 확장프로그램)

## 개요
쿠팡, 네이버쇼핑, 11번가, 알리익스프레스 구매 내역을 자동 수집·관리하는 크롬 확장프로그램

## 파일 구조
```
mjshoppinglist/
├── CLAUDE.md
├── README.md
├── privacy.html
└── files/                  ← 크롬 확장프로그램 실제 파일 (이 폴더를 크롬에 로드)
    ├── manifest.json        ← 확장프로그램 설정
    ├── app.html             ← 메인 UI (categories.js → drivers/* → app.js 순서로 로드)
    ├── app.js               ← 메인 로직 (상태/UI/렌더링/동기화/백업 + 수집 진입점)
    ├── background.js        ← 백그라운드 스크립트
    ├── categories.js        ← 카테고리 분류 규칙
    ├── app.js.bak           ← 리팩토링 전 app.js 백업
    ├── drivers/             ← 팝업 측 "전체 수집" 드라이버 (확장 팝업에서 실행)
    │   ├── common.js        ← injectCollector, collectAllYears(11번가/네이버), 탭 대기 헬퍼
    │   ├── aliexpress.js    ← collectAllPagesAli + 상세 큐 처리(getAliDetailNames 등)
    │   ├── naver.js         ← collectNaverPayAll
    │   ├── kurly.js         ← collectAllKurly
    │   └── gmarket.js       ← collectAllGmarket
    ├── collectors/          ← 쇼핑몰 페이지에 주입되는 DOM 파서 (executeScript files 주입)
    │   ├── common.js        ← 공통 헬퍼(waitStable/parseDate/getCategory) + 디스패처 run()
    │   ├── coupang.js       ├ 쿠팡 (__NEXT_DATA__ 파싱)
    │   ├── naver.js         ├ 네이버 + 네이버페이
    │   ├── eleven.js        ├ 11번가
    │   ├── aliexpress.js    ├ 알리익스프레스
    │   ├── kurly.js         ├ 컬리
    │   └── gmarket.js       └ 지마켓
    └── icons/               ← 아이콘
```

### 수집 아키텍처 (분리 구조)
- **drivers/** — 확장 팝업에서 실행. 페이지 넘김·전체 기간 순회 등 오케스트레이션. `app.html`에서 `<script>`로 로드되어 전역 스코프를 공유한다(`app.js`의 `collectFromTab`/`collectAuto`가 호출).
- **collectors/** — 쇼핑몰 페이지의 isolated world에 주입되는 DOM 파서. `injectCollector`가 `categories.js` + `collectors/*.js`를 `executeScript({files})`로 주입한 뒤, `window.__cartlog.run(allPages)`를 호출해 URL에 맞는 파서를 실행한다. 각 파서는 `window.__cartlog.collectors`에 등록되고, 헬퍼는 `window.__cartlog.helpers`에서 가져온다.
- ⚠️ collectors는 `func:` 직렬화가 아닌 **파일 주입** 방식이므로 외부 파일을 참조할 수 있다(`categories.js`의 `classifyItem` 공유와 동일 원리).

## 주요 기능
- 쿠팡 / 네이버페이 / 11번가 / 알리익스프레스 주문 내역 자동 수집
- 목록 보기 (정렬, 검색, 필터) / 그래프 보기 (도넛 차트)
- 카테고리 자동 분류 및 수동 편집
- 알리익스프레스 USD → KRW 환율 자동 변환 (Frankfurter API)
- CSV 내보내기
- 구글 시트 연동 (Apps Script 웹앱)
- 개인화 태그 기능

## 기술 스택
- Vanilla JS (프레임워크 없음)
- Chrome Extension Manifest V3
- Chrome Storage (로컬 스토리지)
- Google Apps Script (시트 연동)
- Frankfurter API (환율)

## 배포 절차 (GitHub 릴리스 + 크롬 웹스토어)
1. `files/manifest.json`의 `version`을 올린다 — 웹스토어는 **이전 업로드보다 높은 버전**만 받는다.
2. 전 파일 문법 검사: `node --check` (files/*.js, drivers/*.js, collectors/*.js) + manifest JSON 파싱.
3. README `## 수정 기록`에 버전 항목 추가 → 커밋·푸시.
   - main 푸시 시 `.github/workflows/release.yml`이 manifest 버전으로 태그·릴리스(zip)를 자동 생성 (같은 태그가 있으면 건너뜀).
4. **웹스토어용 zip은 별도로 만든다** — 릴리스 zip은 `mj-shopping-list-vX/files/manifest.json` 구조라 웹스토어에서 거부된다.
   웹스토어 zip은 `files/` **안의 내용물**을 최상위에 두고 `app.js.bak` 등은 제외:
   ```powershell
   $stage="$env:TEMP\cartlog-webstore"; Remove-Item -Recurse -Force $stage -EA 0; Copy-Item -Recurse files $stage
   Get-ChildItem $stage -Recurse -Include *.bak,.DS_Store -Force | Remove-Item -Force
   Compress-Archive -Path "$stage\*" -DestinationPath "CartLog-v<버전>-webstore.zip" -Force
   ```
   (`*.zip`은 .gitignore 처리됨)
5. 대시보드 입력 문구(설명·권한 사유·데이터 사용 등)는 `STORE_LISTING.md`에서 복사. 기능이 바뀌면 이 파일도 갱신.
   ⛔ manifest `description`(=스토어 요약)과 스토어 설명에 **쇼핑몰 이름을 나열하지 않는다** — v3.4.0이 키워드 스팸으로 반려됨. 새 쇼핑몰을 추가해도 README에만 적는다.
   ⚠️ 웹스토어 페이지는 크롬 보안 정책상 확장프로그램(Claude in Chrome 포함)이 조작·캡처할 수 없다 — 입력은 사용자가 직접.
6. 업로드는 사용자가 직접: [Chrome 웹스토어 개발자 대시보드](https://chrome.google.com/webstore/devconsole) → CartLog → 패키지 → 새 패키지 업로드 → 제출.
   - host_permissions/permissions를 바꾼 버전은 심사가 길어지고, 기존 사용자에게 권한 재승인 요청이 뜬다.
   - 개인정보처리방침은 저장소의 `privacy.html` → GitHub Pages(main 루트)로 게시: https://stepersjmj-hash.github.io/mjshoppinglist/privacy.html
   - ⚠️ GitHub 계정이 `JooMyungjin` → `stepersjmj-hash`로 바뀜. 예전 계정의 `JooMyungjin/mjshoppinglist`(Pages: joomyungjin.github.io)는 별도 저장소로 남아 있고 자동 동기화되지 않는다.
     웹스토어 대시보드의 방침 URL을 새 주소로 바꾸기 전까지는 privacy.html을 고치면 예전 저장소에도 반영해야 한다:
     `gh api -X PUT repos/JooMyungjin/mjshoppinglist/contents/privacy.html -f message=... -f content=<base64> -f sha=<기존 sha>`

## 코딩 규칙
1. 파일 수정 후 결과 출력하기 전에 검증하고 알려주기
2. 수정하기 전 수정 계획을 먼저 세우고 수정여부 확인 후 진행
3. 확실하지 않은 정보는 미리 알려주기
4. 작업 완료 후 작업내용 가이드(readme) 업데이트