CREATE TABLE IF NOT EXISTS `instruments` (
 `id` integer PRIMARY KEY NOT NULL,
 `isin` text, `symbol` text, `company_name` text, `series` text, `underlying_symbol` text,
 `exchange` text, `segment` text, `token` integer, `instrument_type` text, `option_type` text,
 `expiry_date` text, `strike_price` integer, `lot_size` integer, `tick_size` integer,
 `freeze_quantity` integer, `price_precision` integer, `price_multiplier` integer,
 `imported_at` integer NOT NULL
);
CREATE TABLE IF NOT EXISTS `ticks` (
 `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
 `instrument_id` integer NOT NULL,
 `exchange_segment` integer NOT NULL,
 `instrument_type` integer NOT NULL,
 `last_trade_price_paise` integer NOT NULL,
 `last_trade_time` integer,
 `received_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `idx_ticks_instrument_received` ON `ticks` (`instrument_id`,`received_at`);
CREATE TABLE IF NOT EXISTS `candles` (
 `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
 `instrument_id` integer NOT NULL,
 `size` text NOT NULL,
 `timestamp` integer NOT NULL,
 `open` integer NOT NULL,
 `high` integer NOT NULL,
 `low` integer NOT NULL,
 `close` integer NOT NULL,
 `volume` integer NOT NULL,
 `open_interest` integer,
 `received_at` integer NOT NULL,
 UNIQUE(`instrument_id`,`size`,`timestamp`)
);
CREATE INDEX IF NOT EXISTS `idx_candles_lookup` ON `candles` (`instrument_id`,`size`,`timestamp`);
CREATE TABLE IF NOT EXISTS `option_snapshots` (
 `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
 `underlying_id` integer NOT NULL,
 `expiry` text NOT NULL,
 `payload` text NOT NULL,
 `received_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `idx_option_snapshots_lookup` ON `option_snapshots` (`underlying_id`,`expiry`,`received_at`);
CREATE TABLE IF NOT EXISTS `watchlists` (
 `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
 `name` text NOT NULL UNIQUE,
 `created_at` integer NOT NULL
);
CREATE TABLE IF NOT EXISTS `watchlist_items` (
 `watchlist_id` integer NOT NULL,
 `instrument_id` integer NOT NULL,
 `added_at` integer NOT NULL,
 PRIMARY KEY(`watchlist_id`,`instrument_id`),
 FOREIGN KEY(`watchlist_id`) REFERENCES `watchlists`(`id`) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS `analytics_signals` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,`instrument_id` integer NOT NULL,`direction` text NOT NULL,`score` integer NOT NULL,`reasons` text NOT NULL,`invalidation` text,`computed_at` integer NOT NULL);
CREATE TABLE IF NOT EXISTS `alerts` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,`instrument_id` integer NOT NULL,`condition_json` text NOT NULL,`enabled` integer NOT NULL DEFAULT 1,`created_at` integer NOT NULL);
CREATE TABLE IF NOT EXISTS `paper_accounts` (`id` integer PRIMARY KEY CHECK(id=1),`cash_paise` integer NOT NULL,`starting_cash_paise` integer NOT NULL);
CREATE TABLE IF NOT EXISTS `paper_positions` (`instrument_id` integer PRIMARY KEY,`quantity` integer NOT NULL,`average_price_paise` integer NOT NULL,`updated_at` integer NOT NULL);
CREATE TABLE IF NOT EXISTS `paper_orders` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,`instrument_id` integer NOT NULL,`side` text NOT NULL,`quantity` integer NOT NULL,`price_paise` integer NOT NULL,`status` text NOT NULL,`created_at` integer NOT NULL);
CREATE TABLE IF NOT EXISTS `journal_entries` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,`instrument_id` integer NOT NULL,`thesis` text NOT NULL,`action` text NOT NULL,`created_at` integer NOT NULL);
CREATE TABLE IF NOT EXISTS `backtest_runs` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,`instrument_id` integer NOT NULL,`size` text NOT NULL,`parameters_json` text NOT NULL,`result_json` text NOT NULL,`created_at` integer NOT NULL);
