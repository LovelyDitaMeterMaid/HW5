/**
 * Downloads 10 videos from https://www.youtube.com/@veritasium
 * and saves to public/veritasium-channel-10.json.
 * Run from project root with: node scripts/download-veritasium.js
 * Requires YOUTUBE_API_KEY or REACT_APP_YOUTUBE_API_KEY in .env
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const fs = require('fs');
const { downloadChannelData } = require('../server/youtube');

const CHANNEL_URL = 'https://www.youtube.com/@veritasium';
const MAX_VIDEOS = 10;
const OUT_FILE = path.join(__dirname, '..', 'public', 'veritasium-channel-10.json');

async function main() {
  console.log('Downloading', MAX_VIDEOS, 'videos from', CHANNEL_URL, '...');
  const data = await downloadChannelData(CHANNEL_URL, MAX_VIDEOS, (current, total, videoId) => {
    console.log(`  ${current}/${total} ${videoId}`);
  });
  fs.writeFileSync(OUT_FILE, JSON.stringify(data, null, 2), 'utf8');
  console.log('Saved to', OUT_FILE);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
