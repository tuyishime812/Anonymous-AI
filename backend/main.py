import json
import os
import re
import shutil
import subprocess
import sys
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import List, Optional

import imageio_ffmpeg
from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from openai import OpenAI

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent
JOBS_DIR = Path(os.getenv("WORK_DIR", str(BASE_DIR / "jobs")))
JOBS_DIR.mkdir(parents=True, exist_ok=True)

OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "").strip()
GROQ_API_KEY = os.getenv("GROQ_API_KEY", "").strip()

# Prefer Groq when GROQ_API_KEY is set (free). Otherwise fall back to OpenAI.
if GROQ_API_KEY:
    API_KEY = GROQ_API_KEY
    BASE_URL = os.getenv("GROQ_BASE_URL", "https://api.groq.com/openai/v1").strip()
    CHAT_MODEL = os.getenv("GROQ_CHAT_MODEL", "openai/gpt-oss-20b").strip()
    WHISPER_MODEL = os.getenv("GROQ_WHISPER_MODEL", "whisper-large-v3-turbo").strip()
    PROVIDER = "groq"
else:
    API_KEY = OPENAI_API_KEY
    BASE_URL = os.getenv("OPENAI_BASE_URL", "").strip() or None
    CHAT_MODEL = os.getenv("OPENAI_MODEL", "gpt-4o-mini").strip()
    WHISPER_MODEL = os.getenv("OPENAI_WHISPER_MODEL", "whisper-1").strip()
    PROVIDER = "openai"

app = FastAPI(title="Anonymous AI Backend")

_allowed_origins = os.getenv("ALLOWED_ORIGINS", "*").strip()
allow_origins = [o.strip() for o in _allowed_origins.split(",") if o.strip()] or ["*"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allow_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_client() -> OpenAI:
    if not API_KEY:
        raise HTTPException(
            status_code=500,
            detail=(
                "No API key set. Add GROQ_API_KEY (free) or OPENAI_API_KEY to backend/.env. "
                "See backend/.env.example."
            ),
        )
    if BASE_URL:
        return OpenAI(api_key=API_KEY, base_url=BASE_URL)
    return OpenAI(api_key=API_KEY)


def ffmpeg_bin() -> str:
    exe = imageio_ffmpeg.get_ffmpeg_exe()
    p = Path(exe)
    # yt-dlp expects the executable to be named ffmpeg(.exe). imageio-ffmpeg uses a versioned name.
    if p.name.lower() not in ("ffmpeg.exe", "ffmpeg"):
        target_dir = BASE_DIR / "bin"
        target_dir.mkdir(parents=True, exist_ok=True)
        target = target_dir / "ffmpeg.exe"
        if not target.exists():
            try:
                shutil.copy2(str(p), str(target))
            except Exception:
                return exe
        return str(target)
    return exe


def run_cmd(cmd: List[str], timeout: int = 600) -> subprocess.CompletedProcess:
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=timeout)
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout or "").strip()
        tail = tail[-2000:]
        raise HTTPException(status_code=500, detail=f"Command failed: {' '.join(cmd[:3])}...\n{tail}")
    return proc


def safe_name(name: str) -> str:
    name = re.sub(r"[^a-zA-Z0-9._-]+", "_", name).strip("._")
    return name or "upload"


def download_youtube(url: str, job_dir: Path) -> Path:
    """Download a YouTube video as mp4 using yt-dlp."""
    out_tpl = str(job_dir / "source.%(ext)s")
    ff = ffmpeg_bin()
    ff_dir = str(Path(ff).parent)
    base_cmd = [
        "yt-dlp",
        "--no-playlist",
        "--no-warnings",
        "--ffmpeg-location", ff_dir,
        "-f",
        "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/best",
        "--merge-output-format",
        "mp4",
        "-o",
        out_tpl,
    ]
    node_bin = shutil.which("node") or shutil.which("nodejs")
    if node_bin:
        base_cmd += ["--js-runtimes", f"node:{node_bin}"]

    # Optional: cookies (file path, or raw/base64 content via env)
    cookies_file = os.getenv("YTDLP_COOKIES_FILE", "").strip()
    cookies_content = os.getenv("YTDLP_COOKIES", "").strip()
    if cookies_content and not cookies_file:
        cookies_file = str(job_dir / "cookies.txt")
        try:
            import base64
            decoded = base64.b64decode(cookies_content).decode("utf-8", errors="ignore")
            if "# Netscape" in decoded or "youtube" in decoded.lower():
                cookies_text = decoded
            else:
                cookies_text = cookies_content
        except Exception:
            cookies_text = cookies_content
        Path(cookies_file).write_text(cookies_text, encoding="utf-8")
    if cookies_file and Path(cookies_file).exists():
        base_cmd += ["--cookies", cookies_file]

    cookies_from_browser = os.getenv("YTDLP_COOKIES_FROM_BROWSER", "").strip()
    if cookies_from_browser:
        base_cmd += ["--cookies-from-browser", cookies_from_browser]

    proxy = os.getenv("YTDLP_PROXY", "").strip()
    if proxy:
        base_cmd += ["--proxy", proxy]

    def _run_download(c):
        try:
            run_cmd(c, timeout=900)
        except HTTPException as e:
            detail = str(e.detail or "")
            if "Sign in to confirm" in detail or "429" in detail or "Too Many Requests" in detail or "not a bot" in detail.lower():
                raise HTTPException(
                    status_code=502,
                    detail=(
                        "YouTube blocked the download from this server (bot/rate-limit). "
                        "Try the Upload file option, or set YTDLP_COOKIES (exported YouTube cookies) on the backend."
                    ),
                )
            raise

    no_format_cmd = [x for x in base_cmd]
    # remove '-f ...' for a last-resort attempt
    if "-f" in no_format_cmd:
        i = no_format_cmd.index("-f")
        del no_format_cmd[i:i+2]

    plain_cmd = [
        "yt-dlp",
        "--no-playlist",
        "--no-warnings",
        "--ffmpeg-location", ff_dir,
        "-o",
        out_tpl,
    ]
    if node_bin:
        plain_cmd += ["--js-runtimes", f"node:{node_bin}"]
    # keep cookies/proxy on plain_cmd too
    if cookies_file and Path(cookies_file).exists():
        plain_cmd += ["--cookies", cookies_file]
    if cookies_from_browser:
        plain_cmd += ["--cookies-from-browser", cookies_from_browser]
    if proxy:
        plain_cmd += ["--proxy", proxy]

    # Try a couple of player/client strategies for better compatibility on cloud IPs.
    attempts = [
        base_cmd + [url],
        base_cmd + ["--extractor-args", "youtube:player_client=android,web", url],
        base_cmd + ["--extractor-args", "youtube:player_client=ios,web", url],
        no_format_cmd + [url],
        plain_cmd + ["-f", "best", url],
        plain_cmd + [url],
    ]

    last_err = None
    for i, cmd in enumerate(attempts):
        try:
            try:
                _run_download(cmd)
            except FileNotFoundError:
                cmd2 = [sys.executable, "-m", "yt_dlp"] + cmd[1:]
                _run_download(cmd2)
            last_err = None
            break
        except HTTPException as e:
            last_err = e
            detail = str(e.detail or "").lower()
            retryable = e.status_code == 502 or "requested format is not available" in detail or "http error 403" in detail
            if retryable and i < len(attempts) - 1:
                continue
            raise
    if last_err is not None:
        raise last_err

    candidates = sorted(job_dir.glob("source.*"))
    if not candidates:
        raise HTTPException(status_code=500, detail="yt-dlp did not produce a video file.")
    # Prefer merged mp4 with audio+video; fall back to any mp4
    mp4s = [c for c in candidates if c.suffix.lower() == ".mp4"]
    for c in mp4s:
        if ".f" not in c.name:  # merged file usually has clean name
            return c
    if mp4s:
        return mp4s[0]
    return candidates[0]


def extract_audio(source: Path, job_dir: Path) -> Path:
    """Extract compressed mono mp3 audio for transcription."""
    audio_path = job_dir / "audio.mp3"
    cmd = [
        ffmpeg_bin(),
        "-y",
        "-i",
        str(source),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-b:a",
        "64k",
        str(audio_path),
    ]
    run_cmd(cmd, timeout=600)
    if not audio_path.exists() or audio_path.stat().st_size == 0:
        raise HTTPException(status_code=500, detail="Failed to extract audio for transcription.")
    return audio_path


def transcribe_audio(audio_path: Path) -> dict:
    """Transcribe audio and return verbose json with segments when available."""
    client = get_client()
    size_mb = audio_path.stat().st_size / (1024 * 1024)
    if size_mb > 24:
        smaller = audio_path.with_name("audio_small.mp3")
        cmd = [
            ffmpeg_bin(), "-y", "-i", str(audio_path),
            "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k", str(smaller),
        ]
        run_cmd(cmd, timeout=600)
        audio_path = smaller

    with open(audio_path, "rb") as f:
        try:
            transcript = client.audio.transcriptions.create(
                model=WHISPER_MODEL,
                file=f,
                response_format="verbose_json",
                timestamp_granularities=["segment"],
            )
        except Exception:
            # Fallback for providers/models that don't support granularities/verbose_json
            f.seek(0)
            transcript = client.audio.transcriptions.create(
                model=WHISPER_MODEL,
                file=f,
                response_format="verbose_json",
            )
    data = transcript.model_dump() if hasattr(transcript, "model_dump") else dict(transcript)
    return data


def format_transcript_for_llm(transcript: dict, max_chars: int = 18000) -> str:
    segments = transcript.get("segments") or []
    lines = []
    for seg in segments:
        start = float(seg.get("start", 0))
        end = float(seg.get("end", 0))
        text = (seg.get("text") or "").strip()
        if not text:
            continue
        lines.append(f"[{start:.2f}-{end:.2f}] {text}")
    out = "\n".join(lines)
    if len(out) > max_chars:
        out = out[:max_chars] + "\n...[truncated]"
    if not out.strip():
        out = (transcript.get("text") or "").strip()[:max_chars]
    return out


def pick_moments(transcript: dict, count: int, length_preset: str, min_seconds: int = 30, max_seconds: int = 90, auto_mode: bool = False) -> List[dict]:
    client = get_client()
    transcript_text = format_transcript_for_llm(transcript)
    if not transcript_text.strip():
        raise HTTPException(status_code=500, detail="Transcription produced no text.")

    if length_preset == "short":
        min_s, max_s = 30, 60
    elif length_preset == "medium":
        min_s, max_s = 30, 120
    elif length_preset == "custom":
        min_s, max_s = min_seconds, max_seconds
    else:
        min_s, max_s = 20, 120  # auto

    system = (
        "You are an expert short-form video editor. "
        "You pick the strongest standalone moments that work as vertical social clips."
    )

    if auto_mode:
        rules = f"""
- Choose the best number of clips (between 3 and {max(3, count)}) based on the content.
- Pick clip lengths that fit each moment naturally (between {min_s}-{max_s} seconds).
- Moments must not overlap.
- Each moment must make sense on its own (a complete thought/hook).
- Prefer emotionally resonant, quotable, practical, or inspiring moments.
- Use the timestamps from the transcript.
""".strip()
        count_line = "Pick the best standout moments."
    else:
        rules = f"""
- Each moment must be {min_s}-{max_s} seconds long (end - start).
- Moments must not overlap.
- Each moment must make sense on its own (a complete thought/hook).
- Prefer emotionally resonant, quotable, practical, or inspiring moments.
- Use the timestamps from the transcript.
""".strip()
        count_line = f"Pick exactly {count} standout moments."

    user = f"""
From the transcript below, {count_line}

Rules:
{rules}

Return ONLY valid JSON (no markdown) in this exact shape:
{{
  "moments": [
    {{
      "start": 12.5,
      "end": 58.0,
      "title": "Short title (3-6 words)",
      "subtitle": "One punchy line with <b>one key phrase</b> highlighted in bold tags",
      "caption": "One-sentence caption/description (max 140 chars)",
      "score": 92
    }}
  ]
}}

Transcript:
{transcript_text}
""".strip()

    def _chat(model_name: str):
        try:
            return client.chat.completions.create(
                model=model_name,
                temperature=0.7,
                response_format={"type": "json_object"},
                messages=[
                    {"role": "system", "content": system},
                    {"role": "user", "content": user},
                ],
            )
        except Exception:
            # Some models/providers may not support response_format; retry without it.
            return client.chat.completions.create(
                model=model_name,
                temperature=0.7,
                messages=[
                    {"role": "system", "content": system},
                    {"role": "user", "content": user + "\n\nReturn ONLY JSON."},
                ],
            )

    model_candidates = [CHAT_MODEL]
    for fallback in ["openai/gpt-oss-20b", "openai/gpt-oss-120b", "llama-3.3-70b-versatile", "llama-3.1-8b-instant"]:
        if fallback not in model_candidates:
            model_candidates.append(fallback)

    last_err = None
    resp = None
    for model_name in model_candidates:
        try:
            resp = _chat(model_name)
            break
        except Exception as e:
            last_err = e
            msg = str(e).lower()
            if "model" in msg and ("not found" in msg or "does not exist" in msg or "not supported" in msg):
                continue
            raise
    if resp is None:
        raise HTTPException(status_code=500, detail=f"Chat model unavailable: {str(last_err)[:300]}")
    content = resp.choices[0].message.content or "{}"
    try:
        data = json.loads(content)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", content, re.DOTALL)
        if not m:
            raise HTTPException(status_code=500, detail="AI did not return valid JSON for moments.")
        data = json.loads(m.group(0))

    moments = data.get("moments") or []
    cleaned = []
    for m in moments:
        try:
            start = max(0.0, float(m["start"]))
            end = max(start + 5.0, float(m["end"]))
            dur = end - start
            if dur > max_s + 5:
                end = start + max_s
            if dur < min_s - 5:
                end = start + min_s
            cleaned.append({
                "start": round(start, 2),
                "end": round(end, 2),
                "title": str(m.get("title") or "Moment").strip()[:80],
                "subtitle": str(m.get("subtitle") or "").strip()[:160],
                "caption": str(m.get("caption") or "").strip()[:200],
                "score": int(m.get("score") or 85),
            })
        except Exception:
            continue

    if not cleaned:
        raise HTTPException(status_code=500, detail="AI returned no usable moments.")
    return cleaned[:count]


_FFMPEG_RENDER_MODE = None  # cached: ("libx264"|"mpeg4", with_text_bool)
_FONT_PATH = None


def _run_ffmpeg(cmd: List[str], timeout: int = 600) -> tuple[bool, str]:
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=timeout)
    ok = proc.returncode == 0
    err = (proc.stderr or proc.stdout or "").strip()[-1500:]
    return ok, err


def resolve_font_path() -> str:
    """Return an ffmpeg-friendly font path for drawtext, or empty string if none found."""
    global _FONT_PATH
    if _FONT_PATH is not None:
        return _FONT_PATH
    candidates = [
        r"C:\Windows\Fonts\arial.ttf",
        r"C:\Windows\Fonts\Arial.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/dejavu/DejaVuSans.ttf",
        "/Library/Fonts/Arial.ttf",
        "/System/Library/Fonts/Supplemental/Arial.ttf",
    ]
    for c in candidates:
        if Path(c).exists():
            # ffmpeg drawtext filter wants colons escaped and backslashes as forward slashes/escaped
            p = c.replace("\\", "/").replace(":", "\\:")
            _FONT_PATH = p
            return _FONT_PATH
    _FONT_PATH = ""
    return _FONT_PATH


def make_vertical_clip(source: Path, out_path: Path, start: float, end: float, subtitle_text: str) -> None:
    """Cut a vertical 9:16 clip. Caches working ffmpeg mode for speed."""
    global _FFMPEG_RENDER_MODE
    duration = max(1.0, end - start)
    # 720x1280 is much faster to encode and still good quality for social clips.
    vf_base = "scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1"

    plain = re.sub(r"<[^>]+>", "", subtitle_text or "").strip()
    plain = plain.replace("\\", "").replace("'", "\u2019").replace('"', "").replace(":", "\\:").replace("%", "\\%")
    plain = plain.replace("[", "(").replace("]", ")").replace(";", ",").replace("\n", " ").replace("\r", " ")
    plain = plain[:120]

    def wrapped_text(text: str) -> str:
        words = text.split()
        lines, cur = [], ""
        for w in words:
            test = (cur + " " + w).strip()
            if len(test) <= 26:
                cur = test
            else:
                if cur:
                    lines.append(cur)
                cur = w
        if cur:
            lines.append(cur)
        return "\\n".join(lines[:3])

    vf_text = vf_base
    font = resolve_font_path()
    if plain and font:
        vf_text = (
            vf_base
            + f",drawtext=fontfile='{font}':text='{wrapped_text(plain)}':fontcolor=white:fontsize=38:"
              f"line_spacing=8:borderw=2:bordercolor=black:x=(w-text_w)/2:y=h-(text_h*2)-90"
        )

    def build_cmd(vf: str, vcodec: str) -> List[str]:
        cmd = [
            ffmpeg_bin(), "-y",
            "-ss", f"{start:.2f}",
            "-t", f"{duration:.2f}",
            "-i", str(source),
            "-vf", vf,
            "-map", "0:v:0",
            "-map", "0:a:0?",
            "-c:v", vcodec,
        ]
        if vcodec == "libx264":
            cmd += ["-preset", "ultrafast", "-crf", "26", "-tune", "fastdecode"]
        else:
            cmd += ["-q:v", "6"]
        cmd += ["-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", str(out_path)]
        return cmd

    # Use cached mode if known
    if _FFMPEG_RENDER_MODE is not None:
        vcodec, with_text = _FFMPEG_RENDER_MODE
        vf = vf_text if (with_text and plain) else vf_base
        ok, err = _run_ffmpeg(build_cmd(vf, vcodec), timeout=600)
        if ok and out_path.exists() and out_path.stat().st_size > 0:
            return
        # if cached mode failed unexpectedly, fall through to retries

    attempts = [
        ("libx264", True, build_cmd(vf_text, "libx264")),
        ("libx264", False, build_cmd(vf_base, "libx264")),
        ("mpeg4", False, build_cmd(vf_base, "mpeg4")),
    ]
    last_err = ""
    for vcodec, with_text, cmd in attempts:
        ok, err = _run_ffmpeg(cmd, timeout=600)
        if ok and out_path.exists() and out_path.stat().st_size > 0:
            _FFMPEG_RENDER_MODE = (vcodec, with_text)
            return
        last_err = err
    raise HTTPException(status_code=500, detail=f"ffmpeg failed to render clip.\n{last_err}")


@app.get("/api/health")
def health():
    return {
        "ok": True,
        "provider": PROVIDER,
        "chat_model": CHAT_MODEL,
        "whisper_model": WHISPER_MODEL,
        "configured": bool(API_KEY),
    }


def _clamp_int(val, default, lo, hi):
    try:
        v = int(val)
    except Exception:
        return default
    return max(lo, min(hi, v))


@app.post("/api/process")
async def process_video(
    source_type: str = Form(...),
    youtube_url: Optional[str] = Form(None),
    count: int = Form(6),
    length_preset: str = Form("medium"),
    min_seconds: int = Form(30),
    max_seconds: int = Form(90),
    auto_mode: str = Form("false"),
    file: Optional[UploadFile] = File(None),
):
    auto = str(auto_mode).lower() in ("1", "true", "yes", "on")
    count = _clamp_int(count, 6, 1, 20)
    min_seconds = _clamp_int(min_seconds, 30, 10, 300)
    max_seconds = _clamp_int(max_seconds, 90, 15, 300)
    if max_seconds < min_seconds:
        max_seconds = min_seconds
    if length_preset not in ("short", "medium", "custom", "auto"):
        length_preset = "medium"
    if auto:
        length_preset = "auto"
        count = max(count, 8)
    if source_type not in ("url", "file"):
        raise HTTPException(status_code=400, detail="source_type must be 'url' or 'file'.")

    job_id = uuid.uuid4().hex[:12]
    job_dir = JOBS_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    try:
        # 1. Get source video
        if source_type == "url":
            if not youtube_url or not youtube_url.strip():
                raise HTTPException(status_code=400, detail="YouTube URL is required.")
            url = youtube_url.strip()
            if not re.match(r"^https?://(www\.|m\.)?(youtube\.com|youtu\.be)/", url, re.I):
                raise HTTPException(status_code=400, detail="Please provide a valid YouTube link.")
            source = download_youtube(url, job_dir)
        else:
            if not file or not file.filename:
                raise HTTPException(status_code=400, detail="Please upload a video or audio file.")
            filename = safe_name(file.filename)
            source = job_dir / f"source_{filename}"
            size = 0
            with open(source, "wb") as out_f:
                while True:
                    chunk = await file.read(1024 * 1024)
                    if not chunk:
                        break
                    size += len(chunk)
                    out_f.write(chunk)
            if size == 0:
                source.unlink(missing_ok=True)
                raise HTTPException(status_code=400, detail="Uploaded file is empty.")

        # 2. Extract audio & transcribe
        audio = extract_audio(source, job_dir)
        transcript = transcribe_audio(audio)

        # 3. Pick moments
        moments = pick_moments(
            transcript,
            count=count,
            length_preset=length_preset,
            min_seconds=min_seconds,
            max_seconds=max_seconds,
            auto_mode=auto,
        )

        # 4. Render clips (parallel for speed)
        def render_one(i_m):
            i, m = i_m
            out_name = f"clip_{i}.mp4"
            out_path = job_dir / out_name
            make_vertical_clip(source, out_path, m["start"], m["end"], m.get("subtitle", ""))
            duration = int(round(m["end"] - m["start"]))
            return {
                "id": i,
                "title": m["title"],
                "subtitle": m["subtitle"],
                "caption": m["caption"],
                "duration": duration,
                "score": m["score"],
                "start": m["start"],
                "end": m["end"],
                "download_url": f"/api/clips/{job_id}/{out_name}",
            }

        jobs = list(enumerate(moments, start=1))
        clips = [None] * len(jobs)
        max_workers = min(2, max(1, len(jobs)))
        with ThreadPoolExecutor(max_workers=max_workers) as ex:
            future_map = {ex.submit(render_one, jm): jm[0] - 1 for jm in jobs}
            for fut in as_completed(future_map):
                idx = future_map[fut]
                clips[idx] = fut.result()

        return {
            "job_id": job_id,
            "clips": clips,
            "transcript_text": (transcript.get("text") or "")[:2000],
        }

    except HTTPException:
        raise
    except subprocess.TimeoutExpired:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail="Processing timed out. Try a shorter video.")
    except Exception as e:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Processing failed: {str(e)[:500]}")


@app.get("/api/clips/{job_id}/{filename}")
def get_clip(job_id: str, filename: str):
    if not re.fullmatch(r"[a-f0-9]{12}", job_id):
        raise HTTPException(status_code=404, detail="Not found.")
    if not re.fullmatch(r"clip_\d+\.mp4", filename):
        raise HTTPException(status_code=404, detail="Not found.")
    path = JOBS_DIR / job_id / filename
    if not path.exists():
        raise HTTPException(status_code=404, detail="Clip not found.")
    return FileResponse(path, media_type="video/mp4", filename=filename)
