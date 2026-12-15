"use client";

import { useRef, useState } from "react";

const STEPS = [
  { label: "Get video", sub: "Link or upload" },
  { label: "Transcribe", sub: "Speech to text" },
  { label: "Find moments", sub: "Titles and captions" },
  { label: "Cut clips", sub: "9:16 with subtitles" },
];

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE || "").replace(/\/$/, "");

function fmt(d) {
  const sec = Math.max(0, Math.round(Number(d) || 0));
  return Math.floor(sec / 60) + ":" + ("0" + (sec % 60)).slice(-2);
}

export default function Home() {
  const [tab, setTab] = useState("url");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState(null);
  const [fileName, setFileName] = useState("");
  const [count, setCount] = useState("6");
  const [minSeconds, setMinSeconds] = useState("30");
  const [maxSeconds, setMaxSeconds] = useState("90");
  const [autoMode, setAutoMode] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [stepState, setStepState] = useState(["idle", "idle", "idle", "idle"]);
  const [clips, setClips] = useState([]);
  const [showResults, setShowResults] = useState(false);
  const [toast, setToast] = useState("");
  const [statusText, setStatusText] = useState("");

  const workRef = useRef(null);
  const toastTimer = useRef(null);
  const timersRef = useRef([]);

  function showToast(message) {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2600);
  }

  function setStep(n) {
    setStepState(STEPS.map((_, i) => (i < n ? "done" : i === n ? "active" : "idle")));
  }

  function clearTimers() {
    timersRef.current.forEach(clearTimeout);
    timersRef.current = [];
  }

  function schedule(fn, ms) {
    const t = setTimeout(fn, ms);
    timersRef.current.push(t);
    return t;
  }

  function startProgress() {
    clearTimers();
    setStep(0);
    setStatusText("Downloading / preparing your video...");
    schedule(() => { setStep(1); setStatusText("Transcribing audio..."); }, 2500);
    schedule(() => { setStep(2); setStatusText("Finding the best moments..."); }, 12000);
    schedule(() => { setStep(3); setStatusText("Cutting vertical clips..."); }, 28000);
  }

  function handleFileChange(e) {
    const f = e.target.files && e.target.files[0];
    setFile(f || null);
    setFileName(f ? f.name : "");
  }

  async function run() {
    if (busy) return;
    setError("");

    if (tab === "url") {
      const trimmed = url.trim();
      if (!/^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(trimmed)) {
        setError("Paste a full YouTube link, such as https://youtube.com/watch?v=...");
        return;
      }
    } else if (!file) {
      setError("Choose a video or audio file first.");
      return;
    }

    setBusy(true);
    setShowResults(false);
    setClips([]);
    if (workRef.current) {
      workRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    startProgress();

    try {
      const fd = new FormData();
      fd.append("source_type", tab);
      fd.append("count", String(count || "6"));
      fd.append("length_preset", autoMode ? "auto" : "custom");
      fd.append("min_seconds", String(minSeconds || "30"));
      fd.append("max_seconds", String(maxSeconds || "90"));
      fd.append("auto_mode", autoMode ? "true" : "false");
      if (tab === "url") {
        fd.append("youtube_url", url.trim());
      } else {
        fd.append("file", file);
      }

      const res = await fetch(`${API_BASE}/api/process`, {
        method: "POST",
        body: fd,
      });

      const raw = await res.text();
      let data = {};
      try {
        data = raw ? JSON.parse(raw) : {};
      } catch {
        data = {};
      }
      if (!res.ok) {
        const detail =
          data?.detail ||
          (raw && raw.length < 400 ? raw : "") ||
          `Request failed (${res.status}). Make sure the backend is running on port 8000.`;
        throw new Error(detail);
      }

      const received = Array.isArray(data.clips) ? data.clips : [];
      if (received.length === 0) {
        throw new Error("No clips were generated. Try a different video or settings.");
      }

      clearTimers();
      setStep(4);
      setStatusText("");
      setClips(received);
      setShowResults(true);
    } catch (err) {
      clearTimers();
      setStepState(["idle", "idle", "idle", "idle"]);
      setStatusText("");
      const msg = err?.message || "Processing failed.";
      if (msg === "Failed to fetch" || msg.includes("NetworkError")) {
        setError("Could not reach the backend. Make sure the API server is running on port 8000.");
      } else {
        setError(msg);
      }
    } finally {
      setBusy(false);
    }
  }

  async function copyCaption(clip) {
    const text = clip.title + ": " + clip.caption;
    try {
      await navigator.clipboard.writeText(text);
      showToast("Caption copied");
    } catch {
      showToast("Could not copy");
    }
  }

  function clipHref(clip) {
    if (!clip?.download_url) return "";
    return clip.download_url.startsWith("http")
      ? clip.download_url
      : `${API_BASE}${clip.download_url}`;
  }

  function downloadClip(clip) {
    const href = clipHref(clip);
    if (!href) return;
    const a = document.createElement("a");
    a.href = href;
    a.download = `clip-${clip.id || "1"}.mp4`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function downloadAll() {
    if (!clips.length) return;
    clips.forEach((clip, i) => {
      setTimeout(() => downloadClip(clip), i * 350);
    });
  }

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
            <a href="#work">How it works</a>
            <span className="pill">Beta</span>
          </div>
        </div>
      </nav>

      <main className="wrap">
        <section className="hero">
          <div>
            <h1>Turn every message into ready-to-post clips.</h1>
            <p className="lead">
              Add a video and Anonymous AI transcribes it, finds the strongest 30-second to 2-minute
              moments, and cuts them into vertical clips with subtitles.
            </p>
            <div className="card in">
              <div className="tabs" role="tablist" aria-label="Input type">
                <button
                  role="tab"
                  aria-selected={tab === "url"}
                  onClick={() => { setTab("url"); setError(""); }}
                  type="button"
                >
                  YouTube link
                </button>
                <button
                  role="tab"
                  aria-selected={tab === "file"}
                  onClick={() => { setTab("file"); setError(""); }}
                  type="button"
                >
                  Upload file
                </button>
              </div>

              <div id="pane-url" className={tab === "url" ? "" : "hidden"}>
                <input
                  type="url"
                  id="url"
                  placeholder="https://youtube.com/watch?v=..."
                  aria-label="YouTube link"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </div>

              <div id="pane-file" className={tab === "file" ? "" : "hidden"}>
                <label className="drop" htmlFor="file" id="dropLabel">
                  {fileName || "Choose a video or audio file"}
                </label>
                <input
                  type="file"
                  id="file"
                  accept="video/*,audio/*"
                  className="hidden"
                  onChange={handleFileChange}
                />
              </div>

              <div className="opts">
                <label>
                  Clips{" "}
                  <input
                    type="number"
                    min="1"
                    max="20"
                    value={count}
                    onChange={(e) => setCount(e.target.value)}
                    disabled={busy || autoMode}
                    style={{ width: 72, padding: "6px 8px", borderRadius: 8, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--ink)" }}
                  />
                </label>
                <label>
                  Min (sec){" "}
                  <input
                    type="number"
                    min="10"
                    max="300"
                    value={minSeconds}
                    onChange={(e) => setMinSeconds(e.target.value)}
                    disabled={busy || autoMode}
                    style={{ width: 84, padding: "6px 8px", borderRadius: 8, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--ink)" }}
                  />
                </label>
                <label>
                  Max (sec){" "}
                  <input
                    type="number"
                    min="15"
                    max="300"
                    value={maxSeconds}
                    onChange={(e) => setMaxSeconds(e.target.value)}
                    disabled={busy || autoMode}
                    style={{ width: 84, padding: "6px 8px", borderRadius: 8, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--ink)" }}
                  />
                </label>
                <button
                  type="button"
                  className="sec"
                  onClick={() => setAutoMode((v) => !v)}
                  disabled={busy}
                  aria-pressed={autoMode}
                  style={autoMode ? { borderColor: "var(--accent)", color: "var(--accent)", background: "var(--soft)" } : undefined}
                  title="Let AI choose clip count and lengths"
                >
                  {autoMode ? "AI deciding" : "Let AI decide"}
                </button>
                <button className="go" id="go" onClick={run} disabled={busy} type="button">
                  {busy ? "Processing..." : "Generate clips"}
                </button>
              </div>
              <p className="err" id="err" role="alert">{error}</p>
            </div>
          </div>


        </section>

        <section className="trust">
          <div>
            <strong>Full transcript</strong>
            <span>Every word of the message, written out so nothing is missed.</span>
          </div>
          <div>
            <strong>Moments that stand alone</strong>
            <span>Each clip comes with a title, caption and impact score.</span>
          </div>
          <div>
            <strong>Vertical with subtitles</strong>
            <span>9:16 format for Reels, Shorts and TikTok.</span>
          </div>
        </section>

        <section className="work" id="work" ref={workRef}>
          <div className="card stepper" id="steps" aria-live="polite">
            {STEPS.map((s, i) => (
              <div className="st" data-s={stepState[i]} key={s.label}>
                <span className="dot"><i>{i + 1}</i></span>
                <div>
                  <b>{s.label}</b>
                  <small>{s.sub}</small>
                </div>
              </div>
            ))}
          </div>
          {statusText && <p style={{ color: "var(--muted)", marginTop: -12, marginBottom: 18, fontSize: ".92rem" }}>{statusText}</p>}

          {showResults && (
            <div id="results" aria-label="Clips">
              <div className="rh">
                <div>
                  <h2>Your clips</h2>
                  <p id="rs">{clips.length} moments found</p>
                </div>
                <div className="btns">
                  <button className="sec" id="rescout" onClick={run} type="button" disabled={busy}>
                    Regenerate
                  </button>
                  <button className="sec" id="all" type="button" onClick={downloadAll}>
                    Download all
                  </button>
                </div>
              </div>
              <div className="grid" id="grid">
                {clips.map((c) => (
                  <article className="card clip" key={c.id}>
                    <div className="thumb thumb-video">
                      <span className="dur">{fmt(c.duration)}</span>
                      {clipHref(c) ? (
                        <video
                          className="clip-video"
                          src={clipHref(c)}
                          controls
                          preload="metadata"
                          playsInline
                        />
                      ) : (
                        <div className="sb" dangerouslySetInnerHTML={{ __html: c.subtitle || c.title }} />
                      )}
                    </div>
                    <div className="meta">
                      <h3>{c.title}</h3>
                      <span className="score" title="Impact score">{c.score}</span>
                    </div>
                    <p>{c.caption}</p>
                    <div className="act">
                      <button type="button" onClick={() => downloadClip(c)}>
                        Download
                      </button>
                      <button type="button" onClick={() => copyCaption(c)}>
                        Copy caption
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}
        </section>
      </main>

      <footer>
        <div className="wrap">&copy; 2026 Anonymous AI. Clips, made simple.</div>
      </footer>

      {toast && (
        <div className="toast" id="toast" role="status">{toast}</div>
      )}
    </>
  );
}
