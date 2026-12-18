# Anonymous AI

Anonymous AI is a focused Next.js workspace for turning long-form videos into clean, share-ready clips. Upload a local video or paste a YouTube link, define the segments you need, and export them with precision.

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
- The frontend sends one cut request per clip; the API returns the cut MP4 directly (no shared server storage needed).
- For local files, the video is uploaded and cut directly.
- For YouTube links, the server downloads the video first, then cuts the requested clip.

## Hosting note (important)

- YouTube may block video downloads from server IPs on some hosts (including Render/Vercel). If a YouTube link fails on a hosted deployment, upload the video file directly instead.
- Serverless hosts (like Vercel) have function time/size limits. Large videos or long clips may fail on serverless plans. For the most reliable results, run locally or host on a Node server with ffmpeg available.

## Notes

- For best results use common video formats (mp4/mov/webm).
- Very large uploads may take longer to process depending on your machine/host limits.
