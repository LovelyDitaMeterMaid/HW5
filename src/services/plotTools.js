/**
 * Chat tool: plot_metric_vs_time — plot a numeric field vs time for channel videos.
 * Used when the user has loaded YouTube channel JSON (or similar) with a videos array.
 */

export const PLOT_METRIC_VS_TIME_DECLARATION = {
  name: 'plot_metric_vs_time',
  description:
    'Plot a numeric metric (views, likes, comments, etc.) vs time for the channel videos. ' +
    'Use when the user asks to plot, graph, or visualize a metric over time (e.g. "plot views vs time", "graph likes over release date"). ' +
    'The data has videos with releaseDate (ISO date), viewCount, likeCount, commentCount. ' +
    'Call this tool with the metric they want on the y-axis.',
  parameters: {
    type: 'OBJECT',
    properties: {
      metric: {
        type: 'STRING',
        description:
          'The numeric field to plot on the y-axis. Use one of: viewCount, likeCount, commentCount, or duration.',
      },
      timeField: {
        type: 'STRING',
        description:
          'Optional. The time field for the x-axis. Default is releaseDate. Use releaseDate for video publish date.',
      },
    },
    required: ['metric'],
  },
};

const DEFAULT_TIME_FIELD = 'releaseDate';
const NUMERIC_FIELDS = ['viewCount', 'likeCount', 'commentCount', 'duration'];

function parseDate(v) {
  if (!v) return null;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
}

/**
 * Execute plot_metric_vs_time for a list of channel videos.
 * Returns a chart payload the UI can render, or an error object.
 */
export function executePlotMetricVsTime(videos, args) {
  if (!Array.isArray(videos) || !videos.length) {
    return { error: 'No videos data available to plot.' };
  }

  const metric = args.metric || 'viewCount';
  const timeField = args.timeField || DEFAULT_TIME_FIELD;

  const normalizedMetric = NUMERIC_FIELDS.find(
    (f) => f.toLowerCase() === metric.toLowerCase()
  ) || metric;

  const points = videos
    .map((v) => {
      const t = parseDate(v[timeField] || v.releaseDate);
      const raw = v[normalizedMetric] ?? v[metric];
      const value = typeof raw === 'number' && !Number.isNaN(raw) ? raw : Number(raw);
      if (t == null || Number.isNaN(value)) return null;
      return {
        timestamp: t,
        date: (v[timeField] || v.releaseDate || '').slice(0, 10),
        value,
      };
    })
    .filter(Boolean);

  if (!points.length) {
    return {
      error: `No valid data for metric "${metric}" and time field "${timeField}". Available metrics: viewCount, likeCount, commentCount, duration.`,
    };
  }

  points.sort((a, b) => a.timestamp - b.timestamp);

  const data = points.map((p) => ({
    date: p.date,
    [metric]: p.value,
  }));

  return {
    _chartType: 'metric_vs_time',
    data,
    metric: normalizedMetric,
    timeField: timeField || DEFAULT_TIME_FIELD,
  };
}
