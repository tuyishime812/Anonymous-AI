# Anonymous AI

A simple Next.js platform for cutting video clips. Paste a YouTube link or upload a local video, pick the parts you want, and export them as separate clips.

## What it does

- Use a local video file or a YouTube link
- Set start and end times for one or more clips (or split a local video evenly)
- Choose output format: original size or vertical 9:16 crop
- Cut clips with ffmpeg and download the results

No transcription. No AI. Just clip cutting.

## Prerequisites

- Node.js 18+

ffmpeg is bundled via the `ffmpeg-static` npm package (no separate install needed).

## Setup

```bash
npm install
```

## Run (development)

```bash
npm run dev
```

Open http://localhost:3000

## How it works

- The frontend is a Next.js app (`app/page.js`).
- Cutting is handled by a Next.js API route (`app/api/cut/route.js`).
- For local files, the video is uploaded and cut directly.
- For YouTube links, the server downloads the video first, then cuts the requested clips.
- Generated clips are saved under `jobs/<job_id>/` and served through `app/api/jobs/[...path]/route.js`.

## Hosting note (important)

YouTube may block video downloads from server IPs on some hosts (including Render/Vercel). If a YouTube link fails on a hosted deployment, upload the video file directly instead. Local file uploads work normally.

## Notes

- Generated clips are saved under the local `jobs/` folder.
- For best results use common video formats (mp4/mov/webm).
- Very large uploads may take longer to process depending on your machine/host limits.
