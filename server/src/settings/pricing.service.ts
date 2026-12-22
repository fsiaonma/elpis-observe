import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../db/database.service.js';

export interface ModelPrice {
  model: string;
  /** 每百万输入 Token 的价格 */
  inputPerMillion: number;
  /** 每百万输出 Token 的价格 */
  outputPerMillion: number;
  updatedAt: number;
}

export interface UsageRow {
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number;
}

/**
 * 成本只在「有用量 + 知道模型 + 配置了单价」时才能算出来。
 *  - complete：全部用量都已计价
 *  - partial ：部分用量无法计价，amount 只是已知部分的下限
 *  - unknown ：有用量，但都无法计价（amount 为 null，不当作 0）
 *  - no_usage：采集数据里没有 Token 用量
 */
export type CostStatus = 'complete' | 'partial' | 'unknown' | 'no_usage';

export interface CostResult {
  amount: number | null;
  status: CostStatus;
  pricedTokens: number;
  unpricedTokens: number;
  /** 是否有用量是按项目默认模型（而非采集到的模型）计价的 */
  assumedModel: boolean;
}

export class Pricer {
  constructor(
    private readonly prices: Map<string, ModelPrice>,
    private readonly defaultModel: string | null,
  ) {}

  effectiveModel(model: string | null): string | null {
    return model ?? this.defaultModel;
  }

  /** 单行用量的成本；无法计价时为 null。 */
  priceRow(row: UsageRow): number | null {
    const model = this.effectiveModel(row.model);
    const price = model ? this.prices.get(model) : undefined;
    if (!price) {
      return null;
    }
    // 缺拆分不按 0 免费；已记录的 0 仍可计价。
    if (row.inputTokens === null || row.outputTokens === null) {
      return row.totalTokens === 0 ? 0 : null;
    }
    if (row.totalTokens > 0 && row.inputTokens + row.outputTokens === 0) {
      return null;
    }
    return (
      (row.inputTokens * price.inputPerMillion + row.outputTokens * price.outputPerMillion) / 1_000_000
    );
  }

  cost(rows: UsageRow[]): CostResult {
    let amount = 0;
    let pricedTokens = 0;
    let unpricedTokens = 0;
    let assumedModel = false;
    let pricedRows = 0;
    for (const row of rows) {
      const c = this.priceRow(row);
      if (c === null) {
        unpricedTokens += row.totalTokens;
      } else {
        amount += c;
        pricedRows += 1;
        pricedTokens += row.totalTokens;
        if (row.model === null) {
          assumedModel = true;
        }
      }
    }
    const status: CostStatus =
      rows.length === 0
        ? 'no_usage'
        : pricedRows === 0
          ? 'unknown'
          : pricedRows < rows.length
            ? 'partial'
            : 'complete';
    return {
      amount: status === 'complete' || status === 'partial' ? amount : null,
      status,
      pricedTokens,
      unpricedTokens,
      assumedModel,
    };
  }
}

const CURRENCIES = ['USD', 'CNY'] as const;
export type Currency = (typeof CURRENCIES)[number];

@Injectable()
export class PricingService {
  constructor(private readonly database: DatabaseService) {}

  list(): ModelPrice[] {
    return (
      this.database.db
        .prepare(
          'SELECT model, input_per_million, output_per_million, updated_at FROM model_prices ORDER BY model',
        )
        .all() as { model: string; input_per_million: number; output_per_million: number; updated_at: number }[]
    ).map((r) => ({
      model: r.model,
      inputPerMillion: r.input_per_million,
      outputPerMillion: r.output_per_million,
      updatedAt: r.updated_at,
    }));
  }

  upsert(model: string, inputPerMillion: number, outputPerMillion: number): ModelPrice {
    const now = Date.now();
    this.database.db
      .prepare(
        `INSERT INTO model_prices (model, input_per_million, output_per_million, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(model) DO UPDATE SET
           input_per_million = excluded.input_per_million,
           output_per_million = excluded.output_per_million,
           updated_at = excluded.updated_at`,
      )
      .run(model, inputPerMillion, outputPerMillion, now);
    return { model, inputPerMillion, outputPerMillion, updatedAt: now };
  }

  remove(model: string): boolean {
    return this.database.db.prepare('DELETE FROM model_prices WHERE model = ?').run(model).changes > 0;
  }

  currency(): Currency {
    const row = this.database.db.prepare("SELECT value FROM settings WHERE key = 'currency'").get() as
      | { value: string }
      | undefined;
    return CURRENCIES.includes(row?.value as Currency) ? (row!.value as Currency) : 'USD';
  }

  setCurrency(currency: Currency): void {
    this.database.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES ('currency', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(currency);
  }

  pricer(defaultModel: string | null): Pricer {
    return new Pricer(new Map(this.list().map((p) => [p.model, p])), defaultModel);
  }
}
