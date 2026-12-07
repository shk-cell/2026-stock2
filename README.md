# 부평중학교 모의투자프로그램

모의투자 시스템과 학년도별 운영 자료를 관리한다.

## 학생 로그인 ON OFF

관리자 로그인 후 상단의 **학생 접속 관리** 버튼으로 학생 로그인만 ON/OFF 한다. OFF에서는 학생 Auth 계정을 비활성화하며, ON에서는 이 스위치 때문에 잠근 계정만 다시 활성화한다. 관리자 로그인과 기존 랭킹·거래·투자 기록 화면은 유지한다. 원래부터 비활성화된 계정은 ON에서도 유지한다.

기존 관리자 전용 `createUser` API의 `SET_SITE_ACCESS` 작업을 사용한다. 서버 소스는 `functions/site-access`에 있고, 검증은 `node --test functions/site-access/access.test.cjs`로 실행한다. 배포 대상은 `firebase deploy --only functions:createUser,firestore:rules`로 제한한다. 화면은 GitHub Pages에서 제공한다.

## 2026학년도 운영 자료

- [운영 정리](2026/운영정리.md): 수업과 참여 현황, 수상 결과 및 자료 목록
- [수상자료 HTML](2026/우승자/수상자료.html): 확정 수상자 5명과 인쇄용 시상 진행 자료
- [강의교안](<2026/강의교안/주식투자 첫걸음.html>)
- [거래 기록 조회](2026/투자기록/investment-history-2026-12-03.html)

첨부 원본은 `2026/운영자료`에 로컬 보관한다. 계정정보와 참여 명단은 Git 추적에서 제외한다.

## 시스템 파일

| 파일 | 용도 |
| --- | --- |
| `index.html`, `app.js` | 학생 모의투자 화면 |
| `login.html` | 로그인 화면 |
| `admin.html`, `admin.js` | 관리자 화면 |
| `config.js` | Firebase 연결 설정 |
| `firebase.json`, `.firebaserc`, `firestore.*` | Firebase 프로젝트 및 Firestore 규칙·인덱스 |
| `scripts/export-investment-history.cjs` | 저장 스냅샷에서 거래 기록 HTML·Markdown 내보내기 |

거래 기록 내보내기의 기본 출력 폴더는 `2026/투자기록`이다. 다른 학년도를 처리할 때는 출력 폴더를 지정한다.
