import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { watch, alertKey, formatInstant, isQuiet, isKorean } from "../src/watch.js";
import { pick, parse, INSTANT, DIGEST, SLOTS } from "../src/sources.js";
import { fakeD1 } from "./d1.js";

const rss = (...ids) => `<rss>${ids.map((i) => `<item><title>글 ${i}</title><link>https://x/${i}</link><guid>${i}</guid><description><![CDATA[<p>본문 ${i}. 둘째]]></description></item>`).join("")}</rss>`;
const CYCLE = SLOTS.length * 60_000;
const cycleStart = Math.floor(Date.UTC(2026, 10, 14, 1) / CYCLE) * CYCLE;
const at = (minute) => new Date(cycleStart + minute * 60_000); // 10시 전후 KST (무음 아님)
const slot = (id) => SLOTS.findIndex(([s]) => s.id === id);
const CLAUDE_CODE = slot("claude-code"), GEEKNEWS = slot("geeknews");

let env, sent, feed, tgOk, realFetch;
beforeEach(() => {
  env = { DB: fakeD1(), TG_TOKEN: "t", TG_CHAT_ID: "1" }; // GEMINI_API_KEY 없음 → 원문 첫 문장으로 대체
  sent = []; tgOk = true; feed = rss("a");
  realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.telegram.org/")) {
      sent.push(JSON.parse(init.body));
      return Response.json({ ok: tgOk, result: {} });
    }
    return typeof feed === "number" ? new Response("", { status: feed }) : new Response(feed);
  };
});
afterEach(() => { globalThis.fetch = realFetch; });
const rows = (sql) => env.DB.raw.prepare(sql).all();

test("공식 블로그를 제외하고 분당 하나, 유튜브 7채널·하루 440회로 순환한다", () => {
  assert.equal(SLOTS.length, 36);
  assert.ok(SLOTS.every((s) => s.length === 1));
  const fastNews = new Set(["aitimes", "geeknews", "hn", "pytorchkr"]);
  const excluded = ["anthropic", "openai", "gemini"];
  const start = Date.UTC(2026, 10, 14, 1, 53);
  const occurrences = new Map();
  for (let minute = 0; minute < 24 * 60; minute++) {
    const { id } = pick(new Date(start + minute * 60_000));
    assert.ok(!excluded.includes(id), id);
    if (!occurrences.has(id)) occurrences.set(id, []);
    occurrences.get(id).push(minute);
  }
  for (const { id } of [...INSTANT, ...DIGEST]) {
    const hits = occurrences.get(id);
    const slower = ["github", "sdk-ts", "arxiv", "yt-latent", "yt-aiengineer", "yt-nomad"];
    const gap = fastNews.has(id) ? 9 : slower.includes(id) ? 36 : 18;
    assert.equal(hits?.length, 1440 / gap, id);
    assert.ok(hits.slice(1).every((t, i) => t - hits[i] === gap), id);
  }
  assert.equal([...occurrences.keys()].filter((id) => id.startsWith("yt-")).length, 7);
  assert.equal([...occurrences].filter(([id]) => id.startsWith("yt-")).reduce((n, [, hits]) => n + hits.length, 0), 440);
});

test("첫 실행은 기록만, 다음 차례에 새 글만 버튼과 함께 보낸다", async () => {
  await watch(env, at(CLAUDE_CODE));
  assert.equal(sent.length, 0);
  assert.equal(rows("SELECT * FROM seen").length, 1);

  feed = rss("b", "a", "b").replaceAll("<title>글 b</title>", "<title>New model b</title>").replaceAll("본문 b. 둘째", "Body b. Second"); // 같은 글이 두 번 나와도 한 번만
  await watch(env, at(CLAUDE_CODE));
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /<b>New model b<\/b>\n\nBody b\.\n/); // 영어 글: 요약 실패 → 원문 첫 문장
  assert.equal(sent[0].disable_notification, false);
  const key = await alertKey("Claude Code 릴리스", "b");
  assert.equal(sent[0].reply_markup.inline_keyboard[0][0].callback_data, `u:${key}`);
  assert.deepEqual(rows("SELECT key, url FROM alerts").map((r) => ({ ...r })), [{ key, url: "https://x/b" }]);

  await watch(env, at(CLAUDE_CODE)); // 이미 보낸 글은 다시 보내지 않는다
  assert.equal(sent.length, 1);
  assert.equal(rows("SELECT * FROM runs").length, 3);
});

test("보내기 실패한 글은 기록하지 않고 1시간 뒤 다시 시도한다", async () => {
  await watch(env, at(CLAUDE_CODE));
  feed = rss("b", "a"); tgOk = false;
  await watch(env, at(CLAUDE_CODE));
  assert.equal(rows("SELECT * FROM seen WHERE id = 'b'").length, 0);
  assert.equal(rows("SELECT * FROM retry").length, 1);
  tgOk = true;
  const before = sent.length; // 실패한 시도도 sent에 남는다
  await watch(env, at(CLAUDE_CODE + SLOTS.length)); // 다음 차례: 아직 대기 중 → 건너뜀
  assert.equal(sent.length, before);
  await watch(env, at(CLAUDE_CODE + 4 * SLOTS.length)); // 72분 뒤 같은 차례: 다시 시도
  assert.equal(sent.length, before + 1);
  assert.equal(rows("SELECT * FROM retry").length, 0);
  assert.equal(rows("SELECT * FROM seen WHERE id = 'b'").length, 1);
});

test("한 번에 3건까지만 알리고 넘친 글은 잃지 않게 아침 요약 대기열로", async () => {
  await watch(env, at(CLAUDE_CODE));
  feed = rss("1", "2", "3", "4", "5", "a");
  await watch(env, at(CLAUDE_CODE));
  assert.equal(sent.length, 3);
  assert.deepEqual(rows("SELECT id FROM queue ORDER BY id").map((r) => r.id), ["4", "5"]);
  assert.equal(rows("SELECT new_items FROM runs").at(-1).new_items, 5);
  await watch(env, at(CLAUDE_CODE));
  assert.equal(sent.length, 3);
});

test("23~08시 KST는 모든 출처를 알림 없이 대기열에, 낮에는 아침 요약 출처도 즉시 알림", async () => {
  const night = (m) => new Date(Math.floor(Date.UTC(2026, 10, 14, 15) / CYCLE) * CYCLE + m * 60_000); // 00시 전후 KST
  await watch(env, night(GEEKNEWS)); // GeekNews 첫 실행
  await watch(env, night(CLAUDE_CODE));
  feed = rss("b", "a");
  await watch(env, night(GEEKNEWS));
  await watch(env, night(CLAUDE_CODE)); // 즉시 알림 출처도 밤에는 대기열
  assert.equal(sent.length, 0);
  assert.deepEqual(rows("SELECT source, id FROM queue ORDER BY source").map((r) => ({ ...r })),
    [{ source: "Claude Code 릴리스", id: "b" }, { source: "GeekNews", id: "b" }]);
  await watch(env, night(GEEKNEWS));
  assert.equal(rows("SELECT * FROM queue").length, 2);
  feed = rss("c", "b", "a");
  await watch(env, at(GEEKNEWS)); // 낮: GeekNews도 바로 보낸다
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /\[GeekNews\]/);
  assert.doesNotMatch(sent[0].text, /본문 c/); // 한국어 글은 요약 없이 제목·링크만
});

test("주간 리포트로 아침 요약에 옮긴 출처는 낮에도 대기열", async () => {
  await watch(env, at(CLAUDE_CODE));
  env.DB.raw.prepare("INSERT INTO settings VALUES ('Claude Code 릴리스', 'digest', '2026-11-14T00:00:00Z')").run();
  feed = rss("b", "a");
  await watch(env, at(CLAUDE_CODE));
  assert.equal(sent.length, 0);
  assert.equal(rows("SELECT * FROM queue").length, 1);
});

test("읽기 실패는 health에 쌓이고 성공하면 지워진다", async () => {
  feed = 429;
  await watch(env, at(CLAUDE_CODE));
  await watch(env, at(CLAUDE_CODE));
  assert.equal(rows("SELECT fails FROM health")[0].fails, 2);
  feed = rss("a");
  await watch(env, at(CLAUDE_CODE));
  assert.equal(rows("SELECT * FROM health").length, 0);
});

test("기존 Anthropic 파서는 중복 경로를 제거한다 (운영 순환에서는 제외)", () => {
  const items = parse({ type: "anthropic" }, '<a href="/news/claude-x">x</a><a href="/news/claude-x">x</a><a href="/news/b-2">');
  assert.deepEqual(items.map((i) => i.id), ["https://www.anthropic.com/news/claude-x", "https://www.anthropic.com/news/b-2"]);
});

test("제외된 글뿐인 첫 피드도 기준점을 남겨 다음 정식 릴리스를 보낸다", async () => {
  const codex = at(slot("codex"));
  feed = rss("a-alpha");
  await watch(env, codex);
  assert.equal(sent.length, 0);
  feed = rss("b", "a-alpha");
  await watch(env, codex);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /글 b/);
});

test("유튜브: 키는 헤더로만, 리디렉션 금지, 실패 기록에 예외 원문(키)이 남지 않는다", async () => {
  const yt = slot("yt-aiscene");
  env.YT_KEY = "SECRET";
  let init;
  globalThis.fetch = async (url, i) => { init = i; assert.doesNotMatch(String(url), /SECRET/); throw new TypeError("bad header SECRET"); };
  await watch(env, at(yt));
  assert.equal(init.headers["x-goog-api-key"], "SECRET");
  assert.equal(init.redirect, "manual");
  assert.deepEqual(rows("SELECT last_error FROM health").map((r) => r.last_error), ["요청 실패 (TypeError)"]);
  globalThis.fetch = async () => new Response("", { status: 403 });
  await watch(env, at(slot("yt-teddynote"))); // 다음 채널
  assert.ok(rows("SELECT last_error FROM health").some((r) => r.last_error === "HTTP 403"));
});

test("유튜브 새 영상은 Gemini 없이 제목만으로 즉시 알림", async () => {
  const yt = slot("yt-aiscene"), same = SLOTS.length; // 같은 채널이 다시 오는 간격
  env.YT_KEY = "k"; env.GEMINI_API_KEY = "g"; env.GEMINI_FREE_DAILY_LIMIT = "1";
  const vids = (...ids) => JSON.stringify({ items: ids.map((v) => ({ snippet: { title: `New AI video ${v}`, resourceId: { videoId: v } } })) });
  const tgFetch = globalThis.fetch, gemini = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("generativelanguage")) gemini.push(url); // summarize가 예외를 삼키므로 끝난 뒤 건수로 본다
    return String(url).includes("googleapis.com/youtube") ? new Response(feed) : tgFetch(url, init);
  };
  feed = vids("a");
  await watch(env, at(yt)); // 첫 실행: 기록만
  feed = vids("b", "a");
  await watch(env, at(yt + same));
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /<b>New AI video b<\/b>\n\n<a href="https:\/\/www\.youtube\.com\/watch\?v=b">/);
  assert.equal(gemini.length, 0);
});

test("HN·GitHub JSON 파싱과 include/exclude", () => {
  const hn = parse(DIGEST[0], JSON.stringify({ hits: [{ objectID: "1", title: "New AI agent" }, { objectID: "2", title: "Rust 2.0", url: "https://r" }] }));
  assert.deepEqual(hn, [{ id: "1", title: "New AI agent", summary: "", url: "https://news.ycombinator.com/item?id=1" }]);
  const gh = parse(DIGEST[2], JSON.stringify({ items: [{ full_name: "a/b", description: "agent kit", html_url: "https://github.com/a/b" }] }));
  assert.equal(gh[0].title, "a/b — agent kit");
  assert.match(DIGEST[2].url(at(0)), /created:%3E2026-11-07&/);
  const ytSrc = INSTANT.find((s) => s.type === "youtube");
  assert.throws(() => ytSrc.headers({}), /YT_KEY 없음/);
  assert.deepEqual(ytSrc.headers({ YT_KEY: "k" }), { "x-goog-api-key": "k" });
  assert.match(ytSrc.url, /playlistId=UUqjmg0AJYxGcLBgGKTsU2sQ&/);
  assert.doesNotMatch(ytSrc.url, /key=/);
  const nomad = INSTANT.find((s) => s.id === "yt-nomad");
  const clips = { items: ["Codex 에이전트 써보기", "추석 연휴 일상"].map((title, i) => ({ snippet: { title, resourceId: { videoId: String(i) } } })) };
  assert.deepEqual(parse(nomad, JSON.stringify(clips)).map((it) => it.title), ["Codex 에이전트 써보기"]);
  assert.deepEqual(parse(ytSrc, JSON.stringify({ items: [{ snippet: { title: "에이전트 써보기", resourceId: { videoId: "abc" } } }] })),
    [{ id: "abc", title: "에이전트 써보기", url: "https://www.youtube.com/watch?v=abc", summary: "" }]);
  const kr = DIGEST.find((s) => s.type === "discourse");
  // 실제 응답처럼 fancy_title이 먼저, 글 안에 posters 배열·중괄호 든 제목
  const topic = (id, title) => ({ fancy_title: title, id, title, slug: `t-${id}`, posters: [{ user_id: 9, extras: "latest" }] });
  const json = JSON.stringify({ users: [{ id: 9, username: "u" }], topic_list: { can_create_topic: false, topics: [topic(1, '모델 "A" {공개}]'), topic(2, "에이전트")] } });
  assert.deepEqual(parse(kr, json.slice(0, json.lastIndexOf('"slug":"t-2"') + 5)), [ // 잘린 응답: 끝까지 온 글만
    { id: "1", title: '모델 "A" {공개}]', url: "https://discuss.pytorch.kr/t/t-1/1", summary: "" },
  ]);
  assert.deepEqual(parse(kr, json).map((i) => i.id), ["1", "2"]);
  const spaced = JSON.stringify({ suggested: { topics: [topic(7, "x")] }, topic_list: { topics: [topic(1, "y")] } }, null, 1);
  assert.deepEqual(parse(kr, spaced).map((i) => i.id), ["1"]); // topic_list 밖 topics·콜론 뒤 공백
  const codex = INSTANT.find((s) => s.name === "Codex 릴리스");
  const atom = '<feed><entry><id>1</id><title>0.9.0</title></entry><entry><id>2</id><title>0.9.0-alpha.1</title></entry></feed>';
  assert.deepEqual(parse(codex, atom).map((i) => i.id), ["1"]);
  assert.throws(() => parse(INSTANT[1], "<rss></rss>"), /0건/);
});

test("JSON 출처가 상한보다 크면 잘린 JSON을 파싱하지 않고 읽기 실패로 둔다", async () => {
  const prefix = JSON.stringify({ hits: [{ objectID: "1", title: "AI news" }] }).padEnd(32 * 1024);
  const encoder = new TextEncoder();
  feed = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(prefix));
      controller.enqueue(encoder.encode(" "));
      controller.close();
    },
  });
  await watch(env, at(slot("hn")));
  assert.match(rows("SELECT last_error FROM health")[0].last_error, /상한/);
});

test("알림 형식·무음 시간·키", async () => {
  assert.equal(await alertKey("OpenAI 공식 블로그", "abc"), "b77f7f280020"); // GitHub 버전 alert_key와 같은 값
  assert.equal(isQuiet(new Date(Date.UTC(2026, 10, 14, 14, 0))), true); // 23시 KST
  assert.equal(isQuiet(new Date(Date.UTC(2026, 10, 14, 23, 0))), false); // 08시 KST
  const t = formatInstant("<src>", { title: "a".repeat(400), url: 'https://x/?a=1&b="2"' }, ["한 줄 <b>"]);
  assert.ok(t.includes("a".repeat(300) + "…</b>"));
  assert.ok(t.includes("한 줄 &lt;b&gt;\n\n"));
  assert.ok(t.includes('href="https://x/?a=1&amp;b=&quot;2&quot;"'));
});

test("한국어 판별: 한국어면 요약 생략, 영어·버전 번호면 요약", () => {
  assert.equal(isKorean("구글, 제미나이에 월렛 연결 AI agent"), true);
  assert.equal(isKorean("Show HN: An agent framework for Claude"), false);
  assert.equal(isKorean("v2.1.325"), false);
  assert.equal(isKorean("Claude Code 2.1 출시"), false); // 한글이 30% 미만이면 다른 언어로 본다
});
