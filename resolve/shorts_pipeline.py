#!/usr/bin/env python3
"""Daily Dose shorts pipeline for DaVinci Resolve Studio.

Turns any clip, landscape or portrait, into a captioned 1080x1920 short, unattended:

  1. Opens DaVinci Resolve if it isn't running, and connects to it.
  2. Creates a fresh project (1080x1920, input scaling "scale to crop").
  3. For each clip: imports it and puts it on its own timeline. Landscape clips
     get Resolve's Smart Reframe (face/subject tracking); portrait and square
     clips keep the whole picture as filmed.
  4. Transcribes the audio with Resolve's own CreateSubtitlesFromAudio.
  5. Adds captions in the group's style (see styles/*.json): word-by-word Text+
     titles, or Resolve's subtitle track burned in.
  6. Renders each short to the output folder, writes an .srt next to it, and a
     report.json the desktop app can read to make draft posts.

Needs DaVinci Resolve Studio 19.1 or newer (Smart Reframe and the subtitle
API are Studio features) and Python 3.8+.

    python shorts_pipeline.py --style styles/presets/chivo-mono-hook.json --out D:/Shorts clip1.mp4 clip2.mp4
    python shorts_pipeline.py --style styles/presets/chivo-mono-hook.json --out D:/Shorts --folder D:/Footage

Run with --help for every option.
"""

from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import platform
import shutil
import subprocess
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from censor import load_words  # noqa: E402
from captions import Caption, build_captions, build_phrases, frames_to_timecode, phrase_text, to_srt  # noqa: E402
from faces import choose_layout, count_faces  # noqa: E402
from orientation import as_shown  # noqa: E402

VIDEO_EXTS = {".mp4", ".mov", ".mxf", ".mkv", ".avi", ".m4v", ".braw", ".mts"}
TEXT_CLIP_LEN = 125  # frames per Text+ title on the helper timeline (Resolve's default)


def log(msg: str) -> None:
    stamp = _dt.datetime.now().strftime("%H:%M:%S")
    print(f"[{stamp}] {msg}", flush=True)


# --------------------------------------------------------------------------
# Connecting to Resolve (and opening it if needed)
# --------------------------------------------------------------------------

def _default_paths() -> dict:
    system = platform.system()
    if system == "Windows":
        program_data = os.environ.get("PROGRAMDATA", r"C:\ProgramData")
        return {
            "api": os.path.join(program_data, r"Blackmagic Design\DaVinci Resolve\Support\Developer\Scripting"),
            "lib": r"C:\Program Files\Blackmagic Design\DaVinci Resolve\fusionscript.dll",
            "app": r"C:\Program Files\Blackmagic Design\DaVinci Resolve\Resolve.exe",
        }
    if system == "Darwin":
        return {
            "api": "/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting",
            "lib": "/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/Libraries/Fusion/fusionscript.so",
            "app": "/Applications/DaVinci Resolve/DaVinci Resolve.app",
        }
    return {
        "api": "/opt/resolve/Developer/Scripting",
        "lib": "/opt/resolve/libs/Fusion/fusionscript.so",
        "app": "/opt/resolve/bin/resolve",
    }


def _import_dvr():
    paths = _default_paths()
    os.environ.setdefault("RESOLVE_SCRIPT_API", paths["api"])
    os.environ.setdefault("RESOLVE_SCRIPT_LIB", paths["lib"])
    modules = os.path.join(os.environ["RESOLVE_SCRIPT_API"], "Modules")
    if modules not in sys.path:
        sys.path.append(modules)
    import DaVinciResolveScript as dvr  # type: ignore

    return dvr


def _launch_resolve() -> None:
    app = _default_paths()["app"]
    system = platform.system()
    log("Opening DaVinci Resolve...")
    if system == "Darwin":
        subprocess.Popen(["open", "-a", app])
    elif system == "Windows":
        subprocess.Popen([app], creationflags=getattr(subprocess, "DETACHED_PROCESS", 0))
    else:
        subprocess.Popen([app])


def connect(launch: bool = True, wait_s: int = 180):
    """Return the Resolve object, opening Resolve first if it isn't running."""
    dvr = _import_dvr()
    resolve = dvr.scriptapp("Resolve")
    if resolve:
        return resolve
    if not launch:
        raise RuntimeError("DaVinci Resolve is not running (and --no-launch was given).")
    _launch_resolve()
    deadline = time.time() + wait_s
    while time.time() < deadline:
        time.sleep(3)
        resolve = dvr.scriptapp("Resolve")
        if resolve and resolve.GetProjectManager():
            # The project manager answers a little before the UI is ready.
            time.sleep(5)
            return resolve
    raise RuntimeError(
        "Opened DaVinci Resolve but could not connect to it. In Resolve, check "
        "Preferences > System > General > External scripting using = Local."
    )


# --------------------------------------------------------------------------
# Small Resolve helpers
# --------------------------------------------------------------------------

def wait_for(get_status, label: str, timeout_s: int) -> dict:
    """Poll a Resolve job-status getter until it reports Complete."""
    start = time.time()
    last = None
    seen_running = False
    while time.time() - start < timeout_s:
        st = get_status() or {}
        state = st.get("JobStatus")
        pct = st.get("CompletionPercentage")
        if state != last or (pct is not None and int(time.time() - start) % 15 == 0):
            log(f"  {label}: {state}{'' if pct is None else f' {pct}%'}")
            last = state
        if state in ("Complete", "Completed"):
            # A "Complete" left over from the previous clip can show up before the
            # new job starts, so only trust it once the job was seen running, or
            # after a few seconds with nothing else reported.
            if seen_running or time.time() - start > 8:
                return st
        elif state in ("Failed", "Cancelled", "Canceled", "Error"):
            raise RuntimeError(f"{label} {state.lower()}: {st}")
        elif state and state != "Inactive":
            seen_running = True
        elif seen_running:
            # Status went empty after running: Resolve has finished and cleared it.
            return st
        time.sleep(1)
    raise TimeoutError(f"{label} did not finish within {timeout_s}s")


def find_timeline(project, name: str):
    for i in range(1, project.GetTimelineCount() + 1):
        t = project.GetTimelineByIndex(i)
        if t.GetName() == name:
            return t
    return None


def unique_timeline_name(project, base: str) -> str:
    name, n = base, 2
    while find_timeline(project, name):
        name = f"{base} ({n})"
        n += 1
    return name


def clip_size(mpi) -> tuple[int, int]:
    res = mpi.GetClipProperty("Resolution") or ""
    try:
        w, h = res.lower().split("x")
        return int(w), int(h)
    except ValueError:
        return 0, 0


def fit_zoom(src_w: int, src_h: int, width: int, height: int) -> float:
    """Zoom that shows the whole clip in the frame, given 'scale to crop' has filled it."""
    across, down = width / src_w, height / src_h
    return min(across, down) / max(across, down)


def textplus_tool(item):
    comp = item.GetFusionCompByIndex(1)
    if not comp:
        return None
    tools = comp.GetToolList(False, "TextPlus") or {}
    return list(tools.values())[0] if tools else None


def apply_text_style(tool, style: dict, text: str) -> None:
    tool.SetInput("StyledText", text)
    if style.get("font"):
        tool.SetInput("Font", style["font"])
    if style.get("font_style"):
        tool.SetInput("Style", style["font_style"])
    if style.get("size") is not None:
        tool.SetInput("Size", float(style["size"]))
    if style.get("center"):
        x, y = style["center"]
        tool.SetInput("Center", {1: float(x), 2: float(y), 3: 0.0})
    r, g, b = style.get("color", [1.0, 1.0, 1.0])
    tool.SetInput("Red1", float(r))
    tool.SetInput("Green1", float(g))
    tool.SetInput("Blue1", float(b))
    outline = style.get("outline") or {}
    tool.SetInput("Enabled2", 1.0 if outline.get("enabled") else 0.0)
    if outline.get("enabled"):
        r, g, b = outline.get("color", [0.0, 0.0, 0.0])
        tool.SetInput("Red2", float(r))
        tool.SetInput("Green2", float(g))
        tool.SetInput("Blue2", float(b))
        tool.SetInput("Thickness2", float(outline.get("thickness", 0.05)))
    shadow = style.get("shadow") or {}
    if shadow:
        tool.SetInput("Enabled3", 1.0 if shadow.get("enabled") else 0.0)
    for key, inp in (("line_spacing", "LineSpacing"), ("character_spacing", "CharacterSpacing")):
        if style.get(key) is not None:
            tool.SetInput(inp, float(style[key]))


# --------------------------------------------------------------------------
# The pipeline
# --------------------------------------------------------------------------

class Pipeline:
    censor: list[str] | None = None

    def __init__(self, resolve, args, style: dict):
        self.resolve = resolve
        self.args = args
        self.style = style
        # Swear words to hide in captions (None = leave them).
        listed = getattr(args, "censor", None)
        self.censor = load_words(None if listed == "default" else listed) if listed else None
        self.pm = resolve.GetProjectManager()
        self.project = None
        self.media_pool = None
        self.fps = None

    # -- project ---------------------------------------------------------
    def open_project(self, first_clip_fps: float | None) -> None:
        stamp = _dt.datetime.now().strftime("%Y-%m-%d %H%M")
        base = self.args.project or f"Daily Dose Shorts {stamp}"
        name, n = base, 2
        project = self.pm.CreateProject(name)
        while not project and n < 50:
            name = f"{base} ({n})"
            n += 1
            project = self.pm.CreateProject(name)
        if not project:
            raise RuntimeError(f"Could not create a Resolve project named '{base}'.")
        log(f"Project: {name}")
        self.project = project
        self.media_pool = project.GetMediaPool()
        width, height = self.args.width, self.args.height
        project.SetSetting("timelineResolutionWidth", str(width))
        project.SetSetting("timelineResolutionHeight", str(height))
        project.SetSetting("timelineOutputResolutionWidth", str(width))
        project.SetSetting("timelineOutputResolutionHeight", str(height))
        project.SetSetting("timelineInputResMismatchBehavior", "scaleToCrop")
        project.SetSetting("timelineDropFrameTimecode", "0")
        fps = self.args.fps or first_clip_fps
        if fps:
            # Only takes effect before the first timeline exists, which is now.
            project.SetSetting("timelineFrameRate", _fps_setting(fps))
        self.fps = float(project.GetSetting("timelineFrameRate") or fps or 25)

    # -- one clip -------------------------------------------------------
    def process(self, path: str) -> dict:
        name = os.path.splitext(os.path.basename(path))[0]
        rec = {"source": path, "name": name, "status": "failed"}
        log(f"Clip: {path}")
        items = self.media_pool.ImportMedia([path]) or []
        if not items:
            raise RuntimeError("Resolve could not import this file.")
        mpi = items[0]
        w, h = as_shown(path, *clip_size(mpi))
        rec["source_size"] = f"{w}x{h}"

        tl_name = unique_timeline_name(self.project, f"{name} 9x16")
        tl = self.media_pool.CreateTimelineFromClips(tl_name, [mpi])
        if not tl:
            raise RuntimeError("Could not create a timeline for this clip.")
        self.project.SetCurrentTimeline(tl)
        rec["timeline"] = tl_name
        tl_fps = float(tl.GetSetting("timelineFrameRate") or self.fps)

        # 1. Layout. Portrait and square clips keep the whole picture as filmed; the
        #    layout options are only for landscape clips: follow the speaker (Smart
        #    Reframe) or, with two or more people in frame, show the whole shot over
        #    a blurred copy ("wide").
        vertical = h >= w and w > 0
        layout = self.args.layout
        if layout == "auto":
            counts = None if vertical or self.args.no_reframe else count_faces(path)
            rec["faces"] = counts
            layout = choose_layout(counts)
        if vertical:
            if fit_zoom(w, h, self.args.width, self.args.height) >= 0.98:
                rec["reframe"] = "already portrait, kept as filmed"
            else:  # e.g. 4:5 or square: filling the frame would cut the sides off
                self.make_wide(tl, mpi, w, h)
                rec["reframe"] = "whole picture kept over blurred background"
            log(f"  Portrait or square clip: {rec['reframe']}.")
        elif self.args.no_reframe:
            rec["reframe"] = "skipped (--no-reframe)"
        elif layout == "wide":
            self.make_wide(tl, mpi, w, h)
            rec["reframe"] = "wide (whole shot over blurred background)"
            log("  Wide layout (two or more people in frame).")
        else:
            for item in tl.GetItemListInTrack("video", 1) or []:
                if not item.SmartReframe():
                    raise RuntimeError(
                        "Smart Reframe was refused. It needs DaVinci Resolve Studio; "
                        "try it once from the Inspector to see Resolve's error."
                    )
                wait_for(self.project.GetSmartReframeStatus, "Smart Reframe", self.args.timeout)
            rec["reframe"] = "smart reframe"

        # 2. Captions
        captions: list[Caption] = []
        if not self.args.no_captions:
            captions = self.add_captions(tl, tl_fps)
            rec["captions"] = len(captions)
            if captions:
                srt_path = os.path.join(self.args.out, f"{name}.srt")
                with open(srt_path, "w", encoding="utf-8") as f:
                    f.write(to_srt(captions, tl_fps, offset=tl.GetStartFrame()))
                rec["srt"] = srt_path

        # 3. Render
        if self.args.no_render:
            rec["status"] = "ready in Resolve (not rendered)"
        else:
            rec["output"] = self.render(tl, name)
            rec["status"] = "rendered"
        return rec

    def make_wide(self, tl, mpi, src_w: int, src_h: int) -> None:
        """The whole picture, over a blurred, cropped copy of itself."""
        base = (tl.GetItemListInTrack("video", 1) or [None])[0]
        if not base:
            raise RuntimeError("No clip on the timeline to lay out.")
        tl.AddTrack("video")
        top_track = tl.GetTrackCount("video")
        placed = self.media_pool.AppendToTimeline([{
            "mediaPoolItem": mpi,
            "startFrame": int(base.GetLeftOffset()),
            "endFrame": int(base.GetLeftOffset() + base.GetDuration()),
            "trackIndex": top_track,
            "recordFrame": int(base.GetStart()),
            "mediaType": 1,
        }]) or []
        if not placed:
            raise RuntimeError("Could not add the foreground copy for the wide layout.")
        zoom = fit_zoom(src_w, src_h, self.args.width, self.args.height)
        placed[0].SetProperty("ZoomX", zoom)
        placed[0].SetProperty("ZoomY", zoom)
        # Blur the background copy with a Fusion Blur node.
        comp = base.AddFusionComp()
        media_in, media_out = comp.FindTool("MediaIn1"), comp.FindTool("MediaOut1")
        if comp and media_in and media_out:
            blur = comp.AddTool("Blur", -32768, -32768)
            blur.SetInput("XBlurSize", float(self.args.blur))
            blur.Input = media_in.Output
            media_out.Input = blur.Output
        else:
            log("  Warning: couldn't blur the background; it stays sharp.")

    def add_captions(self, tl, tl_fps: float) -> list[Caption]:
        style = self.style
        settings = {
            self.resolve.SUBTITLE_LANGUAGE: _language(self.resolve, self.args.language),
            self.resolve.SUBTITLE_CHARS_PER_LINE: int(style.get("chars_per_line", 18)),
            self.resolve.SUBTITLE_LINE_BREAK: self.resolve.AUTO_CAPTION_LINE_SINGLE
            if style.get("lines", 1) == 1
            else self.resolve.AUTO_CAPTION_LINE_DOUBLE,
            self.resolve.SUBTITLE_GAP: int(style.get("gap_frames", 0)),
        }
        log("  Transcribing audio...")
        if not tl.CreateSubtitlesFromAudio(settings):
            raise RuntimeError("Resolve refused to create subtitles from audio.")
        wait_for(self.project.GetCreateSubtitlesFromAudioStatus, "Subtitles", self.args.timeout)

        sub_track = tl.GetTrackCount("subtitle")
        blocks = []
        for item in tl.GetItemListInTrack("subtitle", sub_track) or []:
            blocks.append((item.GetName() or "", int(item.GetStart()), int(item.GetEnd())))
        # Resolve marks non-speech like "(music)" or "(clapping)" in brackets: drop those.
        blocks = [b for b in blocks if not _is_sound_tag(b[0])]
        log(f"  {len(blocks)} subtitle blocks from Resolve.")

        if style.get("mode") == "overlay":
            drawn = self.place_overlay(tl, blocks)
            if drawn is not None:
                tl.SetTrackEnable("subtitle", sub_track, False)
                return drawn
            style = self.style  # place_overlay switched to the Text+ fallback

        captions = build_captions(
            blocks,
            words_per_caption=int(style.get("words_per_caption", 1)),
            case=style.get("case", "as-is"),
            remove_punctuation=bool(style.get("remove_punctuation", False)),
            min_frames=int(style.get("min_frames", 2)),
            censor=self.censor,
        )
        if style.get("mode", "textplus") == "subtitle":
            # Keep Resolve's subtitle track; it is burned in at render.
            if self.censor:
                log("  Note: this style burns in Resolve's own subtitles, so swear words aren't hidden on screen "
                    "(the .srt file has them hidden).")
            return captions

        if captions:
            self.place_textplus(tl, captions, tl_fps)
        # Hide the raw subtitle track so it isn't burned in or exported twice.
        tl.SetTrackEnable("subtitle", sub_track, False)
        return captions

    def place_overlay(self, tl, blocks) -> list[Caption] | None:
        """Overlay styles: draw each caption step as a PNG and lay the stills over the short.

        Returns the captions (one per phrase, for the .srt), or None after switching
        self.style to a plain Text+ version when Pillow isn't installed.
        """
        style = self.style
        try:
            import caption_render
        except ImportError:
            log("  Pillow isn't installed, so this style falls back to plain Text+ captions. "
                "For the full look run: py -3 -m pip install pillow")
            from caption_styles import textplus_fallback
            self.style = textplus_fallback(style)
            return None

        phrases = build_phrases(
            blocks,
            words_per_caption=int(style.get("words_per_caption", 3)),
            case="as-is",  # the renderer applies the style's case per line
            remove_punctuation=bool(style.get("remove_punctuation", False)),
            min_frames=int(style.get("min_frames", 2)),
            max_chars=int(style.get("max_chars", 0)),
            censor=self.censor,
        )
        if not phrases:
            return []
        for spec in [style] + list(style.get("lines") or []):
            fname = spec.get("font")
            if fname and not caption_render.font_available(fname, spec.get("weight")):
                stand_in = spec.get("stand_in") or style.get("stand_in") or "Montserrat"
                log(f"  {fname} isn't installed on this computer; using {stand_in} instead.")
        name = tl.GetName()
        folder = os.path.join(self.args.out, "caption images", name)
        w, h = self.args.width, self.args.height
        log(f"  Drawing captions ({style.get('name', 'overlay')})...")
        images = caption_render.write_images(style, phrases, folder, size=(w, h))

        # Resolve ignores the length asked for when a still goes on the timeline (every
        # still becomes its default 5 s), so the captions go in as one image sequence:
        # one file per timeline frame, each a hard link to that step's image (or to a
        # transparent blank between captions), so nothing is drawn or stored twice.
        first = min(s for _, s, _ in images)
        last = max(e for _, _, e in images)
        frame_src = [""] * (last - first)
        for p, s, e in images:
            for fr in range(s, e):
                frame_src[fr - first] = p
        blank = os.path.join(folder, "blank.png")
        if any(not f for f in frame_src):
            caption_render.blank_image((w, h)).save(blank)
        seq_dir = os.path.join(folder, "sequence")
        os.makedirs(seq_dir, exist_ok=True)
        for old in os.listdir(seq_dir):
            if old.startswith("cap_") and old.endswith(".png"):
                os.remove(os.path.join(seq_dir, old))
        for k, src in enumerate(frame_src):
            _link_or_copy(src or blank, os.path.join(seq_dir, f"cap_{k:06d}.png"))
        n = len(frame_src)

        root = self.media_pool.GetRootFolder()
        bin_ = self.media_pool.AddSubFolder(root, f"{name} captions") or root
        self.media_pool.SetCurrentFolder(bin_)
        seq_items = self.media_pool.ImportMedia([{
            "FilePath": os.path.join(seq_dir, "cap_%06d.png"), "StartIndex": 0, "EndIndex": n - 1,
        }]) or []
        self.media_pool.SetCurrentFolder(root)
        if not seq_items:
            raise RuntimeError("Resolve didn't import the caption images.")
        seq = seq_items[0]
        # Image sequences come in at Resolve's default rate (often 30 fps), which would
        # play the captions at the wrong speed: match the timeline before placing it.
        tl_rate = tl.GetSetting("timelineFrameRate")
        if tl_rate and not seq.SetClipProperty("FPS", str(tl_rate)):
            log(f"  Warning: couldn't set the caption frame rate to {tl_rate}.")

        self.project.SetCurrentTimeline(tl)
        tl.AddTrack("video")
        track = tl.GetTrackCount("video")
        placed = self.media_pool.AppendToTimeline([{
            "mediaPoolItem": seq,
            "startFrame": 0,
            "endFrame": n,
            "trackIndex": track,
            "recordFrame": first,
            "mediaType": 1,
        }]) or []
        if not placed:
            raise RuntimeError("Resolve didn't place the captions on the timeline.")
        log(f"  {len(images)} caption images, {n} frames on track V{track}.")
        return [phrase_text(ph) for ph in phrases]

    def place_textplus(self, tl, captions: list[Caption], tl_fps: float) -> None:
        """One Text+ per caption on a helper timeline, cut into the short on a new track.

        The API can't trim a title on the timeline, so each caption gets its own
        Text+ on a helper timeline, and the short gets just the right number of
        frames of it, placed at the right time, with AppendToTimeline.
        """
        helper_name = unique_timeline_name(self.project, f"{tl.GetName()} captions")
        helper = self.media_pool.CreateEmptyTimeline(helper_name)
        if not helper:
            raise RuntimeError("Could not create the caption helper timeline.")
        self.project.SetCurrentTimeline(helper)
        base = helper.GetStartFrame()
        log(f"  Building {len(captions)} captions...")
        for i, cap in enumerate(captions):
            helper.SetCurrentTimecode(frames_to_timecode(base + i * TEXT_CLIP_LEN, tl_fps))
            item = helper.InsertFusionTitleIntoTimeline("Text+")
            tool = textplus_tool(item) if item else None
            if not tool:
                raise RuntimeError("Could not add a Text+ title (is the Fusion page working?).")
            apply_text_style(tool, self.style, cap.text)

        helper_mpi = _find_clip(self.media_pool.GetRootFolder(), helper_name)
        if not helper_mpi:
            raise RuntimeError("Could not find the caption helper timeline in the media pool.")

        self.project.SetCurrentTimeline(tl)
        tl.AddTrack("video")
        track = tl.GetTrackCount("video")
        infos = []
        for i, cap in enumerate(captions):
            length = min(cap.duration, TEXT_CLIP_LEN)
            infos.append({
                "mediaPoolItem": helper_mpi,
                "startFrame": i * TEXT_CLIP_LEN,
                "endFrame": i * TEXT_CLIP_LEN + length,
                "trackIndex": track,
                "recordFrame": cap.start,
                "mediaType": 1,
            })
        placed = self.media_pool.AppendToTimeline(infos) or []
        if len(placed) != len(infos):
            log(f"  Warning: placed {len(placed)} of {len(infos)} captions.")

    def render(self, tl, name: str) -> str:
        p = self.project
        p.SetCurrentTimeline(tl)
        preset = self.args.render_preset
        if preset and preset in (p.GetRenderPresetList() or []):
            p.LoadRenderPreset(preset)
        else:
            if preset:
                log(f"  Render preset '{preset}' not found, using H.264 MP4.")
            p.SetCurrentRenderFormatAndCodec("mp4", "H264")
        settings = {
            "SelectAllFrames": True,
            "TargetDir": self.args.out,
            "CustomName": name + self.args.suffix,
            "FormatWidth": self.args.width,
            "FormatHeight": self.args.height,
            "ExportVideo": True,
            "ExportAudio": True,
        }
        if self.style.get("mode") == "subtitle" and not self.args.no_captions:
            settings.update({"ExportSubtitle": True, "SubtitleFormat": "BurnIn"})
        else:
            settings["ExportSubtitle"] = False
        p.SetRenderSettings(settings)
        job = p.AddRenderJob()
        if not job:
            raise RuntimeError("Could not add the render job.")
        log("  Rendering...")
        p.StartRendering([job], False)
        wait_for(lambda: p.GetRenderJobStatus(job), "Render", self.args.timeout)
        p.DeleteRenderJob(job)
        fmt = p.GetCurrentRenderFormatAndCodec() or {}
        ext = fmt.get("format", "mp4")
        return os.path.join(self.args.out, f"{name}{self.args.suffix}.{ext}")


def _find_clip(folder, name):
    for clip in folder.GetClipList() or []:
        if clip.GetName() == name:
            return clip
    for sub in folder.GetSubFolderList() or []:
        found = _find_clip(sub, name)
        if found:
            return found
    return None


def _link_or_copy(src: str, dst: str) -> None:
    try:
        os.link(src, dst)
    except OSError:
        shutil.copyfile(src, dst)


def _is_sound_tag(text: str) -> bool:
    t = text.strip()
    return (t.startswith("(") and t.endswith(")")) or (t.startswith("[") and t.endswith("]"))


def _fps_setting(fps: float) -> str:
    for nominal in (23.976, 24, 25, 29.97, 30, 47.952, 48, 50, 59.94, 60):
        if abs(fps - nominal) < 0.01:
            return str(int(nominal)) if float(nominal).is_integer() else str(nominal)
    return str(round(fps))


def _language(resolve, code: str):
    table = {
        "auto": "AUTO_CAPTION_AUTO",
        "en": "AUTO_CAPTION_ENGLISH",
        "fr": "AUTO_CAPTION_FRENCH",
        "de": "AUTO_CAPTION_GERMAN",
        "es": "AUTO_CAPTION_SPANISH",
        "it": "AUTO_CAPTION_ITALIAN",
        "pt": "AUTO_CAPTION_PORTUGUESE",
        "nl": "AUTO_CAPTION_DUTCH",
    }
    attr = table.get(code.lower(), "AUTO_CAPTION_AUTO")
    return getattr(resolve, attr)


def collect_inputs(args) -> list[str]:
    files = list(args.clips or [])
    if args.folder:
        for entry in sorted(os.listdir(args.folder)):
            if os.path.splitext(entry)[1].lower() in VIDEO_EXTS:
                files.append(os.path.join(args.folder, entry))
    return [os.path.abspath(f) for f in files]


def probe_fps(path: str) -> float | None:
    """Frame rate of the first clip via ffprobe if it's installed, else None."""
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
             "stream=r_frame_rate", "-of", "default=nw=1:nk=1", path],
            capture_output=True, text=True, timeout=30,
        ).stdout.strip()
        num, den = out.split("/")
        return float(num) / float(den)
    except Exception:
        return None


def load_style(path: str | None) -> dict:
    if not path:
        path = os.path.join(HERE, "styles", "default.json")
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description="Any clip -> captioned 9:16 shorts in DaVinci Resolve.")
    ap.add_argument("clips", nargs="*", help="Video files to convert.")
    ap.add_argument("--folder", help="Convert every video in this folder too.")
    ap.add_argument("--out", required=True, help="Folder for the finished shorts, .srt files and report.json.")
    ap.add_argument("--style", help="Caption style JSON for the group (default: styles/default.json).")
    ap.add_argument("--project", help="Resolve project name (default: 'Daily Dose Shorts <date time>').")
    ap.add_argument("--language", default="en", help="Speech language: en, fr, de, es, it, pt, nl or auto.")
    ap.add_argument("--render-preset", default="", help="Resolve render preset to start from, e.g. 'Shorts 30M'.")
    ap.add_argument("--suffix", default=" - 9x16", help="Added to each output file name.")
    ap.add_argument("--width", type=int, default=1080)
    ap.add_argument("--height", type=int, default=1920)
    ap.add_argument("--fps", type=float, help="Timeline frame rate (default: the first clip's).")
    ap.add_argument("--layout", choices=["auto", "follow", "wide"], default="auto",
                    help="For landscape clips. follow = Smart Reframe on the speaker; wide = whole shot over a blurred "
                         "background (for two or more people); auto = wide when most sampled frames "
                         "show 2+ faces (needs opencv-python<5, otherwise follow).")
    ap.add_argument("--blur", type=float, default=40, help="Background blur for the wide layout.")
    ap.add_argument("--no-reframe", action="store_true", help="Landscape clips get a plain centre crop, no Smart Reframe.")
    ap.add_argument("--no-captions", action="store_true")
    ap.add_argument("--censor", metavar="LIST",
                    help="Hide swear words in captions (f*ck). LIST is a word-list file, or 'default' for "
                         "censor_words.txt.")
    ap.add_argument("--no-render", action="store_true", help="Stop before rendering, to check things in Resolve.")
    ap.add_argument("--no-launch", action="store_true", help="Fail instead of opening Resolve.")
    ap.add_argument("--timeout", type=int, default=1800, help="Seconds to wait for each Resolve job.")
    return ap.parse_args(argv)


def main(argv=None, resolve=None) -> int:
    args = parse_args(argv)
    inputs = collect_inputs(args)
    if not inputs:
        log("No video files given. Pass files or --folder.")
        return 2
    os.makedirs(args.out, exist_ok=True)
    args.out = os.path.abspath(args.out)
    style = load_style(args.style)
    log(f"Style: {style.get('name', '?')} ({style.get('mode', 'textplus')})")

    resolve = resolve or connect(launch=not args.no_launch)
    log(f"Connected to {resolve.GetProductName()} {resolve.GetVersionString()}")
    resolve.OpenPage("edit")

    pipeline = Pipeline(resolve, args, style)
    pipeline.open_project(probe_fps(inputs[0]))

    report = {
        "started": _dt.datetime.now().isoformat(timespec="seconds"),
        "project": pipeline.project.GetName(),
        "style": style.get("name"),
        "group": style.get("group"),
        "clips": [],
    }
    failures = 0
    for path in inputs:
        try:
            rec = pipeline.process(path)
        except Exception as exc:  # keep going with the next clip
            failures += 1
            log(f"  FAILED: {exc}")
            rec = {"source": path, "status": "failed", "error": str(exc), "trace": traceback.format_exc()}
        report["clips"].append(rec)
        pipeline.pm.SaveProject()
        with open(os.path.join(args.out, "report.json"), "w", encoding="utf-8") as f:
            json.dump(report, f, indent=2)

    report["finished"] = _dt.datetime.now().isoformat(timespec="seconds")
    with open(os.path.join(args.out, "report.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    pipeline.pm.SaveProject()
    log(f"Done: {len(inputs) - failures} of {len(inputs)} clips. Report: {os.path.join(args.out, 'report.json')}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
