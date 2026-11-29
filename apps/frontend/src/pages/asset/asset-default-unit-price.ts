import { canonicalCurrencyCode, getQuoteUnitCurrency } from "@wealthfolio/ui/lib/currencies";

/**
 * Fallback / par unit price metadata, mirroring the Rust resolver in
 * `crates/core/src/assets/assets_model.rs`.
 *
 * Stored under `metadata.defaultUnitPrice` as a positive number. Used when no
 * explicit quote exists on or before a valuation date and as a fallback unit
 * cost for holdings snapshots with unknown cost basis. Explicit quotes and
 * explicit cost basis always take precedence.
 */

export const DEFAULT_UNIT_PRICE_KEY = "defaultUnitPrice";
export const CASH_EQUIVALENT_DEFAULT_UNIT_PRICE = 1;
/** Mirrors `wealthfolio_portfolio_engine::model::MAX_MAGNITUDE` (10^20). */
export const MAX_DEFAULT_UNIT_PRICE = 1e20;

/**
 * Base-10 exponents of supported quote-unit currencies relative to their major
 * currency, mirroring `crates/core/src/fx/currency.rs`.
 */
const QUOTE_UNIT_EXPONENTS: Record<string, number> = {
  GBp: -2,
  GBX: -2,
  ILA: -2,
  USX: -2,
  ZAc: -2,
  KWF: -3,
};

type Metadata = Record<string, unknown>;

function asObject(value: unknown): Metadata | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Metadata;
}

const DECIMAL_STRING_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function toPositiveNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 && value <= MAX_DEFAULT_UNIT_PRICE ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!DECIMAL_STRING_RE.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 && parsed <= MAX_DEFAULT_UNIT_PRICE
      ? parsed
      : null;
  }
  return null;
}

function scaleDecimalByPow10(value: number, expDelta: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  if (expDelta === 0) {
    return value <= MAX_DEFAULT_UNIT_PRICE ? value : null;
  }
  const [mantissa, rawExp] = value.toExponential().split("e");
  const nextExp = Number(rawExp) + expDelta;
  const scaled = Number(`${mantissa}e${nextExp}`);
  return Number.isFinite(scaled) && scaled > 0 && scaled <= MAX_DEFAULT_UNIT_PRICE ? scaled : null;
}

export type DefaultUnitPriceCurrencyChangeResult =
  | { status: "unchanged" }
  | { status: "converted"; value: number }
  | { status: "needsConfirmation" };

/**
 * Resolves how an existing `defaultUnitPrice` should respond when an asset's
 * `quoteCcy` changes:
 * - Equivalent subunit <-> major changes (e.g. `GBp` <-> `GBP`, `KWF` <-> `KWD`)
 *   rescale cleanly by the exact power of 10.
 * - Identical units or equivalent aliases (e.g. `GBp` <-> `GBX`) stay unchanged.
 * - Cross-currency changes (e.g. `USD` -> `EUR`) or out-of-range conversions
 *   require explicit user confirmation before saving.
 */
export function resolveDefaultUnitPriceCurrencyChange(
  price: number | null | undefined,
  fromCurrency: string | null | undefined,
  toCurrency: string | null | undefined,
): DefaultUnitPriceCurrencyChangeResult {
  if (price == null || !Number.isFinite(price) || price <= 0) {
    return { status: "unchanged" };
  }
  const from = canonicalCurrencyCode(fromCurrency ?? "");
  const to = canonicalCurrencyCode(toCurrency ?? "");
  if (!from || !to || from === to) {
    return { status: "unchanged" };
  }

  const fromUnit = getQuoteUnitCurrency(from);
  const toUnit = getQuoteUnitCurrency(to);
  const fromMajor = fromUnit?.major ?? from;
  const toMajor = toUnit?.major ?? to;
  if (fromMajor !== toMajor) {
    return { status: "needsConfirmation" };
  }

  const fromExp = fromUnit ? (QUOTE_UNIT_EXPONENTS[fromUnit.value] ?? 0) : 0;
  const toExp = toUnit ? (QUOTE_UNIT_EXPONENTS[toUnit.value] ?? 0) : 0;
  const expDelta = fromExp - toExp;
  if (expDelta === 0) {
    return { status: "unchanged" };
  }

  const converted = scaleDecimalByPow10(price, expDelta);
  if (converted == null) {
    return { status: "needsConfirmation" };
  }
  return { status: "converted", value: converted };
}

/**
 * The positive fallback unit price explicitly stored on the asset within the
 * engine-representable valuation range, or null when unset or invalid.
 */
export function explicitDefaultUnitPrice(metadata: unknown): number | null {
  const meta = asObject(metadata);
  if (!meta) return null;
  return toPositiveNumber(meta[DEFAULT_UNIT_PRICE_KEY]);
}

/**
 * Returns metadata with `defaultUnitPrice` applied or cleared, without
 * mutating the input.
 */
export function applyDefaultUnitPrice(
  metadata: Metadata,
  price: number | null | undefined,
): Metadata {
  const next: Metadata = { ...metadata };
  if (price != null && Number.isFinite(price) && price > 0 && price <= MAX_DEFAULT_UNIT_PRICE) {
    next[DEFAULT_UNIT_PRICE_KEY] = price;
  } else {
    delete next[DEFAULT_UNIT_PRICE_KEY];
  }
  return next;
}
