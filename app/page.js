"use client";

import { useEffect, useMemo, useRef, useState } from "react";

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function parseTime(value) {
  if (value === null || value === undefined || value === "") return NaN;
  const s = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  const parts = s.split(":").map((p) => p.trim());
  if (parts.some((p) => p === "" || isNaN(Number(p)))) return NaN;
  if (parts.length === 3) return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1]);
  return NaN;
}

function fmtSec(total) {
  if (!Number.isFinite(total) || total < 0) return "0:00";
  const s = Math.floor(total);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function toInputTime(total) {
  if (!Number.isFinite(total) || total < 0) return "";
  const s = Math.floor(total);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

const DEFAULT_CLIPS = [
  { id: uid(), label: "Clip 1", start: "0:00", end: "0:30" },
];

export default function Home() {
  const [tab, setTab] = useState("file"); // file | url
  const [file, setFile] = useState(null);
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [videoUrl, setVideoUrl] = useState("");
  const [duration, setDuration] = useState(null);
  const [clips, setClips] = useState(DEFAULT_CLIPS);
  const [format, setFormat] = useState("original"); // original | vertical
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState([]);
  const [toast, setToast] = useState("");
  const videoRef = useRef(null);
  const toastTimer = useRef(null);

  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
      clearTimeout(toastTimer.current);
    };
  }, [videoUrl]);

  function showToast(msg) {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2400);
  }

  function onFileChange(e) {
    const f = e.target.files && e.target.files[0];
    setError("");
    setResults([]);
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    if (!f) {
      setFile(null);
      setVideoUrl("");
      setDuration(null);
      return;
    }
    setFile(f);
    const u = URL.createObjectURL(f);
    setVideoUrl(u);
    setDuration(null);
  }

  function onLoadedMetadata(e) {
    const d = e.currentTarget.duration;
    if (Number.isFinite(d)) {
      setDuration(d);
      setClips((prev) => {
        if (prev.length === 1 && prev[0].start === "0:00" && (prev[0].end === "0:30" || prev[0].end === "")) {
          const end = Math.min(d, 30);
          return [{ ...prev[0], end: toInputTime(end) }];
        }
        return prev;
      });
    }
  }

  function updateClip(id, patch) {
    setClips((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }

  function addClip() {
    setClips((prev) => {
      const last = prev[prev.length - 1];
      const lastEnd = last ? parseTime(last.end) : 0;
      const start = Number.isFinite(lastEnd) ? lastEnd : 0;
      const end = Number.isFinite(duration) ? Math.min(duration, start + 30) : start + 30;
      return [
        ...prev,
        {
          id: uid(),
          label: `Clip ${prev.length + 1}`,
          start: toInputTime(start),
          end: toInputTime(end),
        },
      ];
    });
  }

  function removeClip(id) {
    setClips((prev) => (prev.length === 1 ? prev : prev.filter((c) => c.id !== id)));
  }

  function setClipFromPreview(id, which) {
    const v = videoRef.current;
    if (!v) return;
    updateClip(id, { [which]: toInputTime(v.currentTime) });
  }

  function splitEvenly() {
    if (!Number.isFinite(duration) || duration <= 0) {
      setError("Load a local video file first so its duration is known (for YouTube links, set times manually).");
      return;
    }
    const countStr = window.prompt("How many equal clips do you want?", "4");
    if (!countStr) return;
    const count = Math.max(1, Math.min(20, parseInt(countStr, 10) || 0));
    if (!count) return;
    const len = duration / count;
    const next = Array.from({ length: count }, (_, i) => {
      const start = i * len;
      const end = i === count - 1 ? duration : (i + 1) * len;
      return { id: uid(), label: `Clip ${i + 1}`, start: toInputTime(start), end: toInputTime(end) };
    });
    setClips(next);
  }

  async function cutClips() {
    if (busy) return;
    setError("");
    setResults([]);

    if (tab === "file" && !file) {
      setError("Choose a video file first.");
      return;
    }
    if (tab === "url") {
      const trimmed = youtubeUrl.trim();
      if (!/^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(trimmed)) {
        setError("Paste a valid YouTube link (for example: https://youtube.com/watch?v=...).");
        return;
      }
    }
    if (clips.length === 0) {
      setError("Add at least one clip.");
      return;
    }

    const prepared = [];
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i];
      const start = parseTime(c.start);
      const end = parseTime(c.end);
      if (!Number.isFinite(start) || start < 0) {
        setError(`Clip ${i + 1}: enter a valid start time (e.g. 0:30 or 90).`);
        return;
      }
      if (!Number.isFinite(end) || end <= start) {
        setError(`Clip ${i + 1}: end time must be after start time.`);
        return;
      }
      prepared.push({ start, end, label: c.label || `Clip ${i + 1}` });
    }

    setBusy(true);
    try {
      const fd = new FormData();
      if (tab === "url") {
        fd.append("youtube_url", youtubeUrl.trim());
      } else {
        fd.append("file", file);
      }
      fd.append("clips", JSON.stringify(prepared));
      fd.append("format", format);

      const res = await fetch("/api/cut", { method: "POST", body: fd });
      const raw = await res.text();
      let data = {};
      try { data = raw ? JSON.parse(raw) : {}; } catch { data = {}; }
      if (!res.ok) {
        throw new Error(data?.error || raw?.slice(0, 300) || `Request failed (${res.status})`);
      }
      const out = Array.isArray(data.clips) ? data.clips : [];
      if (out.length === 0) throw new Error("No clips were returned.");
      setResults(out);
      showToast(`Made ${out.length} clip${out.length === 1 ? "" : "s"}`);
    } catch (err) {
      setError(err?.message || "Failed to cut clips.");
    } finally {
      setBusy(false);
    }
  }

  function download(url, name) {
    const a = document.createElement("a");
    a.href = url;
    a.download = name || "clip.mp4";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function downloadAll() {
    results.forEach((r, i) => setTimeout(() => download(r.download_url, r.name), i * 300));
  }

  const totalSelected = useMemo(() => {
    return clips.reduce((sum, c) => {
      const s = parseTime(c.start);
      const e = parseTime(c.end);
      if (Number.isFinite(s) && Number.isFinite(e) && e > s) return sum + (e - s);
      return sum;
    }, 0);
  }, [clips]);

  return (
    <>
      <nav>
        <div className="wrap">
          <div className="logo">
            <span className="mark" aria-hidden="true">
              <svg viewBox="0 0 14 14">
                <path d="M3 1.5v11l9-5.5z" />
              </svg>
            </span>
            Anonymous AI
          </div>
          <div className="nav-r">
            <span className="pill">Clip cutter</span>
          </div>
        </div>
      </nav>

      <main className="wrap">
        <section className="hero hero-single">
          <div>
            <p className="eyebrow">Simple video clip cutter</p>
            <h1>Cut your video into clips.</h1>
            <p className="lead">
              Paste a YouTube link or upload a video, choose the parts you want, and export them as
              separate clips. No transcription, no AI &mdash; just clean cuts.
            </p>
          </div>
        </section>

        <section className="workspace">
          <div className="card panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">1. Choose a video</h2>
                <p className="panel-sub">Use a local file, or paste a YouTube link.</p>
              </div>
              {duration !== null && <span className="badge">Duration: {fmtSec(duration)}</span>}
            </div>

            <div className="tabs" role="tablist" aria-label="Video source">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "file"}
                onClick={() => { setTab("file"); setError(""); }}
              >
                Upload file
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "url"}
                onClick={() => { setTab("url"); setError(""); }}
              >
                YouTube link
              </button>
            </div>

            {tab === "file" ? (
              <>
                <label className="drop" htmlFor="video-file">
                  {file ? file.name : "Choose a video file"}
                </label>
                <input
                  id="video-file"
                  type="file"
                  accept="video/*"
                  className="hidden"
                  onChange={onFileChange}
                />
              </>
            ) : (
              <div>
                <input
                  type="url"
                  value={youtubeUrl}
                  onChange={(e) => { setYoutubeUrl(e.target.value); setError(""); }}
                  placeholder="https://youtube.com/watch?v=..."
                  aria-label="YouTube link"
                />
                <p className="hint">
                  Note: on some hosts (like Render/Vercel) YouTube may block server downloads. If that happens, download the video and use “Upload file”.
                </p>
              </div>
            )}

            {tab === "file" && videoUrl && (
              <div className="preview-wrap">
                <video
                  ref={videoRef}
                  className="preview-video"
                  src={videoUrl}
                  controls
                  preload="metadata"
                  onLoadedMetadata={onLoadedMetadata}
                />
              </div>
            )}
          </div>

          <div className="card panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">2. Pick the clips</h2>
                <p className="panel-sub">
                  Set a start and end time for each clip. For local files, use the player to grab the current time.
                </p>
              </div>
              <div className="panel-actions">
                <button type="button" className="sec small" onClick={splitEvenly} disabled={busy}>
                  Split evenly
                </button>
                <button type="button" className="sec small" onClick={addClip} disabled={busy}>
                  + Add clip
                </button>
              </div>
            </div>

            <div className="clip-list">
              {clips.map((c, idx) => (
                <div className="clip-row" key={c.id}>
                  <div className="clip-row-index">{idx + 1}</div>
                  <label className="field">
                    <span>Label</span>
                    <input
                      type="text"
                      value={c.label}
                      onChange={(e) => updateClip(c.id, { label: e.target.value })}
                      placeholder={`Clip ${idx + 1}`}
                      disabled={busy}
                    />
                  </label>
                  <label className="field">
                    <span>Start</span>
                    <div className="time-input">
                      <input
                        type="text"
                        value={c.start}
                        onChange={(e) => updateClip(c.id, { start: e.target.value })}
                        placeholder="0:00"
                        disabled={busy}
                      />
                      <button
                        type="button"
                        className="mini"
                        onClick={() => setClipFromPreview(c.id, "start")}
                        disabled={busy || !videoUrl || tab !== "file"}
                        title="Use current video time"
                      >
                        Use time
                      </button>
                    </div>
                  </label>
                  <label className="field">
                    <span>End</span>
                    <div className="time-input">
                      <input
                        type="text"
                        value={c.end}
                        onChange={(e) => updateClip(c.id, { end: e.target.value })}
                        placeholder="0:30"
                        disabled={busy}
                      />
                      <button
                        type="button"
                        className="mini"
                        onClick={() => setClipFromPreview(c.id, "end")}
                        disabled={busy || !videoUrl || tab !== "file"}
                        title="Use current video time"
                      >
                        Use time
                      </button>
                    </div>
                  </label>
                  <div className="clip-row-end">
                    <span className="clip-len">
                      {(() => {
                        const s = parseTime(c.start);
                        const e = parseTime(c.end);
                        return Number.isFinite(s) && Number.isFinite(e) && e > s ? fmtSec(e - s) : "—";
                      })()}
                    </span>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => removeClip(c.id)}
                      disabled={busy || clips.length === 1}
                      aria-label={`Remove clip ${idx + 1}`}
                      title="Remove"
                    >
                      ×
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="options-row">
              <label className="field format-field">
                <span>Output format</span>
                <select value={format} onChange={(e) => setFormat(e.target.value)} disabled={busy}>
                  <option value="original">Original size</option>
                  <option value="vertical">Vertical 9:16 (crop)</option>
                </select>
              </label>
              <div className="summary">
                <span>{clips.length} clip{clips.length === 1 ? "" : "s"}</span>
                <span className="dot-sep">•</span>
                <span>{fmtSec(totalSelected)} total</span>
              </div>
              <button type="button" className="go" onClick={cutClips} disabled={busy}>
                {busy ? "Cutting..." : "Cut clips"}
              </button>
            </div>

            <p className="err" role="alert">{error}</p>
          </div>
        </section>

        {results.length > 0 && (
          <section className="results">
            <div className="rh">
              <div>
                <h2>Your clips</h2>
                <p className="panel-sub">{results.length} clip{results.length === 1 ? "" : "s"} ready</p>
              </div>
              <button type="button" className="sec" onClick={downloadAll}>Download all</button>
            </div>
            <div className="grid">
              {results.map((r) => (
                <article className="card clip" key={r.id}>
                  <div className="thumb thumb-video">
                    <span className="dur">{r.durationLabel}</span>
                    <video className="clip-video" src={r.download_url} controls preload="metadata" playsInline />
                  </div>
                  <div className="meta">
                    <h3>{r.label}</h3>
                    <span className="score">{r.startLabel} - {r.endLabel}</span>
                  </div>
                  <div className="act">
                    <button type="button" onClick={() => download(r.download_url, r.name)}>Download</button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}
      </main>

      <footer>
        <div className="wrap">&copy; 2026 Anonymous AI. Simple clip cutting.</div>
      </footer>

      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}
