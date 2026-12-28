/** Live view of one captured futures contract. CVD is ESTIMATED from snapshots, never real aggressor volume. */
export interface CaptureFutureStatus {
  id: number; symbol: string | null; expiry: string; primary: boolean; ticks: number; lastTickAt: number | null;
  lastPrice: number | null; bid: number | null; ask: number | null; volumeToday: number | null;
  /** Estimated CVD 09:15:00–10:14:59 and for the day, counted since this server process started capturing today. */
  cvdFirstHourPrevQuote: number; cvdFirstHourSameQuote: number; cvdDayPrevQuote: number; cvdDaySameQuote: number;
  /** Seconds of 09:15–10:15 (so far) without a tick. */
  firstHourMissingSec: number;
}
export interface CaptureStatus {
  enabled: true; phase: 'IDLE' | 'RUNNING' | 'DONE'; day: string | null; startedAt: number | null; ready: boolean;
  futures: CaptureFutureStatus[]; spot: number | null; vix: number | null; spotTicks: number; vixTicks: number;
  options: number; followedStrike: number | null; lastSnapshotAt: number | null; snapshots: number;
  diskFreePct: number | null; dropped: number; writerErrors: string[]; alerts: { at: number; key: string; message: string }[];
}
