/**
 * YouTube channel data download using Data API v3 + youtube-transcript.
 * Requires YOUTUBE_API_KEY or REACT_APP_YOUTUBE_API_KEY in .env
 */

const { YoutubeTranscript } = require('youtube-transcript');

const API_KEY = process.env.YOUTUBE_API_KEY || process.env.REACT_APP_YOUTUBE_API_KEY;
const BASE = 'https://www.googleapis.com/youtube/v3';

function parseChannelHandle(url) {
  const u = url.trim();
  const match = u.match(/youtube\.com\/@([^/?\s]+)/i) || u.match(/youtube\.com\/channel\/([^/?\s]+)/i) || u.match(/youtube\.com\/c\/([^/?\s]+)/i);
  if (match) return match[1];
  if (u.startsWith('@')) return u.slice(1).split(/[/?]/)[0];
  return null;
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`YouTube API: ${res.status} ${await res.text()}`);
  return res.json();
}

/** Get channel ID from handle (e.g. veritasium) or channel ID */
async function getChannelId(handleOrId) {
  if (handleOrId.length === 24 && /^UC[\w-]{22}$/.test(handleOrId)) return handleOrId;
  const url = `${BASE}/channels?part=id,snippet,contentDetails&key=${API_KEY}&forHandle=${encodeURIComponent(handleOrId.startsWith('@') ? handleOrId : '@' + handleOrId)}`;
  const data = await fetchJson(url);
  if (!data.items || data.items.length === 0) throw new Error('Channel not found');
  return data.items[0].id;
}

/** Get uploads playlist ID from channel ID */
async function getUploadsPlaylistId(channelId) {
  const url = `${BASE}/channels?part=contentDetails&id=${channelId}&key=${API_KEY}`;
  const data = await fetchJson(url);
  const uploads = data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) throw new Error('Uploads playlist not found');
  return uploads;
}

/** Get up to maxResults video IDs from a playlist (newest first) */
async function getPlaylistVideoIds(playlistId, maxResults = 50, pageToken = '') {
  const url = `${BASE}/playlistItems?part=snippet&playlistId=${playlistId}&maxResults=${Math.min(50, maxResults)}&key=${API_KEY}${pageToken ? '&pageToken=' + pageToken : ''}`;
  const data = await fetchJson(url);
  const ids = (data.items || []).map((i) => i.snippet?.resourceId?.videoId).filter(Boolean);
  return { ids, nextPageToken: data.nextPageToken || null };
}

/** Get video details (snippet, contentDetails, statistics) for up to 50 IDs */
async function getVideoDetails(videoIds) {
  if (videoIds.length === 0) return [];
  const url = `${BASE}/videos?part=snippet,contentDetails,statistics&id=${videoIds.join(',')}&key=${API_KEY}`;
  const data = await fetchJson(url);
  return data.items || [];
}

/** ISO 8601 duration to seconds (e.g. PT15M33S -> 933) */
function parseDuration(iso) {
  if (!iso) return null;
  const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/i);
  if (!m) return null;
  const h = parseInt(m[1] || 0, 10);
  const min = parseInt(m[2] || 0, 10);
  const s = parseInt(m[3] || 0, 10);
  return h * 3600 + min * 60 + s;
}

/** Fetch transcript for a video ID; returns text or null */
async function getTranscript(videoId) {
  try {
    const chunks = await YoutubeTranscript.fetchTranscript(videoId);
    if (Array.isArray(chunks)) return chunks.map((c) => (typeof c === 'string' ? c : c.text)).join(' ');
    return null;
  } catch {
    return null;
  }
}

/**
 * Download channel metadata (and optionally transcripts) for up to maxVideos.
 * onProgress(current, total, videoId) is called for each video.
 * Returns { channelId, channelTitle, fetchedAt, videos: [...] }
 */
async function downloadChannelData(channelUrl, maxVideos = 10, onProgress = () => {}) {
  if (!API_KEY) throw new Error('YOUTUBE_API_KEY or REACT_APP_YOUTUBE_API_KEY is required in .env');

  const handle = parseChannelHandle(channelUrl);
  if (!handle) throw new Error('Invalid channel URL. Use e.g. https://www.youtube.com/@veritasium');

  const channelId = await getChannelId(handle);
  const playlistId = await getUploadsPlaylistId(channelId);

  const allIds = [];
  let nextToken = '';
  while (allIds.length < maxVideos) {
    const { ids, nextPageToken } = await getPlaylistVideoIds(playlistId, Math.min(50, maxVideos - allIds.length), nextToken);
    allIds.push(...ids);
    if (!nextPageToken || ids.length === 0) break;
    nextToken = nextPageToken;
  }
  const videoIds = allIds.slice(0, maxVideos);

  const details = await getVideoDetails(videoIds);
  const channelTitle = details[0]?.snippet?.channelTitle || '';

  const videos = [];
  for (let i = 0; i < details.length; i++) {
    const d = details[i];
    const vid = d.id;
    onProgress(i + 1, details.length, vid);

    const transcript = await getTranscript(vid);
    videos.push({
      videoId: vid,
      videoUrl: `https://www.youtube.com/watch?v=${vid}`,
      title: d.snippet?.title || null,
      description: d.snippet?.description || null,
      duration: parseDuration(d.contentDetails?.duration),
      durationISO: d.contentDetails?.duration || null,
      releaseDate: d.snippet?.publishedAt || null,
      viewCount: d.statistics?.viewCount ? parseInt(d.statistics.viewCount, 10) : null,
      likeCount: d.statistics?.likeCount ? parseInt(d.statistics.likeCount, 10) : null,
      commentCount: d.statistics?.commentCount ? parseInt(d.statistics.commentCount, 10) : null,
      transcript: transcript || null,
    });
  }

  return {
    channelId,
    channelTitle,
    channelUrl: channelUrl.trim(),
    fetchedAt: new Date().toISOString(),
    videoCount: videos.length,
    videos,
  };
}

module.exports = { downloadChannelData, parseChannelHandle, getChannelId };
