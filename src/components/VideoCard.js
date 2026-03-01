import React from 'react';

/**
 * Clickable card for a YouTube video from play_video tool result.
 * Shows thumbnail and title; click opens video in new tab.
 */
export default function VideoCard({ video }) {
  if (!video?.videoUrl) return null;
  const { videoUrl, title, thumbnailUrl } = video;

  return (
    <a
      href={videoUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="chat-video-card"
      title="Open on YouTube"
    >
      <div className="chat-video-card-thumb">
        <img src={thumbnailUrl || ''} alt="" />
      </div>
      <div className="chat-video-card-title">{title || 'Video'}</div>
    </a>
  );
}
