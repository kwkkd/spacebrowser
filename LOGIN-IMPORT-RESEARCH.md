로그인 정보 가져오기 조사 메모

Chrome 공식 안내: https://support.google.com/chrome/answer/13068232?hl=en&co=GENIE.Platform%3DDesktop
Chrome은 Google Password Manager 설정에서 비밀번호를 파일로 내보낼 수 있고, 가져온 뒤 CSV 파일을 삭제하라고 안내한다.

Edge 공식 안내: https://support.microsoft.com/en-us/edge/export-passwords-from-microsoft-edge
Edge는 Passwords 화면에서 Export passwords를 제공한다.

Firefox 공식 안내: https://support.mozilla.org/en-US/kb/export-login-data-firefox
Firefox는 about:logins에서 Export Logins를 제공하며, CSV에는 평문 비밀번호가 들어가므로 공유·업로드하지 말고 작업 후 삭제하라고 경고한다.

설계 결론: 저장된 비밀번호는 브라우저의 암호화 DB를 직접 복사하지 않고 사용자가 브라우저에서 명시적으로 내보낸 CSV를 앱의 파일 선택기로 가져온다. 쿠키·세션은 브라우저별 암호화 및 App-Bound Encryption 때문에 임의 복사 방식으로 구현하지 않으며, 먼저 공식적인 브라우저 내보내기 또는 사용자가 선택한 쿠키 파일 기반의 명시적 가져오기만 고려한다.
