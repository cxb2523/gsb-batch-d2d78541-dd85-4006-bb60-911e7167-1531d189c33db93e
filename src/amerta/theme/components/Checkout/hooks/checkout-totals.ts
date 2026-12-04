/**
 * @module Checkout/Hooks/CheckoutTotals
 * @description Pure recalculation of the order summary from the currently applicable delivery method
 * and tax rates. Keeping it dependency-free makes the pricing rules easy to test.
 */

export interface DeliveryMethodPricing {
  id: string;
  cost: number;
  freeThreshold?: number | null;
  taxable?: boolean | null;
  taxRate?: number | null;
}

export interface TaxRatePricing {
  rate?: number | null;
}

export interface CheckoutTotalsInput {
  subtotal: number;
  discount: number;
  /** Free delivery granted by a cart rule/offer. */
  cartFreeDelivery?: boolean | null;
  selectedDeliveryMethod?: DeliveryMethodPricing | null;
  taxRates: ReadonlyArray<TaxRatePricing>;
}

export interface CheckoutTotals {
  qualifiesForFree: boolean;
  shippingCost: number;
  shippingTax: number;
  orderTaxRate: number;
  orderTaxPercentage: number;
  tax: number;
  totalTax: number;
  total: number;
}

/**
 * Recomputes shipping, tax and total. Existing rules are preserved:
 * - a cart offer grants free delivery;
 * - reaching the selected method's free threshold grants free delivery;
 * - only taxable methods add tax on shipping, at the method tax rate;
 * - product tax uses the summed rates for the selected country.
 */
export function calculateCheckoutTotals({ subtotal, discount, cartFreeDelivery, selectedDeliveryMethod, taxRates }: CheckoutTotalsInput): CheckoutTotals {
  // Free when an offer (cart rule) gives free delivery, or the order reaches the method's free threshold
  const qualifiesForFree = !!cartFreeDelivery || (!!selectedDeliveryMethod?.freeThreshold && subtotal >= selectedDeliveryMethod.freeThreshold);
  const shippingCost = qualifiesForFree ? 0 : selectedDeliveryMethod?.cost || 0;

  const shippingTax = selectedDeliveryMethod?.taxable ? shippingCost * ((selectedDeliveryMethod.taxRate || 0) / 100) : 0;

  const orderTaxRate = taxRates.length > 0 ? taxRates.reduce((sum, rate) => sum + (rate.rate || 0), 0) / 100 : 0;
  const orderTaxPercentage = orderTaxRate * 100;

  const tax = (subtotal - discount) * orderTaxRate;
  const totalTax = tax + shippingTax;
  const total = subtotal - discount + shippingCost + totalTax;

  return {
    qualifiesForFree,
    shippingCost,
    shippingTax,
    orderTaxRate,
    orderTaxPercentage,
    tax,
    totalTax,
    total,
  };
}
