import { ALL_FORMATS, BlobSource, BufferTarget, CanvasSink, Conversion, Input, Mp4OutputFormat, Output, WavOutputFormat, canEncodeAudio } from "mediabunny";
import { retime } from "./edit.js";
import { addSong, allSongs, matchSong } from "./songs.js";
import { H, W, buildPhrases, loadFonts, renderFrame, steps } from "./captions.js";

const $ = (id) => document.getElementById(id);
const MAX_SECONDS = 180;
let data, clip, resultFile, resultUrl, busyNow = false;

const ready = fetch("styles.json").then((r) => r.json()).then((d) => {
  data = d;
  $("look").append(...d.styles.map((s, i) => new Option(s.name, i)));
});

function busy(text, value) {
  busyNow = Boolean(text);
  $("busy").hidden = !text;
  if (text) $("busyText").textContent = text;
  if (value === undefined) $("bar").removeAttribute("value");
  else $("bar").value = value;
  for (const id of ["make", "look", "fit", "censor", "file", "song", "turn", "earlier", "later", "words"]) $(id).disabled = busyNow;
}
function fail(e) {
  console.error(e);
  busy(null);
  $("error").textContent = e?.message || String(e);
  $("error").hidden = false;
}
const clearError = () => ($("error").hidden = true);
const openInput = (file) => new Input({ source: new BlobSource(file), formats: ALL_FORMATS });

/** Just the sound, as simple 16 kHz mono WAV: what speech models are made for,
 *  and small whatever the camera recorded. */
async function soundOf(file) {
  const target = new BufferTarget();
  const conv = await Conversion.init({
    input: openInput(file), output: new Output({ format: new WavOutputFormat(), target }), tracks: "primary", showWarnings: false,
    trim: { start: 0 }, video: { discard: true }, audio: { codec: "pcm-s16", numberOfChannels: 1, sampleRate: 16000 },
  });
  if (!conv.isValid) throw new Error("This device couldn't read the sound in that video.");
  await conv.execute();
  return target.buffer;
}

async function wordsOf(file, seconds) {
  const wav = await soundOf(file);
  const songs = await allSongs();
  if (songs.length) {
    busy("Checking for your songs…");
    const hit = await matchSong(songs, wav, seconds);
    if (hit) return { words: hit.words, from: `“${hit.title}”, starting ${hit.offset.toFixed(2)} s into the song`, how: `song at ${hit.offset.toFixed(3)} s, ${hit.agree} of ${hit.of} parts agree` };
  }
  busy("Listening for the words…");
  const res = await fetch("transcribe", { method: "POST", headers: { "Content-Type": "audio/wav", "X-Seconds": seconds.toFixed(1) }, body: wav });
  const body = await res.json().catch(() => null);
  if (!body) throw new Error("Your sign-in may have expired. Reload the page and try again.");
  if (!res.ok) throw new Error(body.message || "The words didn't come back.");
  return { words: body.words, from: body.words.length ? "speech-to-text, so check them" : null, how: Object.entries(body.tried || {}).map(([k, v]) => `${k} ${v}`).join(", ") };
}

async function open(file) {
  clearError();
  $("edit").hidden = $("done").hidden = true;
  busy("Opening the video…");
  await ready;
  if (!("VideoEncoder" in window)) throw new Error("This phone's browser is too old to make videos. It needs iOS 26 or an up-to-date Chrome.");
  const input = openInput(file);
  const video = await input.getPrimaryVideoTrack();
  const audio = await input.getPrimaryAudioTrack();
  if (!video) throw new Error("There's no video in that file.");
  if (!audio) throw new Error("That video has no sound, so there's nothing to caption.");
  const seconds = await input.computeDuration();
  if (seconds > MAX_SECONDS) throw new Error(`That video is ${Math.round(seconds / 60)} minutes long. This test takes up to 3 minutes.`);
  if (!(await video.canDecode())) throw new Error("This phone can't open that kind of video.");
  const next = { file, seconds, w: video.displayWidth, h: video.displayHeight, codec: video.codec, turn: 0, nudge: 0, first: await video.getFirstTimestamp() };

  busy("Getting the sound…");
  const t0 = performance.now();
  Object.assign(next, await wordsOf(file, seconds));
  next.listenMs = performance.now() - t0;

  // A still from when the first words are said, to show the captions on.
  const sink = new CanvasSink(video, { width: Math.round(next.w * Math.min(1, 1280 / Math.max(next.w, next.h))), fit: "fill" });
  const still = await sink.getCanvas(Math.max(next.first, Math.min((next.words[0]?.start ?? 0) + 0.05, seconds - 0.1)));
  next.still = still.canvas;
  clip = next;
  $("source").textContent = clip.from ? `${clip.words.length} words from ${clip.from}.` : "No words were found. Type them below, then use Earlier or Later to line them up.";
  $("words").value = clip.words.map((w) => w.text).join(" ");
  showNudge();
  $("pickText").textContent = "Choose a different video";
  $("pickLabel").classList.remove("main");
  busy(null);
  $("edit").hidden = false;
  await preview();
}

const small = Object.assign(document.createElement("canvas"), { width: 36, height: 64 });
const mid = Object.assign(document.createElement("canvas"), { width: 144, height: 256 });

/** Puts one picture on the 9:16 frame. draw(ctx, x, y, w, h) paints the source,
 *  `turn` is how many quarter turns to the right it needs. */
function place(ctx, draw, w, h, fit, turn) {
  const [tw, th] = turn % 2 ? [h, w] : [w, h];
  const paint = (c, cw, ch, mode) => {
    const s = (mode === "cover" ? Math.max : Math.min)(cw / tw, ch / th);
    c.save();
    c.translate(cw / 2, ch / 2);
    c.rotate((turn * Math.PI) / 2);
    draw(c, (-w * s) / 2, (-h * s) / 2, w * s, h * s);
    c.restore();
  };
  if (tw > th && fit === "wide") {
    // A tiny copy blown up twice is a soft blur that every phone can do.
    paint(small.getContext("2d"), 36, 64, "cover");
    mid.getContext("2d").drawImage(small, 0, 0, 144, 256);
    ctx.drawImage(mid, 0, 0, W, H);
    ctx.fillStyle = "rgba(0,0,0,.25)";
    ctx.fillRect(0, 0, W, H);
    paint(ctx, W, H, "contain");
  } else paint(ctx, W, H, "cover");
}

const moved = () => clip.words.map((w) => ({ ...w, start: w.start + clip.nudge, end: w.end + clip.nudge })).filter((w) => w.end > 0);
const showNudge = () => ($("nudgeLabel").textContent = clip.nudge ? `Captions ${Math.abs(clip.nudge).toFixed(2)} s ${clip.nudge < 0 ? "earlier" : "later"}` : "Caption timing");
const chosen = () => data.styles[$("look").value || 0];
const plan = (style) => steps(style, buildPhrases(moved(), style, $("censor").checked ? data.words : null));

async function preview() {
  const style = chosen();
  $("fitRow").hidden = clip.turn % 2 ? clip.w >= clip.h : clip.h >= clip.w;
  await loadFonts(style);
  const ctx = $("shot").getContext("2d");
  place(ctx, (c, x, y, w, h) => c.drawImage(clip.still, x, y, w, h), clip.w, clip.h, $("fit").value, clip.turn);
  const all = plan(style);
  const st = all[Math.min(1, all.length - 1)];
  if (st) ctx.drawImage(renderFrame(style, st.words, st.active, st.seq), 0, 0);
}

async function make() {
  clearError();
  const style = chosen(), fit = $("fit").value;
  busy("Making the video. Keep this page open…", 0);
  const lock = await navigator.wakeLock?.request("screen").catch(() => null);
  const t0 = performance.now();
  try {
    await loadFonts(style);
    const all = plan(style);
    const frame = Object.assign(document.createElement("canvas"), { width: W, height: H });
    const ctx = frame.getContext("2d", { alpha: false });
    let at = 0, shown = null, picture = null, frames = 0;
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
    const conv = await Conversion.init({
      input: openInput(clip.file), output, tracks: "primary", showWarnings: false,
      // Keep times from the start of the file, the same clock the words use.
      trim: { start: 0 },
      // Cameras often record plain PCM sound, which phones and social apps won't play in an MP4.
      audio: { codec: (await canEncodeAudio("aac")) ? "aac" : "opus", bitrate: 192_000 },
      video: {
        codec: "avc", bitrate: 10_000_000, forceTranscode: true, processedWidth: W, processedHeight: H, allowTransformationMetadata: false,
        process: (sample) => {
          place(ctx, (c, x, y, w, h) => sample.draw(c, x, y, w, h), sample.displayWidth, sample.displayHeight, fit, clip.turn);
          const t = sample.timestamp + sample.duration / 2;
          while (at < all.length && all[at].end <= t) at++;
          const st = all[at];
          if (st && st.start <= t) {
            if (shown !== st) (picture = renderFrame(style, st.words, st.active, st.seq)), (shown = st);
            ctx.drawImage(picture, 0, 0);
          }
          frames++;
          return frame;
        },
      },
    });
    if (!conv.isValid || conv.discardedTracks.length) throw new Error(`This phone can't make that video (${conv.discardedTracks.map((d) => d.reason).join(", ") || "not supported"}).`);
    conv.onProgress = (p) => ($("bar").value = p);
    await conv.execute();
    const secs = (performance.now() - t0) / 1000;
    resultFile = new File([target.buffer], `${clip.file.name.replace(/\.[^.]+$/, "")} - captioned.mp4`, { type: "video/mp4" });
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    $("result").src = resultUrl = URL.createObjectURL(resultFile);
    $("stats").textContent = [
      "For Claude (a screenshot of this helps):",
      `Clip ${clip.seconds.toFixed(1)} s, ${clip.w}×${clip.h}, ${clip.codec}, ${(clip.file.size / 1e6).toFixed(0)} MB`,
      `Words ${(clip.listenMs / 1000).toFixed(1)} s (${clip.words.length} words; ${clip.how}; moved ${clip.nudge.toFixed(2)} s, turned ${clip.turn * 90}°)`,
      `Video made in ${secs.toFixed(1)} s, ${(clip.seconds / secs).toFixed(1)}× real time, ${frames} frames`,
      `Result ${(resultFile.size / 1e6).toFixed(0)} MB · ${style.name}`,
      navigator.userAgent,
    ].join("\n");
    $("edit").hidden = true;
    $("done").hidden = false;
    busy(null);
  } finally {
    lock?.release().catch(() => {});
  }
}

async function save() {
  if (navigator.canShare?.({ files: [resultFile] })) {
    try {
      await navigator.share({ files: [resultFile] });
    } catch (e) {
      if (e.name !== "AbortError") throw e;
    }
    return;
  }
  Object.assign(document.createElement("a"), { href: resultUrl, download: resultFile.name }).click();
}

$("file").addEventListener("change", (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (file) open(file).catch(fail);
});
for (const id of ["look", "fit", "censor"]) $(id).addEventListener("change", () => preview().catch(fail));
$("turn").addEventListener("click", () => { clip.turn = (clip.turn + 3) % 4; preview().catch(fail); });
for (const [id, by] of [["earlier", -0.05], ["later", 0.05]]) $(id).addEventListener("click", () => { clip.nudge = Math.round((clip.nudge + by) * 100) / 100; showNudge(); });
$("words").addEventListener("change", (e) => { clip.words = retime(clip.words, e.target.value, clip.seconds); preview().catch(fail); });
$("song").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  clearError();
  try {
    await addSong(file);
    await listSongs();
  } catch (err) {
    fail(err);
  }
});
$("make").addEventListener("click", () => make().catch(fail));
$("save").addEventListener("click", () => save().catch(fail));
$("again").addEventListener("click", () => { $("done").hidden = true; $("edit").hidden = false; });

async function listSongs() {
  const titles = (await allSongs()).map((s) => s.title);
  $("songs").textContent = titles.length ? `Saved songs: ${titles.join(", ")}` : "A song file holds a song's words and timing, so clips of it get every word.";
  $("songText").textContent = titles.length ? "Add another song file" : "Add a song file";
}
listSongs();
