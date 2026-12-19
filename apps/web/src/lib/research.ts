/*
 * Every research test run in this project so far, in plain words, for the "Test Results" page.
 * Source of truth for the numbers: DEVELOPMENT_STATUS.md (research entries 2026-12-15 → 2026-12-19). Static text:
 * update both together when a new test is run. Nothing here is live data.
 */

export type Verdict = 'WORKS' | 'WEAK' | 'FAILED' | 'VOID';

export interface ResearchTest {
  date: string;
  title: string;
  verdict: Verdict;
  /** One line in Tanglish — the user's own words. */
  simple: string;
  /** What exactly was tested. */
  what: string;
  /** Key numbers. */
  result: string[];
  /** Why the verdict / what it means. */
  meaning: string;
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  WORKS: 'Works in backtest',
  WEAK: 'Weak / not proven',
  FAILED: 'Failed',
  VOID: 'Void / not reproduced'
};

export const GLOSSARY: { term: string; plain: string }[] = [
  { term: 'Profit factor (PF)', plain: 'Total profit ÷ total loss. 1.0 = break-even. Above 1.3 is the project\'s LIVE gate. Below 1 = loses money.' },
  { term: 'Win rate', plain: 'How many trades made money. A high win rate alone means nothing if the losses are bigger than the wins.' },
  { term: 'Expectancy', plain: 'Average rupees per trade after charges. Positive = the rule makes money on average.' },
  { term: 'Max drawdown (DD)', plain: 'The biggest fall from a peak in the running profit. How much pain you must be able to sit through.' },
  { term: 'Design / check / unseen data', plain: 'A rule is chosen on one period (design) and then judged once on data it has never seen. Only the unseen result counts.' },
  { term: 'Costs', plain: 'Every test pays brokerage, taxes and exchange charges per order plus slippage (0.5 % per option fill). Many ideas look good before costs and lose after.' },
  { term: 'No look-ahead', plain: 'A decision only uses candles that had already closed; the fill is at the next minute\'s open. Breaking this makes results look far better than reality.' },
  { term: 'Selection bias', plain: 'When thousands of ideas are tried, a few look good by luck. The more configs tried, the more the "best" one is just luck.' }
];

/** The headline story, top of the page. */
export const BIG_PICTURE: { label: string; value: string; note: string; tone: 'up' | 'down' | 'warn' }[] = [
  { label: 'Option BUYING setups tested', value: '~20,000+', note: 'None holds a positive edge on unseen data after costs.', tone: 'down' },
  { label: 'Every chart signal traded', value: 'PF 0.67', note: '23,703 trades, ₹ −33.2 lakh in 5 years. Overtrading loses.', tone: 'down' },
  { label: 'Expiry-day short straddle', value: 'PF 1.68 – 1.87', note: 'NIFTY + SENSEX, every year above 1. Now in PAPER.', tone: 'up' },
  { label: 'Same with ±8 wings (hedged)', value: 'PF 1.42 – 1.56', note: 'Less profit, capped gap risk, lower margin. PAPER default.', tone: 'up' },
  { label: 'Your own record (Sep–Dec 2026)', value: '₹ −76.8k', note: '1–2 trade days were green; 13+ trade days lost ₹ 41.8k.', tone: 'warn' }
];

export const TESTS: ResearchTest[] = [
  {
    date: '2026-12-15', title: 'Intraday index strategies on futures (EMA, breakout, VWAP)', verdict: 'FAILED',
    simple: '512 combination try pannom — oru setup-um charges-ku apparam profit kudukkala.',
    what: 'PRICE family (EMA stack, breakout, EMA cross; 5m/15m; long/short; several stops/targets) and VOLUME family (VWAP/volume) on SENSEX, then a NIFTY cross-check. 1 lot of the index future, futures charges.',
    result: ['PRICE: 0 of 256 passed (best: 5m breakdown short, PF 1.08 in design, PF 1.01 on 2026).', 'VOLUME: 0 of 256 passed (best had only 18 trades).', 'Gross profit was positive in many runs, but charges of ₹50–80k ate all of it.'],
    meaning: 'Simple intraday index rules have no edge after realistic costs.'
  },
  {
    date: '2026-12-15', title: 'Hammer + index-vs-premium divergence + premium volume', verdict: 'FAILED',
    simple: 'Fresh low-la hammer vandha CE vaangradhu — costs-ku munnaadiye loss.',
    what: 'Your spec: hammer → CE, shooting star → PE, on 5m, with divergence and option-premium volume build-up. Premium history was too short, so the index part was tested alone (2024-09 → 2026-12).',
    result: ['SENSEX hammer 468 trades, win 27.8 %, PF 0.45.', 'NIFTY hammer 472 trades, PF 0.51. Shooting stars PF 0.72–0.77.'],
    meaning: 'A hammer at a fresh low on 5m index candles is a losing long signal even before costs.'
  },
  {
    date: '2026-12-15', title: 'Higher-low hammer / lower-high star with big targets (1:1 … 1:12)', verdict: 'FAILED',
    simple: 'Periya target vecha win rate vizhundhudum; 72 config-la onnu kooda profit illa.',
    what: 'From your SENSEX 2m chart: higher-low hammer for CE, lower-high star for PE, entry on a close beyond the candle, targets 1:1 to 1:12, breakeven/trailing options.',
    result: ['72 configs, 0 profitable after costs. Win rate falls as the target grows (1:1 ≈ 43 %, 1:3 ≈ 32 %, 1:12 ≈ 16–29 %).', 'Before costs only: lower-high star SHORT at 1:3 was PF 1.22–1.31 on both indices, including unseen 2026 — but futures costs (~₹490 + slippage per trade) erase it.'],
    meaning: 'There is a small gross edge on the short side, too small to survive charges.'
  },
  {
    date: '2026-12-15', title: 'Auto-trading strategy v1 (Nifty 50 stocks, order block + trend + breadth)', verdict: 'FAILED',
    simple: '399 naal-la 2–3 trade dhaan vandhudhu — rule romba strict.',
    what: 'Order block + 15m trend + sweep/break of structure + breadth + volume on 49 Nifty 50 stocks, with the real risk engine and sizing.',
    result: ['2–3 trades in 399 sessions for every grid point.', '552 of 664 signals were skipped because reward:risk after charges was below 2.', 'The unseen 30 % was never used.'],
    meaning: 'Cannot reach the 100-trade LIVE gate with this rule set.'
  },
  {
    date: '2026-12-15', title: 'Daily index strategies + RSI(2) dip-buy', verdict: 'WEAK',
    simple: 'Index-la RSI(2) dip-buy konjam profit, aana CE vaangi panna loss.',
    what: '34 pre-registered configs (ORB, gap fade, first-hour momentum, SMA trend, RSI(2), Donchian, overnight) on NIFTY 2016–2023, tested once on 2023–2026 and SENSEX; extra unseen NSE data from 2012.',
    result: ['All intraday families lose (PF 0.65–0.81).', 'RSI(2) < 10 above SMA 200: NIFTY PF 1.18, BANKNIFTY 1.28, FINNIFTY 1.77 on unseen data — positive, but below the 1.3 gate on NIFTY/BANKNIFTY.', 'Same signals as ATM CE buying: 201 trades, PF 0.87, ₹ −1.27 L. Weekday filter (Tue–Thu): still PF 0.86.'],
    meaning: 'The index edge does not survive in option premiums (high IV after a dip + theta).'
  },
  {
    date: '2026-12-16', title: 'Intraday option-buying momentum (09:30–10:30)', verdict: 'FAILED',
    simple: 'Kaalai momentum-la CE/PE vaangradhu — break-even, sample-um chinnadhu.',
    what: 'Index 5m close beyond the previous 3 candles → ATM CE/PE, +30 % / −15 %, max 30 min, on ~24 sessions of real Sahi premiums.',
    result: ['51 trades, win 49 %, PF 1.00 (₹ +75).', 'Whole day: 260 trades, PF 0.62.'],
    meaning: 'No edge; far too little data to say more.'
  },
  {
    date: '2026-12-16', title: 'Morning setup search (OI flat + PCR up)', verdict: 'VOID',
    simple: 'Mudhalla nalla result vandhudhu — aana adhu oru look-ahead bug. Fix pannadhum loss.',
    what: 'Data-driven search over ~8,000 morning setups (OI change, PCR change, momentum) with SL/target pairs, design → validation → final test.',
    result: ['First reported 2026 PF 1.24 — VOID: the 09:16 baseline used one minute of the future.', 'After the fix: 2021–24 PF 0.77, post-SEBI design PF 0.74, 2026 PF 0.64, new Sahi period PF 0.63.'],
    meaning: 'It loses everywhere. A reminder of why no-look-ahead checks matter.'
  },
  {
    date: '2026-12-16', title: 'Trend-day research (ride the big move, win > 60 %)', verdict: 'FAILED',
    simple: 'Trend day-ah munnaadiye kandupidikka mudiyala; unseen data-la loss.',
    what: '~11,000 setups to detect trend days early and ride them with partial booking.',
    result: ['Best design setup PF 2.02 → check PF 0.83 → 2026 PF 0.48.', 'Gap-and-go: 2026 win 65.8 % but PF 0.95 (avg win +22 %, avg loss −44 %).'],
    meaning: 'Holding on real trend days pays, but detecting them in advance only works ~27 % of the time.'
  },
  {
    date: '2026-12-16', title: 'Expiry afternoon breakout & IV-vs-realised-vol filter', verdict: 'FAILED',
    simple: 'Rendu idea-vum design-la nalla, unseen-la loss.',
    what: '(1) Expiry-day breakout from 13:00, −30 % / +100 %. (2) Buy only when ATM IV ÷ 10-day realised vol < 1.1.',
    result: ['(1) design PF 1.76 → check 0.51, final 0.51.', '(2) design PF 1.87 → final PF 0.76.'],
    meaning: 'Both were luck in the design period.'
  },
  {
    date: '2026-12-16', title: 'Support / resistance breakout & rejection (≤ 2 trades/day, 09:30–11:00)', verdict: 'FAILED',
    simple: 'S/R-la breakout/rejection trade — 2025, 2026 rendulayum loss.',
    what: 'Levels known at the open (PDH/PDL, opening range, pivots, round numbers), breakout or rejection on 5m → ATM CE/PE, 32 combos.',
    result: ['Best design (rejection at PDH/PDL): PF 1.11.', 'Check 2025 H2: PF 0.67 (₹ −79k at 2 lots); 2026: PF 0.79 (₹ −82k).'],
    meaning: 'S/R levels alone are not a tradable edge.'
  },
  {
    date: '2026-12-16', title: 'S/R zones — do they hold more than random lines?', verdict: 'FAILED',
    simple: 'Nammaloda S/R zones random line-ai vida adhigamaa hold aagala.',
    what: 'Swing-based zones vs random levels of the same width at the same distance, 547 days.',
    result: ['Zones held SENSEX 66.6 % / NIFTY 68.0 %; random levels 67.7 % / 68.7 %.', 'PDH/PDL 55 %, pivots 60–64 %.'],
    meaning: 'Zones are useful context on the chart, not an edge by themselves.'
  },
  {
    date: '2026-12-16', title: 'Intraday iron fly (sell ATM, buy wings) on normal and expiry days', verdict: 'WEAK',
    simple: 'Normal naal-la option sell panna loss; expiry naal-la mattum konjam hope.',
    what: 'Sell ATM CE+PE, buy ±2/±4 wings at 09:30/10:00/11:00, TP 50 % or hold, exit 15:15. Then again with real expiry days.',
    result: ['Normal days lose in every config (e.g. NIFTY 10:00 ±2: PF 0.05) — intraday decay ≈ 0, costs decide.', 'Real expiry days: NIFTY every config PF < 1; SENSEX only 1 of 24 configs > 1 (2026 PF 1.05).'],
    meaning: 'This pointed to "expiry day + stops", which became the straddle below.'
  },
  {
    date: '2026-12-17', title: 'Pattern success (level events, doji reversal) — index points', verdict: 'FAILED',
    simple: 'Chart signals 1:1-la 40–46 % dhaan jeyikkudhu — edge illa.',
    what: 'Every breakout/rejection event and your doji-reversal pattern, in index points, no costs.',
    result: ['Level events: 1:1 win 40–46 %, 1:2 win 18–33 % (break-even 33 %).', 'Doji pattern: 41–47 % at 1:1; only SELL 09:30–11:00 at 1:2 slightly above break-even, not significant.'],
    meaning: 'No edge even before costs.'
  },
  {
    date: '2026-12-17', title: 'Doji reversal on real option premiums', verdict: 'FAILED',
    simple: 'Premium-la panna ellaa variant-um loss.',
    what: 'SELL pattern → ATM PE, BUY pattern → ATM CE, 5 years of 1-minute premiums, max 2/day.',
    result: ['SENSEX PE 09:30–11 1:2: PF 0.56 (₹ −37,977).', 'All-day PF 0.59–0.82; best NIFTY CE PF 1.00.'],
    meaning: 'The small index-point hint does not survive premiums and costs.'
  },
  {
    date: '2026-12-17', title: 'Wick rejection (pin bar) at S/R + confirmation candle', verdict: 'WEAK',
    simple: 'Pin + confirmation konjam profit, aana pazhaya data-la loss. Ippo Auto Paper-la odudhu.',
    what: 'Pin bar into a zone/PDH/PDL (wick ≥ 50 %), optional confirmation candle, CE at support / PE at resistance, 09:30–11:00.',
    result: ['Pin only: PF 0.53–0.88 (loses).', 'Pin + confirmation: 95 trades in 5 years, PF 1.09–1.26 overall — but 2021–24 loses (PF 0.67–0.79), only 2024-10 onward wins.', 'Gate check: 87 trades, no unseen data left → LIVE locked.'],
    meaning: 'Not robust; small sample. It runs in Auto Paper as a forward test only.'
  },
  {
    date: '2026-12-17', title: 'Pin bar → enter on the retest', verdict: 'FAILED',
    simple: 'Retest-ku wait panna R romba chinnadhaagi charges saappidudhu.',
    what: 'After the pin (or pin + confirmation), wait for price to come back to the pin body / half wick.',
    result: ['Pin → retest: PF 0.23–0.89.', 'Pin + confirm → retest: PF 1.42–2.38 but on 24–41 trades in 5 years, weaker on older data.'],
    meaning: 'Samples too small; no robust edge.'
  },
  {
    date: '2026-12-17', title: 'Every chart signal traded (no daily limit)', verdict: 'FAILED',
    simple: 'Vandha ellaa signal-um trade panna 5 varushathula ₹33 lakh loss.',
    what: 'All 55,757 breakout/rejection signals on the chart levels, one position at a time, 1R / 2R / next level.',
    result: ['23,703 trades at 1R (11/day): win 45 %, PF 0.67, ₹ −33.2 lakh.', '2R PF 0.75; 09:30–11:00 only PF 0.72–0.81.'],
    meaning: 'Trading every signal is strongly negative — the same pattern as overtrading days.'
  },
  {
    date: '2026-12-18', title: 'Your manual SENSEX rule (₹300 strike, pin at S/R, SL 20 / TG 100)', verdict: 'FAILED',
    simple: 'Unga rule-ah mechanical-aa test pannom — 20-point SL 80 % time hit aagudhu.',
    what: 'SENSEX strike with premium ≈ ₹300, pin bar at support/resistance, no confirmation, SL 20 / target 100 premium points, 2 lots, 2023 → 2026-11.',
    result: ['09:30–11:00, max 2/day: 109 trades, win 20 %, PF 0.78, ₹ −23,826.', 'Full day: 363 trades, PF 0.73. Other targets/NIFTY: PF 0.45–0.74.'],
    meaning: 'As a fixed rule it loses; your discretion (what you skip) may be the real edge.'
  },
  {
    date: '2026-12-18', title: 'Same rule at STRONG S/R only', verdict: 'WEAK',
    simple: 'Strong zone (≥ 8)-la mattum panna PF 1.38 — aana 36 trade dhaan, 2025-la loss.',
    what: '9 filters fixed before the run: PDH/PDL, zone strength ≥ 5 / 8 / 10, daily swing, flip, confluence.',
    result: ['Strength ≥ 8: 36 trades, win 33 %, PF 1.38, ₹ +10,862 — 2024 PF 2.36, 2025 PF 0.56, 2026 PF 3.24.', 'Others PF 0.81–1.18.'],
    meaning: 'Best of 9 filters on a small sample; loses in its biggest year. Paper only.'
  },
  {
    date: '2026-12-18', title: 'Short straddle on NORMAL (non-expiry) days', verdict: 'FAILED',
    simple: 'Expiry illadha naal-la straddle sell panna loss.',
    what: '09:20 ATM short straddle, per-leg stop 30 % / 50 %, exit 15:15, with and without ±5 wings.',
    result: ['Every variant PF 0.70–0.89; with wings PF 0.80–0.87.'],
    meaning: 'Intraday time decay on normal days is too small to beat stops and costs.'
  },
  {
    date: '2026-12-19', title: 'Expiry-day short straddle (unhedged, 30 % stop per leg)', verdict: 'WORKS',
    simple: 'Expiry naal 09:20-ku ATM CE + PE sell, 30 % stop — rendu index-layum ovvoru varushamum profit.',
    what: 'On expiry day sell ATM CE + PE at 09:20, buy back a leg when it rises 30 %, close the rest at 15:15. 1 lot per leg, next-minute fills ± 0.5 %, charges. Re-run on 2026-12-19 reproduced the 12-18 study.',
    result: ['NIFTY: 260 expiry days, win 67 %, PF 1.68, ₹ +1.66 L (₹639/trade), max DD ₹12.9k, every year PF > 1 (1.41–4.42).', 'SENSEX: 175 expiry days, win 68 %, PF 1.87, ₹921/trade, ₹ +1.61 L, max DD ₹18.0k, every year PF > 1 (1.40–2.58).', 'Worst day ≈ ₹ −7.5k to −7.9k per lot.'],
    meaning: 'The first setup positive in every year on both indices. All data has now been seen, so PAPER is the real test.'
  },
  {
    date: '2026-12-18', title: 'Overnight hedged strangle into expiry', verdict: 'VOID',
    simple: 'Mudhal run-la nalla irundhudhu, re-run-la vara-la — nambakoodaadhu.',
    what: 'Sell ±3 OTM, buy ±7 wings at 15:10 the day before expiry; exit 10:00 or 15:15 on expiry.',
    result: ['12-18 run: NIFTY PF 1.35, SENSEX 1.19.', '12-19 re-run: NIFTY PF 1.10, SENSEX 0.90 (even with zero slippage NIFTY 1.13 / SENSEX 0.95).'],
    meaning: 'Not reproduced; the old script is lost. Do not rely on the first numbers.'
  },
  {
    date: '2026-12-19', title: 'Hedged expiry straddle grid (wings ±5 / ±8 / ±10 / cheap)', verdict: 'WORKS',
    simple: '±8 wing + leg stop aana wing-ai vithudradhu best — profit kammi, aana risk capped.',
    what: 'Same straddle plus a bought OTM CE above and PE below. 4 wing distances × keep the wing or sell it when its side stops. 8 configs per index fixed before the run.',
    result: ['Selling the wing with its leg\'s stop beat keeping it in all 16 pairs (keeping: SENSEX ±5 worst day ₹ −17.2k).', 'SENSEX ±8 sell: PF 1.56, ₹ +95.5k, ₹546/trade (unhedged ₹921), DD ₹18.4k, every year > 1.', 'NIFTY ±8 sell: PF 1.42, ₹ +1.06 L, ₹408/trade (unhedged ₹638), DD ₹15.4k, every year > 1.'],
    meaning: 'Wings cost ~40 % of the edge. They pay in a gap through the stop (not visible in minute data) and in margin.'
  }
];

export const OWN_RECORD = {
  title: 'Your own Sahi F&O record, 21 Sep – 11 Dec 2026 (analysed 2026-12-16)',
  simple: '1–2 trade adicha naal profit; adhigamaa trade panna naal ellaam loss.',
  facts: [
    '275 option trades over 50 days: gross ₹ −40.8k, charges ₹ 36.0k, net ₹ −76.8k, win 38.5 %.',
    'Days with 1–2 trades: net ₹ +4.9k, 60 % of them green.',
    '3 days with 13+ trades: ₹ −41.8k. Trades above 10 lots: ₹ −54.9k.',
    'What-if: stopping after 1 trade a day → ₹ −1.4k instead of ₹ −76.8k.',
    'Replay practice 18-12-2026: 3 SENSEX CE trades, net ₹ +13,608 — trade 3 broke the 2-per-day rule (won on a trend day).'
  ]
};

export const STRADDLE_YEARS: { year: string; nifty: string; sensex: string; niftyHedged: string; sensexHedged: string }[] = [
  { year: '2021', nifty: '4.42', sensex: '—', niftyHedged: '3.88', sensexHedged: '—' },
  { year: '2022', nifty: '1.66', sensex: '—', niftyHedged: '1.40', sensexHedged: '—' },
  { year: '2023', nifty: '1.42', sensex: '2.14', niftyHedged: '1.18', sensexHedged: '1.84' },
  { year: '2024', nifty: '2.20', sensex: '2.58', niftyHedged: '1.95', sensexHedged: '2.19' },
  { year: '2025', nifty: '1.41', sensex: '1.40', niftyHedged: '1.14', sensexHedged: '1.11' },
  { year: '2026', nifty: '1.54', sensex: '1.61', niftyHedged: '1.31', sensexHedged: '1.36' }
];

export const METHOD = [
  'Data: real Sahi candles, NSE/BSE end-of-day files and a validated 1-minute NIFTY/SENSEX options dataset (2021-11 → 2026-11, nearest weekly ATM ± 10 strikes).',
  'Decisions only on closed candles; fills at the next minute\'s open; 0.5 % slippage against us on every option fill.',
  'Brokerage, taxes and exchange charges on every order (option charge preset).',
  'Lot sizes from today\'s scrip master (SENSEX 20, NIFTY 65); historical lots differed.',
  'Expiry days in the option-selling studies are ESTIMATED from the contract roll (the paper engine uses real scrip-master dates).',
  'Minute data has open/close only: stops are checked on minute closes, spikes inside a minute are not seen.',
  'Margin is not modelled anywhere — all margin figures are rough estimates (UNVERIFIED); check the broker\'s calculator.'
];

export const NEXT_STEPS = [
  'Expiry straddle in PAPER (now with ±8 wings): NIFTY 2026-12-22, SENSEX 2026-12-24 are the next expiries. The screen also shows what the same days made without wings.',
  'LIVE stays locked until every gate passes: ≥ 100 unseen trades, positive expectancy after charges, PF ≥ 1.3, drawdown < 15 %, 30 trading days of PAPER, plus LIVE_TRADING=true, a daily typed confirmation, a static IP and an order-scoped token.',
  'Keep the 2-trades-a-day discipline in manual trading — the data says it is the single biggest difference.'
];
