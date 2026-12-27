import React, { useId, useMemo } from "react";
import { View, Text, StyleSheet } from "react-native";
import Svg, {
  Circle,
  Defs,
  G,
  Line,
  LinearGradient,
  Path,
  Rect,
  Stop,
  Text as SvgText,
} from "react-native-svg";

export interface SvgLineSeries {
  data: number[];
  color?: string;
  strokeWidth?: number;
}

export interface SvgLineChartProps {
  labels: string[];
  datasets: SvgLineSeries[];
  width: number;
  height?: number;
  labelColor?: string;
  gridColor?: string;
  primaryColor?: string;
}

export const SvgLineChart: React.FC<SvgLineChartProps> = ({
  labels,
  datasets,
  width,
  height = 220,
  labelColor = "rgba(255,255,255,0.68)",
  gridColor = "rgba(255,255,255,0.12)",
  primaryColor = "#6C5CE7",
}) => {
  const rawGradientId = useId();
  const areaGradientId = `financyLineArea_${rawGradientId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const padLeft = 42;
  const padRight = 16;
  const padTop = 18;
  const padBottom = 34;
  const plotW = Math.max(40, width - padLeft - padRight);
  const plotH = Math.max(40, height - padTop - padBottom);

  const { maxVal, yTicks } = useMemo(() => {
    let max = 0;
    for (const ds of datasets) {
      for (const v of ds.data || []) {
        const n = Number(v);
        if (Number.isFinite(n) && n > max) max = n;
      }
    }
    const safeMax = max > 0 ? max * 1.1 : 100;
    return {
      maxVal: safeMax,
      yTicks: [0, 0.25, 0.5, 0.75, 1].map((t) => safeMax * t),
    };
  }, [datasets]);

  const formatCompact = (n: number) => {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
    return String(Math.round(n));
  };

  const count = Math.max(
    labels.length,
    ...datasets.map((d) => (d.data ? d.data.length : 0)),
    1,
  );
  const stepX = count > 1 ? plotW / (count - 1) : 0;

  return (
    <Svg width={width} height={height}>
      <Defs>
        <LinearGradient id={areaGradientId} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0%" stopColor={primaryColor} stopOpacity="0.28" />
          <Stop offset="100%" stopColor={primaryColor} stopOpacity="0.02" />
        </LinearGradient>
      </Defs>

      {yTicks.map((val, idx) => {
        const y = padTop + plotH - (val / maxVal) * plotH;
        return (
          <G key={`grid-${idx}`}>
            <Line
              x1={padLeft}
              y1={y}
              x2={padLeft + plotW}
              y2={y}
              stroke={gridColor}
              strokeWidth={1}
            />
            <SvgText
              x={padLeft - 6}
              y={y + 4}
              fontSize={10}
              fill={labelColor}
              textAnchor="end">
              {formatCompact(val)}
            </SvgText>
          </G>
        );
      })}

      {datasets.map((ds, dsIdx) => {
        const pts = (ds.data || []).map((v, i) => {
          const val = Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0;
          const x = count > 1 ? padLeft + i * stepX : padLeft + plotW / 2;
          const y = padTop + plotH - (val / maxVal) * plotH;
          return { x, y };
        });
        if (pts.length === 0) return null;

        let linePath = `M ${pts[0].x} ${pts[0].y}`;
        for (let i = 0; i < pts.length - 1; i++) {
          const p0 = pts[i];
          const p1 = pts[i + 1];
          const cx = (p0.x + p1.x) / 2;
          linePath += ` C ${cx} ${p0.y}, ${cx} ${p1.y}, ${p1.x} ${p1.y}`;
        }
        const stroke = ds.color || primaryColor;
        const areaPath =
          dsIdx === 0 && pts.length > 1
            ? `${linePath} L ${pts[pts.length - 1].x} ${padTop + plotH} L ${pts[0].x} ${padTop + plotH} Z`
            : "";

        return (
          <G key={`ds-${dsIdx}`}>
            {areaPath ? <Path d={areaPath} fill={`url(#${areaGradientId})`} /> : null}
            <Path
              d={linePath}
              fill="none"
              stroke={stroke}
              strokeWidth={ds.strokeWidth || 2.25}
              strokeLinecap="round"
            />
            {pts.map((p, pIdx) => (
              <Circle
                key={`pt-${dsIdx}-${pIdx}`}
                cx={p.x}
                cy={p.y}
                r={3.2}
                fill={stroke}
              />
            ))}
          </G>
        );
      })}

      {labels.map((lbl, idx) => {
        const maxLabels = 7;
        const step = Math.max(1, Math.ceil(labels.length / maxLabels));
        if (idx % step !== 0 && idx !== labels.length - 1) return null;
        const x = count > 1 ? padLeft + idx * stepX : padLeft + plotW / 2;
        return (
          <SvgText
            key={`lbl-${idx}`}
            x={x}
            y={height - 10}
            fontSize={10}
            fill={labelColor}
            textAnchor="middle">
            {lbl}
          </SvgText>
        );
      })}
    </Svg>
  );
};

export interface SvgBarChartProps {
  labels: string[];
  values: number[];
  width: number;
  height?: number;
  barColor?: string;
  labelColor?: string;
  gridColor?: string;
}

export const SvgBarChart: React.FC<SvgBarChartProps> = ({
  labels,
  values,
  width,
  height = 220,
  barColor = "#6C5CE7",
  labelColor = "rgba(255,255,255,0.68)",
  gridColor = "rgba(255,255,255,0.12)",
}) => {
  const rawGradientId = useId();
  const areaGradientId = `financyLineArea_${rawGradientId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const padLeft = 42;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 42;
  const plotW = Math.max(40, width - padLeft - padRight);
  const plotH = Math.max(40, height - padTop - padBottom);

  const maxVal = useMemo(() => {
    const m = Math.max(0, ...values.map((v) => (Number.isFinite(v) ? v : 0)));
    return m > 0 ? m * 1.12 : 100;
  }, [values]);

  const count = Math.max(1, values.length);
  const slotW = plotW / count;
  const barW = Math.max(10, Math.min(34, slotW * 0.56));

  const formatCompact = (n: number) => {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
    return String(Math.round(n));
  };

  return (
    <Svg width={width} height={height}>
      {[0, 0.5, 1].map((t, idx) => {
        const val = maxVal * t;
        const y = padTop + plotH - t * plotH;
        return (
          <G key={`bgrid-${idx}`}>
            <Line
              x1={padLeft}
              y1={y}
              x2={padLeft + plotW}
              y2={y}
              stroke={gridColor}
              strokeWidth={1}
            />
            <SvgText
              x={padLeft - 6}
              y={y + 4}
              fontSize={10}
              fill={labelColor}
              textAnchor="end">
              {formatCompact(val)}
            </SvgText>
          </G>
        );
      })}

      {values.map((raw, idx) => {
        const val = Number.isFinite(raw) ? Math.max(0, raw) : 0;
        const barH = val > 0 ? Math.max(2, (val / maxVal) * plotH) : 0;
        const x = padLeft + idx * slotW + (slotW - barW) / 2;
        const y = padTop + plotH - barH;
        const lbl = labels[idx] || "";
        return (
          <G key={`bar-${idx}`}>
            {barH > 0 ? (
              <Rect
                x={x}
                y={y}
                width={barW}
                height={barH}
                rx={6}
                fill={barColor}
              />
            ) : null}
            <SvgText
              x={x + barW / 2}
              y={height - 14}
              fontSize={10}
              fill={labelColor}
              textAnchor="middle">
              {lbl.length > 7 ? `${lbl.slice(0, 6)}…` : lbl}
            </SvgText>
          </G>
        );
      })}
    </Svg>
  );
};

export interface SvgPieSlice {
  name: string;
  value: number;
  color: string;
}

export interface SvgPieChartProps {
  slices: SvgPieSlice[];
  size?: number;
  showLegend?: boolean;
  labelColor?: string;
}

export const SvgPieChart: React.FC<SvgPieChartProps> = ({
  slices,
  size = 156,
  showLegend = false,
  labelColor = "rgba(255,255,255,0.78)",
}) => {
  const total = slices.reduce((sum, s) => sum + Math.max(0, s.value || 0), 0);
  const cx = size / 2;
  const cy = size / 2;
  const outerR = size * 0.44;
  const innerR = size * 0.24;

  const arcs = useMemo(() => {
    if (total <= 0) return [];
    let angle = -Math.PI / 2;
    return slices.map((s) => {
      const val = Math.max(0, s.value || 0);
      const sweep = (val / total) * Math.PI * 2;
      const startAngle = angle;
      const endAngle = angle + sweep;
      angle = endAngle;

      if (sweep >= Math.PI * 1.999) {
        return { ...s, fullCircle: true, path: "" };
      }

      const x1 = cx + outerR * Math.cos(startAngle);
      const y1 = cy + outerR * Math.sin(startAngle);
      const x2 = cx + outerR * Math.cos(endAngle);
      const y2 = cy + outerR * Math.sin(endAngle);
      const ix1 = cx + innerR * Math.cos(endAngle);
      const iy1 = cy + innerR * Math.sin(endAngle);
      const ix2 = cx + innerR * Math.cos(startAngle);
      const iy2 = cy + innerR * Math.sin(startAngle);
      const largeArc = sweep > Math.PI ? 1 : 0;

      const d = [
        `M ${x1} ${y1}`,
        `A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2} ${y2}`,
        `L ${ix1} ${iy1}`,
        `A ${innerR} ${innerR} 0 ${largeArc} 0 ${ix2} ${iy2}`,
        "Z",
      ].join(" ");
      return { ...s, fullCircle: false, path: d };
    });
  }, [slices, total, cx, cy, outerR, innerR]);

  return (
    <View style={pieStyles.wrap}>
      <Svg width={size} height={size}>
        {arcs.map((arc, idx) =>
          arc.fullCircle ? (
            <Circle
              key={`slice-${idx}`}
              cx={cx}
              cy={cy}
              r={(outerR + innerR) / 2}
              fill="none"
              stroke={arc.color}
              strokeWidth={outerR - innerR}
            />
          ) : (
            <Path key={`slice-${idx}`} d={arc.path} fill={arc.color} />
          ),
        )}
      </Svg>
      {showLegend ? (
        <View style={pieStyles.legend}>
          {slices.map((s, idx) => {
            const pct = total > 0 ? Math.round((s.value / total) * 100) : 0;
            return (
              <View key={`leg-${idx}`} style={pieStyles.legendRow}>
                <View style={[pieStyles.dot, { backgroundColor: s.color }]} />
                <Text
                  style={[pieStyles.legendText, { color: labelColor }]}
                  numberOfLines={1}>
                  {s.name} ({pct}%)
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
};

const pieStyles = StyleSheet.create({
  wrap: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 14 },
  legend: { flex: 1, gap: 6 },
  legendRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  legendText: { fontSize: 12, flexShrink: 1 },
});
