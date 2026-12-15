import type { CandleSize, InstrumentSummary, MarketQuote, OptionChain, StreamMode } from '@flow/shared';

export interface InstrumentProvider {
  importScripMaster(): Promise<number>;
  search(query: string, limit?: number): Promise<InstrumentSummary[]>;
  getById(id: number): Promise<InstrumentSummary | undefined>;
}

export interface MarketDataProvider {
  startSubscriptions(ids: number[], mode?: StreamMode): Promise<void>;
  changeMode(ids: number[], mode: StreamMode): Promise<void>;
  stop(): void;
  status(): { connected: boolean; authenticated: boolean; subscribedInstrumentIds: number[]; lastError: string | null };
}

export interface OptionChainProvider {
  getExpiries(underlyingId: number): Promise<string[]>;
  getOptionChain(underlyingId: number, expiry?: string): Promise<OptionChain>;
}

export interface HistoricalDataProvider {
  getCandles(instrumentId: number, size: CandleSize, from: number, to: number, includePartial?: boolean, includeOi?: boolean): Promise<{ instrumentId: number; size: string; candles: unknown[]; hasMore: boolean }>;
}

export interface MarketDepthProvider {
  getQuotes(instrumentIds: number[]): Promise<Record<string, MarketQuote>>;
}
