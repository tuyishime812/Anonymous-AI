# Anonymous AI

Turn long videos (YouTube link or upload) into vertical 9:16 clips with transcript-based moment picking.

## What it does
- Upload a video/audio file or paste a YouTube link
- Transcribes speech (Groq Whisper by default, free)
- Uses an LLM to pick the best standalone moments (title, caption, subtitle, score)
- Cuts vertical 9:16 clips with ffmpeg and returns downloadable MP4 files

## Prerequisites
- Node.js 18+ (for the Next.js frontend)
- Python 3.10+ (for the FastAPI backend)
- A free **Groq API key** (recommended): https://console.groq.com

> ffmpeg is bundled via the Python `imageio-ffmpeg` package (no separate install needed).  
> YouTube downloads use `yt-dlp` (installed from `backend/requirements.txt`).

## Setup

### 1) Frontend
```bash
npm install
```

### 2) Backend
```bash
python -m pip install -r backend/requirements.txt
```

Create `backend/.env` (use `backend/.env.example` as a template):
```env
GROQ_API_KEY=your_groq_api_key_here
# Optional:
# GROQ_CHAT_MODEL=llama-3.1-8b-instant
# GROQ_WHISPER_MODEL=whisper-large-v3-turbo
```

## Run (development)

Start the backend (terminal 1):
```bash
cd backend
python -m uvicorn main:app --reload --port 8000
```

Start the frontend (terminal 2):
```bash
npm run dev
```

Open http://localhost:3000

The Next.js app proxies `/api/*` requests to the FastAPI backend on port 8000.

## Notes
- Generated clips are saved under `backend/jobs/<job_id>/`.
- If `GROQ_API_KEY` is not set, the backend falls back to `OPENAI_API_KEY` (paid).
- For best results use videos with clear speech.
- Very large uploads may hit provider size limits; shorter clips/sources are more reliable.
