/**
 * 通用 SVG 平滑面积趋势图（零图表库依赖）。
 * - 某个系列全零时自动从图与图例中隐藏；
 * - 峰值点带数值气泡；悬浮显示当日参考线与明细卡；
 * - 宽度用 ResizeObserver 实测（画布几何禁止硬编码）。
 * 概览页「缺陷趋势」与工作台「我的节奏」共用，避免第二套图表实现。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Empty } from 'antd';

export interface TrendSeriesMeta<K extends string> {
  key: K;
  label: string;
  color: string;
}

/** 点对象只需满足 series key 均为 number,额外字段(如 date)不受限。 */
export type TrendPointLike<K extends string> = {
  date: string;
} & Record<K, number>;

const CHART_HEIGHT = 168;
const CHART_PAD = { top: 26, right: 20, bottom: 22, left: 20 };

/** 图表数值：大数取整带千分位，10 以上取整，小数保留 1 位。 */
function formatChartValue(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Math.abs(value) >= 1000) return Math.round(value).toLocaleString('zh-CN');
  if (Math.abs(value) >= 10) return String(Math.round(value));
  return value.toFixed(1);
}

interface Props<K extends string> {
  points: Array<TrendPointLike<K>>;
  series: Array<TrendSeriesMeta<K>>;
  /** 空态文案主语，如「最近 14 天」「本周」。 */
  label: string;
  emptyText?: string;
  height?: number;
}

export function TrendAreaChart<K extends string>({ points, series, label, emptyText, height = CHART_HEIGHT }: Props<K>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [tooltipWidth, setTooltipWidth] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(el);
    setWidth(el.getBoundingClientRect().width);
    return () => observer.disconnect();
  }, []);

  /** 实测悬浮卡宽度用于边界回夹；宽度随内容/字体变化（多系列、字体加载）都会重测。 */
  useLayoutEffect(() => {
    if (hoverIndex === null) return;
    setTooltipWidth(tooltipRef.current?.getBoundingClientRect().width ?? 0);
  }, [hoverIndex]);

  const activeSeries = useMemo(() => series
    .map((meta) => ({ ...meta, values: points.map((point) => Number(point[meta.key]) || 0) }))
    .filter((item) => item.values.some((value) => value > 0)), [points, series]);


  if (points.length === 0 || activeSeries.length === 0) {
    return (
      <div className="trend-area-empty" ref={containerRef}>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText || `${label}内还没有数据`} />
      </div>
    );
  }

  const max = Math.max(1, ...activeSeries.flatMap((item) => item.values));
  const innerW = Math.max(width - CHART_PAD.left - CHART_PAD.right, 0);
  const innerH = height - CHART_PAD.top - CHART_PAD.bottom;
  const step = points.length > 1 ? innerW / (points.length - 1) : 0;
  const xOf = (index: number) => CHART_PAD.left + (points.length > 1 ? index * step : innerW / 2);
  const yOf = (value: number) => CHART_PAD.top + innerH - (value / max) * innerH;

  /**
   * 单调三次插值（Fritsch–Carlson，同 ECharts monotone / D3 curveMonotoneX）：
   * 切线由相邻点差分约束，曲线只朝数据方向弯，贴底直线接陡峰不会向下过冲出假凹坑，
   * 也不会越过任何相邻两点的数值区间。Catmull-Rom 会甩尾，故弃用。
   */
  const smoothPath = (values: number[]): string => {
    const n = values.length;
    const xy = values.map((value, index) => [xOf(index), yOf(value)] as const);
    if (n < 3) {
      return xy.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    }
    const dydx: number[] = new Array(n);
    dydx[0] = xy[1][1] - xy[0][1];
    dydx[n - 1] = xy[n - 1][1] - xy[n - 2][1];
    for (let i = 1; i < n - 1; i += 1) {
      const a = xy[i][1] - xy[i - 1][1];
      const b = xy[i + 1][1] - xy[i][1];
      if (a * b <= 0) dydx[i] = 0;
      else dydx[i] = (a + b) / 2;
    }
    // Fritsch–Carlson 限幅：切线幅值不超过区间斜率的 3 倍，保证分段单调。
    for (let i = 0; i < n - 1; i += 1) {
      const dx = xy[i + 1][0] - xy[i][0];
      const dy = xy[i + 1][1] - xy[i][1];
      const s = dy / dx;
      if (s === 0) { dydx[i] = 0; dydx[i + 1] = 0; }
      else {
        const t = dydx[i] / s;
        if (t > 3) dydx[i] = 3 * s;
        const u = dydx[i + 1] / s;
        if (u > 3) dydx[i + 1] = 3 * s;
      }
    }
    let path = `M${xy[0][0].toFixed(1)},${xy[0][1].toFixed(1)}`;
    for (let i = 0; i < n - 1; i += 1) {
      const [x1, y1] = xy[i];
      const [x2, y2] = xy[i + 1];
      const dx = x2 - x1;
      path += ` C${(x1 + dx / 3).toFixed(1)},${(y1 + dydx[i] * dx / 3).toFixed(1)}`
        + ` ${(x2 - dx / 3).toFixed(1)},${(y2 - dydx[i + 1] * dx / 3).toFixed(1)}`
        + ` ${x2.toFixed(1)},${y2.toFixed(1)}`;
    }
    return path;
  };

  const areaPath = (linePath: string): string =>
    `${linePath} L${xOf(points.length - 1).toFixed(1)},${(CHART_PAD.top + innerH).toFixed(1)} L${xOf(0).toFixed(1)},${(CHART_PAD.top + innerH).toFixed(1)} Z`;

  /** X 轴抽稀：按实测宽度限制标签数；日期显示 MM-DD，带时刻的行显示 HH:mm。 */
  const axisLabel = (text: string): string => {
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(5, 10);
    const dateTime = /^\d{2}-\d{2}\s+(\d{2}:\d{2})/.exec(text);
    if (dateTime) return dateTime[1];
    if (/^\d{2}:\d{2}:\d{2}/.test(text)) return text.slice(0, 8);
    return text;
  };
  const maxTicks = Math.max(2, Math.min(points.length, Math.floor((width || 720) / 96)));
  const tickStep = Math.max(1, Math.ceil((points.length - 1) / Math.max(maxTicks - 1, 1)));
  const dateLabels = points
    .map((point, index) => ({ index, text: axisLabel(point.date) }))
    .filter((item) => item.index === 0
      || item.index === points.length - 1
      || item.index % tickStep === 0);

  /** 边界回夹：悬浮卡中心点夹在容器内，最左/最右列悬浮时卡片不再探出被截断。 */
  const half = tooltipWidth / 2;
  const rawCenter = hoverIndex === null ? 0 : xOf(hoverIndex);
  const tooltipCenter = Math.min(Math.max(rawCenter, half), Math.max(width - half, half));

  return (
    <div className="trend-area-wrap" ref={containerRef}>
      <svg
        className="trend-area-svg"
        width={width || undefined}
        height={height}
        viewBox={width ? `0 0 ${width} ${height}` : undefined}
        role="img"
        aria-label={`${label}趋势`}
        onMouseLeave={() => setHoverIndex(null)}
      >
        <defs>
          {activeSeries.map((item) => (
            <linearGradient key={item.key} id={`trend-fill-${item.key}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={item.color} stopOpacity="0.26" />
              <stop offset="100%" stopColor={item.color} stopOpacity="0.02" />
            </linearGradient>
          ))}
        </defs>
        {[0.5, 1].map((ratio) => (
          <line key={ratio} className="trend-area-grid"
            x1={CHART_PAD.left} x2={width - CHART_PAD.right}
            y1={CHART_PAD.top + innerH * ratio} y2={CHART_PAD.top + innerH * ratio} />
        ))}
        {(activeSeries.length > 1 || points.length < 3) && (
          <text className="trend-area-max" textAnchor="end" x={width - CHART_PAD.right} y={CHART_PAD.top - 8}>{formatChartValue(max)}</text>
        )}
        {hoverIndex !== null && (
          <line className="trend-area-hoverline"
            x1={xOf(hoverIndex)} x2={xOf(hoverIndex)}
            y1={CHART_PAD.top - 4} y2={CHART_PAD.top + innerH} />
        )}
        {activeSeries.map((item) => (
          <g key={item.key}>
            <path className="trend-area-fill" d={areaPath(smoothPath(item.values))} fill={`url(#trend-fill-${item.key})`} />
            <path className={`trend-area-line is-${item.key}`} d={smoothPath(item.values)} style={{ stroke: item.color }} />
          </g>
        ))}
        {hoverIndex !== null && points[hoverIndex] && (
          <g>
            {activeSeries.map((item) => (
              <circle key={item.key} className="trend-area-point" style={{ fill: item.color }} cx={xOf(hoverIndex)} cy={yOf(item.values[hoverIndex])} r={3.5} />
            ))}
          </g>
        )}
        {activeSeries.map((item) => {
          const peakIndex = item.values.indexOf(Math.max(...item.values));
          if (points.length === 2 || (item.values[peakIndex] <= 0 && points.length !== 1)) return null;
          return (
            <g key={`peak-${item.key}`}>
              <circle className="trend-area-point" style={{ fill: item.color }} cx={xOf(peakIndex)} cy={yOf(item.values[peakIndex])} r={3} />
              <text className="trend-area-peak" style={{ fill: item.color }} x={xOf(peakIndex)} y={yOf(item.values[peakIndex]) - 9}>{formatChartValue(item.values[peakIndex])}</text>
            </g>
          );
        })}
        {dateLabels.map((item) => (
          <text
            key={item.index} className="trend-area-date"
            style={{ textAnchor: item.index === 0 ? 'start' : item.index === points.length - 1 ? 'end' : 'middle' }}
            x={xOf(item.index)} y={height - 6}
          >
            {item.text}
          </text>
        ))}
        {points.map((point, index) => (
          <rect key={point.date} className="trend-area-hitbox" fill="transparent"
            x={xOf(index) - step / 2} y={CHART_PAD.top - 4} width={Math.max(step, 12)} height={innerH + 4}
            onMouseEnter={() => setHoverIndex(index)} />
        ))}
      </svg>
      {hoverIndex !== null && points[hoverIndex] && (
        <div className="trend-area-tooltip" ref={tooltipRef} style={{ left: `${(tooltipCenter / Math.max(width, 1)) * 100}%` }}>
          <div className="trend-area-tooltip-date">{points[hoverIndex].date}</div>
          {activeSeries.map((item) => (
            <div key={item.key} className="trend-area-tooltip-row">
              <i style={{ background: item.color }} />
              {item.label} {formatChartValue(item.values[hoverIndex])}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 与图内实际有数据的系列一一对应的图例。 */
export function TrendLegend<K extends string>({ points, series }: { points: Array<TrendPointLike<K>>; series: Array<TrendSeriesMeta<K>> }) {
  const active = series.filter((meta) => points.some((point) => Number(point[meta.key]) > 0));
  return (
    <span className="trend-area-legend">
      {active.map((meta) => (
        <span key={meta.key} className="trend-area-legend-item">
          <i style={{ background: meta.color }} />{meta.label}
        </span>
      ))}
    </span>
  );
}
