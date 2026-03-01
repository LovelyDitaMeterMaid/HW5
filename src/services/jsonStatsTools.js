/**
 * Chat tool: compute_stats_json — mean, median, std, min, max for a numeric field
 * in channel JSON (e.g. viewCount, likeCount, commentCount, duration).
 */

export const COMPUTE_STATS_JSON_DECLARATION = {
  name: 'compute_stats_json',
  description:
    'Compute statistics (mean, median, standard deviation, min, max) for a numeric field ' +
    'across the loaded YouTube channel videos. Use when the user asks for statistics, average, ' +
    'distribution, or summary of a numeric column (e.g. views, likes, comments, duration). ' +
    'Available fields: viewCount, likeCount, commentCount, duration.',
  parameters: {
    type: 'OBJECT',
    properties: {
      field: {
        type: 'STRING',
        description:
          'The numeric field to compute stats for. Use one of: viewCount, likeCount, commentCount, duration.',
      },
    },
    required: ['field'],
  },
};

const NUMERIC_FIELDS = ['viewCount', 'likeCount', 'commentCount', 'duration'];

function toNumber(v) {
  if (v == null) return NaN;
  const n = Number(v);
  return Number.isNaN(n) ? NaN : n;
}

/**
 * Execute compute_stats_json for a list of channel videos.
 * Returns { _statsJson: true, field, stats: { mean, median, std, min, max }, count } or { error }.
 */
export function executeComputeStatsJson(videos, args) {
  if (!Array.isArray(videos) || !videos.length) {
    return { error: 'No videos data available.' };
  }

  const rawField = args?.field || 'viewCount';
  const field = NUMERIC_FIELDS.find((f) => f.toLowerCase() === rawField.toLowerCase()) || rawField;

  const values = videos
    .map((v) => toNumber(v[field] ?? v[rawField]))
    .filter((n) => !Number.isNaN(n));

  if (!values.length) {
    return {
      error: `No valid numeric values for field "${field}". Available: viewCount, likeCount, commentCount, duration.`,
    };
  }

  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((s, x) => s + x, 0);
  const mean = sum / n;
  const median = n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const variance = sorted.reduce((s, x) => s + (x - mean) ** 2, 0) / n;
  const std = Math.sqrt(variance);
  const min = sorted[0];
  const max = sorted[n - 1];

  return {
    _statsJson: true,
    field,
    count: n,
    stats: { mean, median, std, min, max },
  };
}
