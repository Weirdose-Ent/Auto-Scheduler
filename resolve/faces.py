"""Count faces in a clip, to choose the 9:16 layout when two or more people are in frame.

Optional: needs OpenCV 4 (`pip install "opencv-python<5"`; OpenCV 5 dropped the
Haar face detector used here). Without it, count_faces()
returns None and the pipeline keeps Resolve's Smart Reframe for every clip.

This only counts faces on a handful of frames. Tracking itself is Resolve's
Smart Reframe (Decisions, dec-face).
"""

from __future__ import annotations

from statistics import median


def choose_layout(counts: list[int] | None, threshold: int = 2) -> str:
    """'wide' when most sampled frames show `threshold`+ faces, else 'follow'.

    No faces at all also stays 'follow': Smart Reframe then tracks whatever the
    main subject is and otherwise holds the centre, which is the fallback we want.
    """
    if not counts:
        return "follow"
    return "wide" if median(counts) >= threshold else "follow"


def count_faces(path: str, samples: int = 9, width: int = 640) -> list[int] | None:
    try:
        import cv2  # type: ignore
    except ImportError:
        return None
    if not hasattr(cv2, "CascadeClassifier"):
        return None  # OpenCV 5+: no Haar cascades
    cascade_path = cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
    cascade = cv2.CascadeClassifier(cascade_path)
    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        return None
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    if total <= 0:
        cap.release()
        return None
    counts = []
    for i in range(samples):
        # Skip the very start and end, where people are often walking in or out.
        frame_no = int(total * (i + 1) / (samples + 1))
        cap.set(cv2.CAP_PROP_POS_FRAMES, frame_no)
        ok, frame = cap.read()
        if not ok:
            continue
        h, w = frame.shape[:2]
        if w > width:
            frame = cv2.resize(frame, (width, int(h * width / w)))
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        min_side = max(24, frame.shape[1] // 25)
        faces = cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=6, minSize=(min_side, min_side))
        counts.append(len(faces))
    cap.release()
    return counts
