/**
 * @module Checkout/Hooks/EffectiveLocation
 * @description Resolves which country/city delivery should be calculated for.
 * Logged-in customers deliver to the selected saved address; guests to the address they typed.
 */

export interface AddressLike {
  id?: string | null;
  country?: string | { id?: string | null } | null;
  city?: string | null;
}

export interface CustomerLike {
  address?: { items?: ReadonlyArray<AddressLike> | null } | null;
}

export interface ResolveEffectiveLocationInput {
  customer: CustomerLike | null | undefined;
  addressId?: string | null;
  country?: string | null;
  city?: string | null;
}

export interface EffectiveLocation {
  countryId: string;
  city: string;
}

function countryIdOf(country: AddressLike["country"]): string {
  if (!country) return "";
  return typeof country === "string" ? country : country.id || "";
}

/**
 * Returns the country/city the checkout must use. When a logged-in customer has selected a saved
 * address, that address wins (its own country and city); otherwise the typed form values are used.
 */
export function resolveEffectiveLocation({ customer, addressId, country, city }: ResolveEffectiveLocationInput): EffectiveLocation {
  const address = customer && addressId ? customer.address?.items?.find((a) => a.id === addressId) : undefined;
  if (address) {
    return { countryId: countryIdOf(address.country), city: address.city || "" };
  }
  return { countryId: country || "", city: city || "" };
}
