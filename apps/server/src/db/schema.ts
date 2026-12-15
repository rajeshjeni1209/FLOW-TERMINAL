import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const instruments = sqliteTable('instruments', {
  id: integer('id').primaryKey(),
  isin: text('isin'), symbol: text('symbol'), companyName: text('company_name'), series: text('series'),
  underlyingSymbol: text('underlying_symbol'), exchange: text('exchange'), segment: text('segment'),
  token: integer('token'), instrumentType: text('instrument_type'), optionType: text('option_type'),
  expiryDate: text('expiry_date'), strikePrice: integer('strike_price'), lotSize: integer('lot_size'),
  tickSize: integer('tick_size'), freezeQuantity: integer('freeze_quantity'), pricePrecision: integer('price_precision'),
  priceMultiplier: integer('price_multiplier'), importedAt: integer('imported_at').notNull()
});

export const ticks = sqliteTable('ticks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  instrumentId: integer('instrument_id').notNull(),
  exchangeSegment: integer('exchange_segment').notNull(), instrumentType: integer('instrument_type').notNull(),
  lastTradePricePaise: integer('last_trade_price_paise').notNull(), lastTradeTime: integer('last_trade_time'),
  receivedAt: integer('received_at').notNull()
});
