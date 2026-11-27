import type { RenderPrivateChart } from "../../ports/privateChartRenderer.js";

const WIDTH = 960;
const LEFT = 42;
const FIRST_ROW = 128;
const ROW_HEIGHT = 58;
const PLOT_START = 290;
const PLOT_END = 735;
const FONT = '"Microsoft YaHei", "Noto Sans CJK SC", sans-serif';

const numberLabels = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 7 });
const scientificLabels = new Intl.NumberFormat("zh-CN", { notation: "scientific", maximumSignificantDigits: 7 });

function formatValue(value: number): string {
  const magnitude = Math.abs(value);
  return (magnitude >= 1e8 || (magnitude > 0 && magnitude < 0.001) ? scientificLabels : numberLabels).format(value);
}

export const renderPrivateChart: RenderPrivateChart = async ({ title, unit, points }) => {
  const { createCanvas } = await import("@napi-rs/canvas");
  const height = FIRST_ROW + ROW_HEIGHT * points.length + 36;
  const canvas = createCanvas(WIDTH, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#faf9f6";
  ctx.fillRect(0, 0, WIDTH, height);
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#202929";
  ctx.font = `bold 42px ${FONT}`;
  ctx.fillText(title, LEFT, unit === undefined ? 59 : 47, WIDTH - 2 * LEFT);
  if (unit !== undefined) {
    ctx.fillStyle = "#526261";
    ctx.font = `26px ${FONT}`;
    ctx.fillText(unit, LEFT, 91);
  }

  const values = points.map(({ value }) => value);
  // Normalize before mapping so the difference between two finite extremes cannot overflow.
  const magnitude = Math.max(...values.map(Math.abs)) || 1;
  const min = Math.min(0, ...values) / magnitude;
  const max = Math.max(0, ...values) / magnitude;
  const plotX = (value: number) => PLOT_START +
    ((value / magnitude - min) / (max - min || 1)) * (PLOT_END - PLOT_START);
  const zero = plotX(0);

  ctx.fillStyle = "#718482";
  ctx.fillRect(zero - 1, FIRST_ROW - 4, 2, ROW_HEIGHT * points.length + 8);
  ctx.font = `30px ${FONT}`;
  points.forEach(({ label, value }, index) => {
    const center = FIRST_ROW + (index + 0.5) * ROW_HEIGHT;
    ctx.fillStyle = "#202929";
    ctx.textAlign = "left";
    ctx.fillText(label, LEFT, center, PLOT_START - LEFT - 20);
    ctx.textAlign = "right";
    ctx.fillText(formatValue(value), WIDTH - LEFT, center, WIDTH - PLOT_END - LEFT - 15);
    if (value !== 0) {
      const x = plotX(value);
      ctx.fillStyle = value < 0 ? "#ad4b32" : "#166d69";
      ctx.fillRect(Math.min(zero, x), center - 16, Math.abs(x - zero), 32);
    }
  });
  return canvas.encode("png");
};
