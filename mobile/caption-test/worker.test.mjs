import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "./src/_worker.js";
import { retime } from "./src/edit.js";
import { RATE, findInSong } from "./src/match.js";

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

test("nova-3 words come back in the same shape", () => {
  const words = worker._test.novaWords({ results: { channels: [{ alternatives: [{ words: [{ word: "link", punctuated_word: "Link,", start: 1, end: 1.2, confidence: 0.9 }] }] }] } });
  assert.deepEqual(words, [{ text: "Link,", start: 1, end: 1.2 }]);
  assert.deepEqual(worker._test.novaWords({}), []);
});

const at = (...t) => t.map((text, i) => ({ text, start: i, end: i + 1 }));
test("fixing a word leaves the other words where they were", () => {
  assert.deepEqual(retime(at("a", "b", "c"), "a x c", 9), at("a", "x", "c"));
  assert.deepEqual(retime(at("a", "b", "c"), "a c", 9), [at("a")[0], { text: "c", start: 2, end: 3 }]);
  assert.deepEqual(retime(at("a", "b"), "a x y b", 9).map((w) => w.text), ["a", "x", "y", "b"]);
  const split = retime(at("a", "b", "c"), "a x y c", 9);
  assert.deepEqual(split.map((w) => [w.text, w.start]), [["a", 0], ["x", 1], ["y", 1.5], ["c", 2]]);
  assert.equal(retime([], "all new words", 9).length, 3);
  assert.equal(retime(at("a", "b"), "", 9).length, 0);
  assert.deepEqual(retime(at("a", "b", "c"), "a b", 9), at("a", "b"));
});

test("a noisy, echoing clip is found in the song, and a stranger isn't", async () => {
  let seed = 7;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0), seed / 2 ** 31 - 1);
  const song = Float32Array.from({ length: 60 * RATE }, rnd);
  const from = 21.5 * RATE;
  const clip = Float32Array.from({ length: 14 * RATE }, (_, i) => song[from + i] + 0.6 * song[from + i - 900] + 1.5 * rnd());
  const hit = await findInSong(song, clip);
  assert.ok(hit.sure && Math.abs(hit.offset - 21.5) < 0.01, JSON.stringify(hit));
  assert.equal((await findInSong(song, Float32Array.from({ length: 14 * RATE }, rnd))).sure, false);
});
