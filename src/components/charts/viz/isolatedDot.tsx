import { Dot, type DotItemDotProps } from "recharts";

// A single observation between two gaps has no line segment of its own.
export function isolatedDot({ points, index, cx, cy, stroke }: DotItemDotProps) {
  if (cy == null || points[index - 1]?.y != null || points[index + 1]?.y != null) return null;
  return <Dot cx={cx} cy={cy} r={3} fill={stroke} />;
}
