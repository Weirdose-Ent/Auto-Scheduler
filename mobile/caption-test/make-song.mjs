// Makes a song file for the page: node make-song.mjs "Title" words.json song.m4a out.json
// words.json is [[word, start, end, line number], ...] in seconds from the start of the song.
// Song files hold lyrics and sound, so they stay out of this public repository.
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const [title, wordsFile, audio, out] = process.argv.slice(2);
const RATE = 8000; // the same as in src/match.js
const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", audio, "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"], { maxBuffer: 1 << 28 });
const sound = Buffer.alloc(pcm.length >> 1);
for (let i = 0; i < sound.length; i++) {
  const x = pcm.readInt16LE(i * 2) / 32768;
  sound[i] = Math.round(((Math.sign(x) * Math.log(1 + 255 * Math.abs(x))) / Math.log(256) + 1) * 127.5);
}
const words = JSON.parse(fs.readFileSync(wordsFile, "utf8"));
fs.writeFileSync(out, JSON.stringify({ kind: "daily-dose-song", title, rate: RATE, words, sound: sound.toString("base64") }));
