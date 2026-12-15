import type { IChartApiBase, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, SeriesType, Time } from 'lightweight-charts';

/** A price band drawn on the chart from `from` to `to` (chart time in seconds; `to` null = extend to the right edge). */
export interface DrawZone {
  from: number;
  to: number | null;
  top: number;
  bottom: number;
  color: string;
  fillAlpha: number;
  dashed: boolean;
  lineWidth: number;
  label: string;
}

type Scope = { context: CanvasRenderingContext2D; horizontalPixelRatio: number; verticalPixelRatio: number; bitmapSize: { width: number; height: number } };
type Target = { useBitmapCoordinateSpace(cb: (scope: Scope) => void): void };

/**
 * Lightweight Charts series primitive that draws rectangles (order-block zones) behind the candles.
 * A zone starting before the first loaded bar starts at the left edge; one starting between bars snaps to the
 * nearest earlier bar (higher-timeframe zones on a lower-timeframe chart).
 */
export class ZonesPrimitive implements ISeriesPrimitive<Time> {
  private chart?: IChartApiBase<Time>;
  private series?: ISeriesApi<SeriesType, Time>;
  private requestUpdate?: () => void;
  private zones: DrawZone[] = [];
  private barTimes: number[] = [];
  private views: readonly IPrimitivePaneView[];

  constructor() {
    const renderer: IPrimitivePaneRenderer = { draw: () => undefined, drawBackground: (target) => this.draw(target as unknown as Target) };
    this.views = [{ zOrder: () => 'bottom', renderer: () => renderer }];
  }

  attached(p: SeriesAttachedParameter<Time>): void { this.chart = p.chart; this.series = p.series; this.requestUpdate = p.requestUpdate; }
  detached(): void { this.chart = undefined; this.series = undefined; this.requestUpdate = undefined; }
  paneViews(): readonly IPrimitivePaneView[] { return this.views; }

  set(zones: DrawZone[], barTimes: number[]): void {
    this.zones = zones;
    this.barTimes = barTimes;
    this.requestUpdate?.();
  }

  /** x in CSS pixels for chart time `t`, snapping to the last bar at or before it. */
  private x(t: number, width: number): number | null {
    const ts = this.chart?.timeScale();
    if (!ts || !this.barTimes.length) return null;
    const direct = ts.timeToCoordinate(t as Time);
    if (direct != null) return direct;
    if (t < this.barTimes[0]) return 0;
    let lo = 0, hi = this.barTimes.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this.barTimes[mid] <= t) lo = mid; else hi = mid - 1; }
    const snapped = ts.timeToCoordinate(this.barTimes[lo] as Time);
    return snapped ?? (t > this.barTimes[this.barTimes.length - 1] ? width : null);
  }

  private draw(target: Target): void {
    const series = this.series;
    if (!series || !this.zones.length) return;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
      const width = bitmapSize.width / hr;
      ctx.save();
      ctx.font = `${Math.round(10 * vr)}px ui-monospace, Consolas, monospace`;
      ctx.textBaseline = 'top';
      for (const z of this.zones) {
        const x1 = this.x(z.from, width);
        const x2 = z.to == null ? width : this.x(z.to, width);
        const y1 = series.priceToCoordinate(z.top);
        const y2 = series.priceToCoordinate(z.bottom);
        if (x1 == null || x2 == null || y1 == null || y2 == null || x2 <= x1) continue;
        const left = Math.round(x1 * hr), right = Math.round(x2 * hr);
        const top = Math.round(Math.min(y1, y2) * vr), height = Math.max(1, Math.round(Math.abs(y2 - y1) * vr));
        ctx.globalAlpha = z.fillAlpha;
        ctx.fillStyle = z.color;
        ctx.fillRect(left, top, right - left, height);
        ctx.globalAlpha = Math.min(1, z.fillAlpha * 4);
        ctx.strokeStyle = z.color;
        ctx.lineWidth = z.lineWidth * hr;
        ctx.setLineDash(z.dashed ? [4 * hr, 3 * hr] : []);
        ctx.strokeRect(left + 0.5, top + 0.5, right - left - 1, height - 1);
        if (height > 11 * vr && right - left > 60 * hr) {
          ctx.globalAlpha = 0.95;
          ctx.fillStyle = z.color;
          ctx.fillText(z.label, left + 4 * hr, top + 2 * vr);
        }
      }
      ctx.restore();
    });
  }
}
