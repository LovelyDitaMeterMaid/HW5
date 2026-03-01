import { useState, useCallback } from 'react';
import './YouTubeChannelDownload.css';

const API = process.env.REACT_APP_API_URL || '';

export default function YouTubeChannelDownload() {
  const [channelUrl, setChannelUrl] = useState('https://www.youtube.com/@veritasium');
  const [maxVideos, setMaxVideos] = useState(10);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const handleDownload = useCallback(async () => {
    setError('');
    setResult(null);
    setProgress({ current: 0, total: 0 });
    setLoading(true);
    try {
      const res = await fetch(`${API}/api/youtube/channel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelUrl: channelUrl.trim(),
          maxVideos: Math.min(100, Math.max(1, maxVideos)),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || res.statusText);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let data = null;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const msg = JSON.parse(line);
            if (msg.type === 'progress') setProgress({ current: msg.current, total: msg.total });
            if (msg.type === 'done') data = msg.data;
          } catch (_) {}
        }
      }
      if (buffer.trim()) {
        try {
          const msg = JSON.parse(buffer);
          if (msg.type === 'done') data = msg.data;
        } catch (_) {}
      }
      setResult(data);
    } catch (err) {
      setError(err.message || 'Download failed');
    } finally {
      setLoading(false);
      setProgress({ current: 0, total: 0 });
    }
  }, [channelUrl, maxVideos]);

  const handleDownloadJson = useCallback(() => {
    if (!result) return;
    const blob = new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `youtube-channel-${result.channelTitle?.replace(/\W+/g, '-') || 'data'}-${result.videoCount}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [result]);

  const progressPercent = progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;

  return (
    <div className="yt-download-page">
      <div className="yt-download-card">
        <h1 className="yt-download-title">YouTube Channel Download</h1>
        <p className="yt-download-desc">Enter a YouTube channel URL to download metadata (title, description, transcript, duration, views, likes, comments) for up to 100 videos.</p>

        <div className="yt-download-form">
          <label className="yt-label">Channel URL</label>
          <input
            type="url"
            className="yt-input"
            placeholder="https://www.youtube.com/@veritasium"
            value={channelUrl}
            onChange={(e) => setChannelUrl(e.target.value)}
            disabled={loading}
          />
          <label className="yt-label">Max videos (1–100)</label>
          <input
            type="number"
            className="yt-input yt-input-num"
            min={1}
            max={100}
            value={maxVideos}
            onChange={(e) => setMaxVideos(Number(e.target.value) || 10)}
            disabled={loading}
          />
          <button
            type="button"
            className="yt-button"
            onClick={handleDownload}
            disabled={loading}
          >
            {loading ? 'Downloading…' : 'Download Channel Data'}
          </button>
        </div>

        {loading && (
          <div className="yt-progress-wrap">
            <div className="yt-progress-bar">
              <div className="yt-progress-fill" style={{ width: `${progressPercent}%` }} />
            </div>
            <span className="yt-progress-text">
              {progress.current} / {progress.total} videos
            </span>
          </div>
        )}

        {error && <p className="yt-error">{error}</p>}

        {result && !loading && (
          <div className="yt-result">
            <p className="yt-result-summary">
              Downloaded {result.videoCount} video{result.videoCount !== 1 ? 's' : ''} from <strong>{result.channelTitle}</strong>.
            </p>
            <button type="button" className="yt-button yt-download-json-btn" onClick={handleDownloadJson}>
              Download JSON file
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
