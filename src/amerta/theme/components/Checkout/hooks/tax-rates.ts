/**
 * @module Checkout/Hooks/TaxRates
 * @description Pure state transitions for the tax-rate list.
 */

export interface TaxRate {
  id: string;
  name: string;
  rate: number;
  code: string;
}

/**
 * Validates the tax endpoint payload. A payload without a successful list is a failure and must not
 * be treated as "zero tax", because the caller has to distinguish it from a genuine empty result.
 */
export function parseTaxResponse(body: unknown): TaxRate[] {
  const response = body as { success?: boolean; data?: unknown } | null | undefined;
  if (!response?.success || !Array.isArray(response.data)) {
    throw new Error("Invalid tax rate response");
  }
  return response.data as TaxRate[];
}

/**
 * A successful response replaces the rates with the ones for the newly selected country.
 */
export function applyTaxRatesSuccess(rates: TaxRate[]): TaxRate[] {
  return rates;
}

/**
 * A failed response clears the rates: the order must show no tax instead of keeping the previous
 * country's rates.
 */
export function applyTaxRatesFailure(): TaxRate[] {
  return [];
}
