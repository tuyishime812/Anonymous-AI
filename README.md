# Anonymous AI

Anonymous AI is a focused Next.js workspace for turning long-form local videos into clean, share-ready clips. Upload a local video, define the segments you need, auto-generate captions, and export with precision.

## What it does

- Use a local video file (local files only)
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
- The frontend sends one cut request per clip; the API returns the cut MP4 directly (no shared server storage needed).
- For local files, the video is uploaded and cut directly.
- For local files with captions enabled, the server renders the clip so subtitles can be burned in.

## Hosting note (important)

- Local files are processed on your system (browser ffmpeg for fast cuts, server ffmpeg when burning captions).
- Serverless hosts (like Vercel) have function time/size limits. Large videos or long clips may fail on serverless plans. For the most reliable results, run locally or host on a Node server with ffmpeg available.

## Notes

- For best results use common video formats (mp4/mov/webm).
- Very large uploads may take longer to process depending on your machine/host limits.
