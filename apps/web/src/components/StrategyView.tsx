import { useState } from 'react';
import type { InstrumentSummary, StrategyConfig } from '@flow/shared';
import { StrategyWorkbench } from './StrategyWorkbench';
import { BacktestPanel } from './BacktestPanel';
import { ForwardPanel } from './ForwardPanel';

export type SavedStrategy = { id: number; name: string; config: StrategyConfig };

/** Strategy tab: build/evaluate strategies (Stage 1) and backtest the selected saved one on Sahi history (Stage 2). */
export function StrategyView({ instrument, notify }: { instrument: InstrumentSummary; notify: (m: string, kind?: 'error' | 'info') => void }) {
  const [active, setActive] = useState<SavedStrategy | null>(null);
  return <>
    <StrategyWorkbench instrument={instrument} notify={notify} onActive={setActive} />
    <BacktestPanel strategy={active} notify={notify} />
    <ForwardPanel strategy={active} notify={notify} />
  </>;
}
