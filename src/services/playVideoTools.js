/**
 * Chat tool: play_video — open a YouTube video from loaded channel data.
 * User can specify by title (e.g. "play the asbestos video"), ordinal (e.g. "first video"),
 * or "most viewed". Returns a single video for the UI to show as a clickable card.
 */

export const PLAY_VIDEO_DECLARATION = {
  name: 'play_video',
  description:
    'Open or play a specific video from the loaded YouTube channel data. ' +
    'Use when the user asks to "play", "open", or "watch" a video. ' +
    'Select the video by: (1) title — match the user\'s words to the video title (e.g. "play the asbestos video"); ' +
    '(2) ordinal — first, second, third, last (e.g. "play the first video"); ' +
    '(3) most_viewed — the video with the highest viewCount. ' +
    'Call with exactly one of: by_title (and titleQuery), by_ordinal (and ordinal, 1-based; use 1 for first, N for last), or most_viewed.',
  parameters: {
    type: 'OBJECT',
    properties: {
      selection: {
        type: 'STRING',
        description: 'How to pick the video: "by_title", "by_ordinal", or "most_viewed".',
        enum: ['by_title', 'by_ordinal', 'most_viewed'],
      },
      titleQuery: {
        type: 'STRING',
        description: 'When selection is by_title: search phrase to match against video title (e.g. "asbestos").',
      },
      ordinal: {
        type: 'INTEGER',
        description: 'When selection is by_ordinal: 1 = first video, 2 = second, etc. Use the total count for "last".',
      },
    },
    required: ['selection'],
  },
};

function thumbnailUrl(videoId) {
  return `https://img.youtube.com/vi/${videoId || ''}/mqdefault.jpg`;
}

/**
 * Execute play_video for a list of channel videos.
 * Returns { _playVideo: true, video: { videoId, videoUrl, title, thumbnailUrl } } or { error: string }.
 */
export function executePlayVideo(videos, args) {
  if (!Array.isArray(videos) || !videos.length) {
    return { error: 'No videos data available.' };
  }

  const selection = args?.selection || 'most_viewed';
  let chosen = null;

  if (selection === 'most_viewed') {
    chosen = videos.reduce((best, v) => {
      const views = Number(v.viewCount) || 0;
      return views > (Number(best?.viewCount) || 0) ? v : best;
    });
  } else if (selection === 'by_ordinal') {
    const n = videos.length;
    const idx = Math.min(Math.max(1, Math.floor(Number(args?.ordinal) || 1)), n) - 1;
    chosen = videos[idx] ?? null;
  } else if (selection === 'by_title') {
    const query = (args?.titleQuery || '').toLowerCase().trim();
    if (!query) {
      return { error: 'titleQuery is required when selection is by_title.' };
    }
    const words = query.split(/\s+/).filter(Boolean);
    chosen = videos.find((v) => {
      const t = (v.title || '').toLowerCase();
      return words.every((w) => t.includes(w));
    }) || null;
    if (!chosen) {
      return { error: `No video found matching "${query}". Try a shorter or different phrase.` };
    }
  } else {
    return { error: `Unknown selection: ${selection}. Use by_title, by_ordinal, or most_viewed.` };
  }

  if (!chosen) {
    return { error: 'Could not find a video for that selection.' };
  }

  const videoId = chosen.videoId || chosen.id;
  const videoUrl = chosen.videoUrl || (videoId ? `https://www.youtube.com/watch?v=${videoId}` : null);
  if (!videoId || !videoUrl) {
    return { error: 'Video has no videoId or URL.' };
  }

  return {
    _playVideo: true,
    video: {
      videoId,
      videoUrl,
      title: chosen.title || 'Untitled',
      thumbnailUrl: thumbnailUrl(videoId),
    },
  };
}
