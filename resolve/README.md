# Shorts pipeline (DaVinci Resolve)

Turns landscape clips into captioned 1080×1920 shorts with DaVinci Resolve Studio,
with no clicks: it opens Resolve, reframes each clip on the speaker with Resolve's
**Smart Reframe**, transcribes the audio with Resolve's own speech-to-text, adds
captions in the group's style and renders the result.

Covers P3 (9:16 conversion with face tracking) and P4 (captions + Resolve script)
in the vault plan.

## What you need

- DaVinci Resolve **Studio** 19.1 or newer (tested on 21.1.2, Windows). Smart Reframe
  and the subtitle API don't work in the free version. Teammates' Macs need Studio too.
- Python 3.8+ (`py -3` on Windows, `python3` on macOS).
- In Resolve: Preferences → System → General → *External scripting using* = **Local**.
- Optional: `ffprobe` on the PATH, so the project takes the first clip's frame rate.

## Run it

```sh
# Windows
py -3 shorts_pipeline.py --style styles/tiahana.json --out "D:\Shorts\out" "D:\Footage\clip1.mp4" "D:\Footage\clip2.mp4"

# macOS
python3 shorts_pipeline.py --style styles/default.json --out ~/Movies/Shorts --folder ~/Movies/Footage
```

Each run makes a new Resolve project (`Auto Scheduler Shorts <date time>`, or `--project`),
so nothing in existing projects is touched. For each clip you get:

- `<name> - 9x16.mp4`: the finished short
- `<name>.srt`: the captions as text, handy for platforms that take a caption file
- `report.json`: one entry per clip (status, output, srt, errors) for the desktop app

**Two or more people in frame.** `--layout` picks how each clip goes to 9:16:

- `follow`: Smart Reframe follows the main subject (one speaker).
- `wide`: the whole shot across the width, over a blurred copy of itself, so nobody is cut out.
- `auto` (default): counts faces on 9 frames and uses `wide` when most of them show two or
  more, otherwise `follow`. Counting needs OpenCV 4 (`py -3 -m pip install "opencv-python<5"`).
  Without it, `auto` behaves like `follow`. The face detector only sees faces turned towards
  the camera, so profile shots stay on `follow`; use `--layout wide` for those.

If no face is found, Smart Reframe still tracks the main subject and otherwise holds the
centre, which is the fallback.

Useful options: `--render-preset "Shorts 30M"` (start from one of your Resolve render
presets), `--no-render` (stop so you can check the timeline in Resolve first),
`--no-reframe`, `--no-captions`, `--language auto`. `--help` lists them all.

## How each step works

| Step | Resolve API |
|---|---|
| Open Resolve | `DaVinciResolveScript.scriptapp("Resolve")`; if that fails the script starts Resolve and waits for it |
| 9:16 timeline | project `timelineResolutionWidth/Height` = 1080×1920, `timelineInputResMismatchBehavior` = `scaleToCrop` |
| Face tracking | `TimelineItem.SmartReframe()`, then `Project.GetSmartReframeStatus()` until Complete. Clips that are already vertical are skipped |
| Wide layout | a second copy on a new track, zoomed to fit the width (`SetProperty("ZoomX"/"ZoomY")`); the bottom copy gets a Fusion Blur node (`AddFusionComp`) |
| Transcription | `Timeline.CreateSubtitlesFromAudio()` with the style's characters per line; non-speech tags like `(music)` are dropped |
| Styled captions | Each subtitle block is split into words (time shared by word length) and grouped by `words_per_caption`. One Text+ per caption is made on a helper timeline, then cut into the short on a new video track with `MediaPool.AppendToTimeline` (the API can't trim titles directly) |
| Render | `LoadRenderPreset` or H.264 MP4, `SetRenderSettings`, `AddRenderJob`, `StartRendering` |

## Caption styles (data from past shorts)

A style is a JSON file per **group**. Styles never mix groups, the same rule as the rest
of the app.

`extract_style.py` reads the Text+ captions in a past short and writes the style for you:

```sh
py -3 extract_style.py --project "Tiahana Shorts" --timeline "CaptionWords" --group tiahana --name Tiahana --out styles/tiahana.json
```

It takes the most common font, size, colours, outline and position, the usual number of
words per caption, the letter case and whether punctuation is shown. It only reads the
project. `styles/tiahana.json` was made this way from 142 captions.

Fields: `mode` (`textplus`, or `subtitle` to keep Resolve's subtitle track and burn it
in), `words_per_caption`, `case` (`as-is`, `lower`, `upper`), `remove_punctuation`,
`font`, `font_style`, `size`, `color` (RGB 0–1), `outline` {`enabled`, `color`,
`thickness`}, `center` [x, y] (0–1, from bottom left), `chars_per_line`, `min_frames`.

## Tests

The caption timing code runs without Resolve:

```sh
python3 -m unittest discover -s resolve/tests
```
