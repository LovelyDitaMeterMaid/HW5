import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import './MetricVsTimeChart.css';

const LINE_COLOR = '#818cf8';

function CustomTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  const value = payload[0]?.value;
  return (
    <div className="metric-vs-time-tooltip">
      <p className="metric-vs-time-tooltip-label">{label}</p>
      <p className="metric-vs-time-tooltip-value">
        {typeof value === 'number' ? value.toLocaleString() : value}
      </p>
    </div>
  );
}

export default function MetricVsTimeChart({ data, metric = 'viewCount', timeField = 'releaseDate', onExpand, enlarged }) {
  if (!data?.length) return null;

  const dataKey = metric;
  const metricLabel = metric === 'viewCount' ? 'Views' : metric === 'likeCount' ? 'Likes' : metric === 'commentCount' ? 'Comments' : metric;
  const height = enlarged ? 400 : 260;

  return (
    <div
      className={`metric-vs-time-chart-wrap${enlarged ? ' metric-vs-time-enlarged' : ''}`}
      onClick={() => onExpand?.()}
      role={onExpand ? 'button' : undefined}
      tabIndex={onExpand ? 0 : undefined}
      onKeyDown={(e) => onExpand && (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onExpand())}
    >
      <p className="metric-vs-time-chart-label">{metricLabel} vs time</p>
      <ResponsiveContainer width="100%" height={height}>
        <LineChart
          data={data}
          margin={{ top: 8, right: 16, left: 0, bottom: 24 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.07)" vertical={false} />
          <XAxis
            dataKey="date"
            tick={{ fill: 'rgba(255,255,255,0.6)', fontSize: 11, fontFamily: 'Inter,sans-serif' }}
            axisLine={{ stroke: 'rgba(255,255,255,0.12)' }}
            tickLine={false}
            angle={-35}
            textAnchor="end"
            interval={0}
          />
          <YAxis
            tick={{ fill: 'rgba(255,255,255,0.5)', fontSize: 11, fontFamily: 'Inter,sans-serif' }}
            axisLine={false}
            tickLine={false}
            width={55}
            tickFormatter={(v) => (v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(0) + 'k' : v)}
          />
          <Tooltip content={<CustomTooltip />} cursor={{ fill: 'rgba(255,255,255,0.04)' }} />
          <Line
            type="monotone"
            dataKey={dataKey}
            name={metricLabel}
            stroke={LINE_COLOR}
            strokeWidth={2}
            dot={{ fill: LINE_COLOR, strokeWidth: 0, r: 4 }}
            activeDot={{ r: 6, fill: LINE_COLOR, stroke: '#fff', strokeWidth: 2 }}
          />
        </LineChart>
      </ResponsiveContainer>
      {onExpand && !enlarged && <span className="metric-vs-time-click-hint">Click to enlarge</span>}
    </div>
  );
}
