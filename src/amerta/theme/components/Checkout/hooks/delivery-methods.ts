/**
 * @module Checkout/Hooks/DeliveryMethods
 * @description Pure state transitions for the delivery-method list and the city options.
 * They mirror exactly what the checkout hook applies to a (non-stale) response.
 */

export interface SelectableDeliveryMethod {
  id: string;
}

export interface DeliveryMethodsState {
  deliveryMethods: any[];
  deliveryMethodId: string;
}

export interface CountryLike {
  id: string;
  citiesType?: "all" | "specific";
  cities?: ReadonlyArray<{ city: string; code?: string; active?: boolean }>;
}

/**
 * Validates the shipping endpoint payload. Anything that is not a successful list is a failure:
 * it must never be treated as an empty-but-valid result, otherwise the previous list would linger.
 */
export function parseShippingResponse(body: unknown): any[] {
  const response = body as { success?: boolean; data?: unknown } | null | undefined;
  if (!response?.success || !Array.isArray(response.data)) {
    throw new Error("Invalid shipping response");
  }
  return response.data;
}

/**
 * Keeps the user's selection when the refreshed list still contains it; otherwise selects the first
 * item of the new list. An empty list has nothing to select, so the selection is cleared.
 */
export function resolveDeliveryMethodSelection(currentId: string | null | undefined, methods: ReadonlyArray<SelectableDeliveryMethod>): string {
  if (methods.length === 0) return "";
  if (currentId && methods.some((method) => method.id === currentId)) return currentId;
  return methods[0]?.id || "";
}

/**
 * Applies a successful delivery-method response: replaces the list, then reconciles the selection.
 */
export function applyDeliveryMethodsSuccess(currentId: string | null | undefined, methods: any[]): DeliveryMethodsState {
  return {
    deliveryMethods: methods,
    deliveryMethodId: resolveDeliveryMethodSelection(currentId, methods),
  };
}

/**
 * Applies a failed delivery-method response: the list is cleared and so is the selection, so the
 * summary can no longer show a cost from the previous country.
 */
export function applyDeliveryMethodsFailure(): DeliveryMethodsState {
  return {
    deliveryMethods: [],
    deliveryMethodId: "",
  };
}

export interface CityOption {
  id: string;
  name: string;
}

/**
 * Derives the city options for the selected country. Used synchronously, so the most recent call
 * always determines the list the user sees.
 */
export function getCityOptions(country: CountryLike | undefined | null): { cities: CityOption[]; hasSpecificCities: boolean } {
  if (!country || country.citiesType !== "specific" || !Array.isArray(country.cities)) {
    return { cities: [], hasSpecificCities: false };
  }

  return {
    hasSpecificCities: true,
    cities: country.cities.map((city) => ({ id: city.code || city.city, name: city.city })),
  };
}
