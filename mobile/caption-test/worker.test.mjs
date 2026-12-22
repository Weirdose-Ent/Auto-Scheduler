import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "./src/_worker.js";

const ask = (init, env = { AI: { run: () => assert.fail("must not run") } }) => worker.fetch(new Request("https://x.test/transcribe", init), env);

test("speech-to-text needs a sign-in, a POST and sound", async () => {
  assert.equal((await ask({ method: "GET" })).status, 405);
  assert.equal((await ask({ method: "POST", headers: { "Content-Type": "text/plain" }, body: "x" })).status, 415);
  assert.equal((await ask({ method: "POST", headers: { "Content-Type": "audio/mp4" }, body: "x" })).status, 401);
  assert.equal((await ask({ method: "POST", headers: { "Content-Type": "audio/mp4", "Cf-Access-Jwt-Assertion": "a.b.c" }, body: "x" })).status, 401);
});

test("words come back flat, trimmed and timed", () => {
  const words = worker._test.flatWords({ segments: [{ words: [{ word: " Hello", start: 0.1, end: 0.4 }, { word: " ", start: 1, end: 2 }] }, {}, { words: [{ word: " there.", start: 0.5, end: 0.9 }] }] });
  assert.deepEqual(words, [{ text: "Hello", start: 0.1, end: 0.4 }, { text: "there.", start: 0.5, end: 0.9 }]);
});
