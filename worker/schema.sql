-- 새 D1 기준 스키마. CREATE TABLE IF NOT EXISTS라 이미 있는 DB에 다시 적용해도 된다 (열을 바꾸면 ALTER TABLE을 함께 둔다)
-- 이미 본 글 (출처별). 첫 실행 폭탄을 막기 위해 처음 본 출처는 기록만 한다
CREATE TABLE IF NOT EXISTS seen (source TEXT NOT NULL, id TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (source, id));
-- 실행 기록: 실행마다 읽은 바이트·건수 (Workers 로그는 3일만 남는다)
CREATE TABLE IF NOT EXISTS runs (at TEXT NOT NULL, source TEXT NOT NULL, received INTEGER, bytes INTEGER, items INTEGER, new_items INTEGER, failed INTEGER);
-- 보내기에 실패한 글: 다시 시도할 시각. 계속 실패하는 글이 앞자리를 막아 뒤 글이 못 나가는 일을 막는다
CREATE TABLE IF NOT EXISTS retry (source TEXT NOT NULL, id TEXT NOT NULL, next_at TEXT NOT NULL, PRIMARY KEY (source, id));
-- 보낸 즉시 알림 (35일). 버튼 응답과 주간 리포트가 읽는다
CREATE TABLE IF NOT EXISTS alerts (key TEXT PRIMARY KEY, source TEXT NOT NULL, title TEXT, url TEXT, at TEXT NOT NULL);
-- 아침 요약 대기열
CREATE TABLE IF NOT EXISTS queue (source TEXT NOT NULL, id TEXT NOT NULL, title TEXT, url TEXT, at TEXT NOT NULL, PRIMARY KEY (source, id));
-- 출처별 연속 읽기 실패 (성공하면 행을 지운다)
CREATE TABLE IF NOT EXISTS health (source TEXT PRIMARY KEY, fails INTEGER NOT NULL, last_error TEXT, at TEXT NOT NULL);
-- 버튼 누름·보낸 메시지 (35일). update_id로 텔레그램 재전송을 한 번만 받는다. 주간 리포트가 읽는다
CREATE TABLE IF NOT EXISTS feedback (update_id INTEGER PRIMARY KEY, key TEXT, action TEXT NOT NULL, source TEXT, at TEXT NOT NULL);
-- 아침 요약 고정 구역: 보낸 링크(link)·🌙 자세히(later). 아침 요약이 보낸 뒤 지운다
CREATE TABLE IF NOT EXISTS pinned (kind TEXT NOT NULL, url TEXT NOT NULL, title TEXT, source TEXT, at TEXT NOT NULL, line TEXT, PRIMARY KEY (kind, url));
-- 이미 만든 DB에는 한 번만: ALTER TABLE pinned ADD COLUMN line TEXT;  (보낸 링크 원본 정리 한 줄, 2026-11-14)
-- 아침 요약 발송분: 메시지 조각(JSON 배열)과 보낸 조각 수. 다 보내면 지운다
CREATE TABLE IF NOT EXISTS outbox (batch TEXT PRIMARY KEY, messages TEXT NOT NULL, sent INTEGER NOT NULL, tries INTEGER NOT NULL, at TEXT NOT NULL);
-- 아침 요약 전체 목록 페이지 (35일). 주소 /digest/<batch>는 추측할 수 없는 무작위 값이다
CREATE TABLE IF NOT EXISTS digests (batch TEXT PRIMARY KEY, html TEXT NOT NULL, at TEXT NOT NULL, data TEXT);
-- 이미 만든 DB에는 한 번만: ALTER TABLE digests ADD COLUMN data TEXT;  (목록 JSON {items, ranks}: 열 때마다 👍 표시를 넣어 그린다, 2026-11-15)
-- 아침 요약 페이지에서 👍 누른 글 (batch의 i번째). 페이지와 같이 35일
CREATE TABLE IF NOT EXISTS likes (batch TEXT NOT NULL, i INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (batch, i));
-- 출처별 설정 바꾸기 (주간 리포트 버튼). 없으면 sources.js 기본값
CREATE TABLE IF NOT EXISTS settings (source TEXT PRIMARY KEY, mode TEXT NOT NULL, at TEXT NOT NULL);

-- 무료 Gemini 로컬 호출 예산: 분당 한 번, 계정 요금제와 별개인 부엉 자체 상한.
CREATE TABLE IF NOT EXISTS gemini_budget (id INTEGER PRIMARY KEY CHECK (id = 1), day TEXT NOT NULL, used INTEGER NOT NULL, last_ms INTEGER NOT NULL);
