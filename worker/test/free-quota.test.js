import { test } from "node:test";
import assert from "node:assert/strict";
import { reserveGemini, summarize, rank, summarizeLink } from "../src/gemini.js";
import { fakeD1 } from "./d1.js";

test("무료 요약 한도는 명시적으로 켜기 전까지 0이며 D1 오류에도 API를 쓰지 않는다", async () => {
  assert.equal(await reserveGemini({ DB: fakeD1() }), false);
  assert.equal(await reserveGemini({ GEMINI_FREE_DAILY_LIMIT: "3" }), false);
});

test("D1 예약은 중복 실행을 막고 태평양 자정에 일일 한도를 초기화한다", async () => {
  const env = { DB: fakeD1(), GEMINI_FREE_DAILY_LIMIT: "2" };
  const t = Date.parse("2026-12-12T07:56:00Z");
  const take = (delta) => reserveGemini(env, new Date(t + delta * 1000));
  assert.deepEqual((await Promise.all([take(0), take(0)])).sort(), [false, true]);
  assert.equal(await take(59), false);
  assert.equal(await take(61), true);
  assert.equal(await take(125), false);
  assert.equal(await take(240), true);
});

test("즉시 요약·아침 요약·링크 저장은 한도를 공유하고, 429 재시도 없이 원문으로 대체한다", async (t) => {
  const prev = globalThis.fetch;
  t.after(() => { globalThis.fetch = prev; });
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response("", { status: 429 }); };
  const env = { DB: fakeD1(), GEMINI_API_KEY: "test", GEMINI_FREE_DAILY_LIMIT: "1" };
  const item = { title: "A title", summary: "Original first sentence. Rest." };
  assert.deepEqual(await summarize(env, "source", item), ["Original first sentence."]);
  assert.equal(await rank(env, [item]), null);
  assert.equal(await summarizeLink(env, item), "");
  assert.equal(calls, 1);
});

test("아침 요약에 유튜브 제목을 Gemini로 전송하지 않는다", async (t) => {
  const prev = globalThis.fetch;
  t.after(() => { globalThis.fetch = prev; });
  const prompts = [];
  globalThis.fetch = async (_, init) => {
    prompts.push(JSON.parse(init.body).contents[0].parts[0].text);
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: '[{"i":0,"tier":1,"cat":"기타","line":"요약"}]' }] } }] });
  };
  const env = { DB: fakeD1(), GEMINI_API_KEY: "test", GEMINI_FREE_DAILY_LIMIT: "1" };
  const video = { source: "유튜브 · Latent Space", title: "Video title" };
  const article = { source: "GeekNews", title: "Article title" };
  assert.equal(await rank(env, [video]), null);
  const ranked = await rank(env, [video, article]);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /Article title/);
  assert.doesNotMatch(prompts[0], /Video title/);
  assert.deepEqual(ranked.map((entry) => entry[1]), ["", "요약"]);
});
