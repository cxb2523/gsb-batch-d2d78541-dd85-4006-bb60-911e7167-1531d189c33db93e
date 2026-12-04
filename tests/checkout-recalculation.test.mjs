import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { LatestRequest, runLatestRequest } from "../src/amerta/theme/components/Checkout/hooks/last-request.ts";
import {
  applyDeliveryMethodsFailure,
  applyDeliveryMethodsSuccess,
  getCityOptions,
  parseShippingResponse,
} from "../src/amerta/theme/components/Checkout/hooks/delivery-methods.ts";
import { applyTaxRatesFailure, applyTaxRatesSuccess, parseTaxResponse } from "../src/amerta/theme/components/Checkout/hooks/tax-rates.ts";
import { calculateCheckoutTotals } from "../src/amerta/theme/components/Checkout/hooks/checkout-totals.ts";
import { resolveEffectiveLocation } from "../src/amerta/theme/components/Checkout/hooks/effective-location.ts";

/**
 * Mirrors the checkout hook's async state transitions so the race behaviour can be asserted without
 * React. It uses the same primitives as `useCheckout`: one `LatestRequest` guard per chain, the same
 * pure state transitions, and the same totals function.
 */
function createCheckoutController(taxRatesByCountry = {}) {
  const shippingGuard = new LatestRequest();
  const taxGuard = new LatestRequest();
  let deliveryMethods = [];
  let deliveryMethodId = "";
  let taxRates = [];
  let loadingDeliveryMethods = false;
  let loadingTaxes = false;
  let shippingCountry = "";

  // Loads shipping methods as if a location change triggered it. Returns the outcome promise.
  function loadShipping(country, { city = "", methods } = {}) {
    if (shippingCountry !== country) {
      shippingCountry = country;
      deliveryMethods = [];
    }
    loadingDeliveryMethods = true;
    return runLatestRequest(shippingGuard, async () => parseShippingResponse(await methods()), {
      onSuccess: (list) => {
        const next = applyDeliveryMethodsSuccess(deliveryMethodId, list);
        deliveryMethods = next.deliveryMethods;
        deliveryMethodId = next.deliveryMethodId;
      },
      onFailure: () => {
        const next = applyDeliveryMethodsFailure();
        deliveryMethods = next.deliveryMethods;
        deliveryMethodId = next.deliveryMethodId;
      },
      onSettled: () => {
        loadingDeliveryMethods = false;
      },
    });
  }

  /**
   * Mirrors the hook's `useEffect` lifecycle: a render starts the request and its cleanup (run when
   * the selection changes again before the response arrives) invalidates that request.
   */
  function renderShipping(country, { city = "", methods } = {}) {
    if (shippingCountry !== country) {
      shippingCountry = country;
      deliveryMethods = [];
    }
    loadingDeliveryMethods = true;
    const guard = shippingGuard;
    const outcome = runLatestRequest(guard, async () => parseShippingResponse(await methods()), {
      onSuccess: (list) => {
        const next = applyDeliveryMethodsSuccess(deliveryMethodId, list);
        deliveryMethods = next.deliveryMethods;
        deliveryMethodId = next.deliveryMethodId;
      },
      onFailure: () => {
        const next = applyDeliveryMethodsFailure();
        deliveryMethods = next.deliveryMethods;
        deliveryMethodId = next.deliveryMethodId;
      },
      onSettled: () => {
        loadingDeliveryMethods = false;
      },
    });
    return { outcome, cleanup: () => guard.invalidate() };
  }

  // Loads tax rates as if a country change triggered it.
  function loadTaxes(country, { body } = {}) {
    loadingTaxes = true;
    const defaultBody = () => ({ success: true, data: taxRatesByCountry[country] ?? [] });
    return runLatestRequest(taxGuard, async () => parseTaxResponse(await (body ? body() : defaultBody())), {
      onSuccess: (rates) => {
        taxRates = applyTaxRatesSuccess(rates);
      },
      onFailure: () => {
        taxRates = applyTaxRatesFailure();
      },
      onSettled: () => {
        loadingTaxes = false;
      },
    });
  }

  function totals(subtotal, discount = 0, cartFreeDelivery = false) {
    return calculateCheckoutTotals({
      subtotal,
      discount,
      cartFreeDelivery,
      selectedDeliveryMethod: deliveryMethods.find((m) => m.id === deliveryMethodId),
      taxRates,
    });
  }

  // Simulates the user clicking a delivery method.
  function selectDeliveryMethod(id) {
    deliveryMethodId = id;
  }

  return {
    loadShipping,
    renderShipping,
    loadTaxes,
    totals,
    selectDeliveryMethod,
    get deliveryMethods() {
      return deliveryMethods;
    },
    get deliveryMethodId() {
      return deliveryMethodId;
    },
    get taxRates() {
      return taxRates;
    },
    get loadingDeliveryMethods() {
      return loadingDeliveryMethods;
    },
    get loadingTaxes() {
      return loadingTaxes;
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const countryA = [{ id: "a-std", cost: 5, taxable: true, taxRate: 10, freeThreshold: null }, { id: "a-exp", cost: 15, taxable: true, taxRate: 10 }];
const countryB = [{ id: "b-std", cost: 8, taxable: true, taxRate: 5 }, { id: "b-exp", cost: 20, taxable: true, taxRate: 5 }];

describe("checkout recalculation – effective location", () => {
  const customer = {
    address: {
      items: [
        { id: "addr-a", country: "country-a", city: "Paris" },
        { id: "addr-b", country: { id: "country-b" }, city: "Berlin" },
      ],
    },
  };

  test("guest checkout uses the typed country and city", () => {
    assert.deepEqual(resolveEffectiveLocation({ customer: null, country: "country-a", city: "Lyon" }), { countryId: "country-a", city: "Lyon" });
    assert.deepEqual(resolveEffectiveLocation({ customer: null, country: "", city: "Lyon" }), { countryId: "", city: "Lyon" });
  });

  test("logged-in checkout follows the selected saved address over the typed values", () => {
    assert.deepEqual(resolveEffectiveLocation({ customer, addressId: "addr-a", country: "country-typed", city: "typed-city" }), { countryId: "country-a", city: "Paris" });
    assert.deepEqual(resolveEffectiveLocation({ customer, addressId: "addr-b", country: "country-typed", city: "typed-city" }), { countryId: "country-b", city: "Berlin" });
  });

  test("switching saved addresses changes the effective country and therefore the recalculation key", () => {
    const a = resolveEffectiveLocation({ customer, addressId: "addr-a", country: "", city: "" });
    const b = resolveEffectiveLocation({ customer, addressId: "addr-b", country: "", city: "" });
    assert.notEqual(a.countryId, b.countryId);
    assert.equal(b.city, "Berlin");
  });

  test("an unknown address falls back to the typed values", () => {
    assert.deepEqual(resolveEffectiveLocation({ customer, addressId: "missing", country: "country-a", city: "Lyon" }), { countryId: "country-a", city: "Lyon" });
    assert.deepEqual(resolveEffectiveLocation({ customer, addressId: "", country: "country-a", city: "Lyon" }), { countryId: "country-a", city: "Lyon" });
  });
});

describe("checkout recalculation – normal switching", () => {
  test("applies the delivery methods and tax rates of the newly selected country", async () => {
    const checkout = createCheckoutController({ a: [{ id: "t-a", name: "VAT A", rate: 10, code: "VAT" }], b: [{ id: "t-b", name: "VAT B", rate: 5, code: "VAT" }] });

    await checkout.loadTaxes("a");
    await checkout.loadShipping("a", { methods: async () => ({ success: true, data: countryA }) });

    assert.deepEqual(checkout.deliveryMethods.map((m) => m.id), ["a-std", "a-exp"]);
    assert.equal(checkout.deliveryMethodId, "a-std", "first method is auto-selected");
    assert.equal(checkout.totals(100).shippingCost, 5);
    assert.equal(checkout.totals(100).tax, 10);
    assert.equal(checkout.totals(100).total, 115.5, "5 shipping + 10 product tax + 0.5 shipping tax");

    await checkout.loadTaxes("b");
    await checkout.loadShipping("b", { methods: async () => ({ success: true, data: countryB }) });

    assert.deepEqual(checkout.deliveryMethods.map((m) => m.id), ["b-std", "b-exp"]);
    assert.equal(checkout.deliveryMethodId, "b-std", "previous selection is gone, so the first new method is chosen");
    assert.equal(checkout.totals(100).shippingCost, 8);
    assert.equal(checkout.totals(100).tax, 5);
    assert.equal(checkout.totals(100).total, 113.4, "8 shipping + 5 product tax + 0.4 shipping tax");
  });

  test("keeps the user's selection when the refreshed list still offers it", async () => {
    const checkout = createCheckoutController({ a: [{ id: "t-a", name: "VAT A", rate: 8, code: "VAT" }] });

    await checkout.loadTaxes("a");
    await checkout.loadShipping("a", { methods: async () => ({ success: true, data: [{ id: "m1", cost: 4, taxable: true, taxRate: 8 }, { id: "m2", cost: 9 }] }) });
    // User picks the second method.
    checkout.selectDeliveryMethod("m2");
    assert.equal(checkout.totals(50).shippingCost, 9);

    // Refreshed list reorders the methods but still contains the user's choice.
    await checkout.loadShipping("a", { city: "c", methods: async () => ({ success: true, data: [{ id: "m2", cost: 9 }, { id: "m1", cost: 4, taxable: true, taxRate: 8 }] }) });
    assert.equal(checkout.deliveryMethodId, "m2", "selection is preserved when still offered");
    assert.equal(checkout.totals(50).shippingCost, 9);
  });

  test("city options follow the last selected country synchronously", () => {
    const specific = { id: "c1", citiesType: "specific", cities: [{ city: "Paris", code: "PAR" }, { city: "Lyon", code: "LYO" }] };
    const allCities = { id: "c2", citiesType: "all", cities: [] };

    assert.deepEqual(getCityOptions(specific).cities.map((c) => c.id), ["PAR", "LYO"]);
    assert.equal(getCityOptions(specific).hasSpecificCities, true);
    assert.deepEqual(getCityOptions(allCities), { cities: [], hasSpecificCities: false });
    assert.deepEqual(getCityOptions(undefined), { cities: [], hasSpecificCities: false });
  });

  test("free-shipping rules still apply after a refresh", () => {
    const checkout = createCheckoutController({});
    const totals = calculateCheckoutTotals({
      subtotal: 100,
      discount: 0,
      selectedDeliveryMethod: { id: "m", cost: 7, freeThreshold: 80, taxable: false },
      taxRates: [],
    });
    assert.equal(totals.shippingCost, 0, "free threshold reached");
    assert.equal(totals.qualifiesForFree, true);
    assert.equal(totals.tax, 0);
    assert.equal(totals.total, 100);
    assert.equal(checkout.deliveryMethodId, "");
  });
});

describe("checkout recalculation – stale responses", () => {
  test("late response for the previous country is discarded and never overwrites the latest one", async () => {
    const checkout = createCheckoutController();

    const first = deferred();
    const second = deferred();

    // Switch to A, then quickly to B.
    const firstOutcome = checkout.loadShipping("a", { methods: () => first.promise });
    const secondOutcome = checkout.loadShipping("b", { methods: () => second.promise });

    assert.equal(checkout.loadingDeliveryMethods, true);

    // B (the latest) resolves first.
    second.resolve({ success: true, data: countryB });
    assert.equal(await secondOutcome, "applied");
    assert.deepEqual(checkout.deliveryMethods.map((m) => m.id), ["b-std", "b-exp"]);
    assert.equal(checkout.deliveryMethodId, "b-std");
    assert.equal(checkout.loadingDeliveryMethods, false);

    // A resolves late and must be ignored.
    first.resolve({ success: true, data: countryA });
    assert.equal(await firstOutcome, "stale");
    assert.deepEqual(checkout.deliveryMethods.map((m) => m.id), ["b-std", "b-exp"], "stale list must not replace the current one");
    assert.equal(checkout.deliveryMethodId, "b-std", "stale response must not change the selection");
    assert.equal(checkout.loadingDeliveryMethods, false);
  });

  test("stale request settling first must not end the loading state of the latest request", async () => {
    const checkout = createCheckoutController();

    const first = deferred();
    const second = deferred();

    const firstOutcome = checkout.loadShipping("a", { methods: () => first.promise });
    const secondOutcome = checkout.loadShipping("b", { methods: () => second.promise });
    assert.equal(checkout.loadingDeliveryMethods, true);

    // The outdated request resolves while the newest one is still in flight.
    first.resolve({ success: true, data: countryA });
    assert.equal(await firstOutcome, "stale");
    assert.equal(checkout.loadingDeliveryMethods, true, "old request must not mark delivery methods as loaded");
    assert.deepEqual(checkout.deliveryMethods, []);

    second.resolve({ success: true, data: countryB });
    assert.equal(await secondOutcome, "applied");
    assert.equal(checkout.loadingDeliveryMethods, false, "latest request ends the loading state");
    assert.deepEqual(checkout.deliveryMethods.map((m) => m.id), ["b-std", "b-exp"]);
  });

  test("stale tax response is discarded and does not end the latest tax load", async () => {
    const checkout = createCheckoutController();

    const first = deferred();
    const second = deferred();

    const firstOutcome = checkout.loadTaxes("a", { body: () => first.promise });
    const secondOutcome = checkout.loadTaxes("b", { body: () => second.promise });
    assert.equal(checkout.loadingTaxes, true);

    first.resolve({ success: true, data: [{ id: "t-a", name: "A", rate: 20, code: "X" }] });
    assert.equal(await firstOutcome, "stale");
    assert.deepEqual(checkout.taxRates, []);
    assert.equal(checkout.loadingTaxes, true);

    second.resolve({ success: true, data: [{ id: "t-b", name: "B", rate: 5, code: "Y" }] });
    assert.equal(await secondOutcome, "applied");
    assert.equal(checkout.loadingTaxes, false);
    assert.deepEqual(checkout.taxRates.map((r) => r.rate), [5]);
    assert.equal(checkout.totals(100).tax, 5);
  });

  test("the summary never pairs the newly selected country with the previous country's shipping while loading", async () => {
    const checkout = createCheckoutController();

    await checkout.loadShipping("a", { methods: async () => ({ success: true, data: countryA }) });
    assert.equal(checkout.totals(100).shippingCost, 5);

    const pending = deferred();
    const outcome = checkout.loadShipping("b", { methods: () => pending.promise });
    assert.deepEqual(checkout.deliveryMethods, [], "previous country's methods are dropped immediately");
    assert.equal(checkout.totals(100).shippingCost, 0, "no stale shipping cost is shown for the new country");
    assert.equal(checkout.loadingDeliveryMethods, true);

    pending.resolve({ success: true, data: countryB });
    assert.equal(await outcome, "applied");
    assert.equal(checkout.totals(100).shippingCost, 8);
  });

  test("stale failure is ignored just like a stale success", async () => {
    const checkout = createCheckoutController();

    const first = deferred();
    const second = deferred();

    const firstOutcome = checkout.loadShipping("a", { methods: () => first.promise });
    const secondOutcome = checkout.loadShipping("b", { methods: () => second.promise });

    second.resolve({ success: true, data: countryB });
    assert.equal(await secondOutcome, "applied");

    first.reject(new Error("network"));
    assert.equal(await firstOutcome, "stale");
    assert.deepEqual(checkout.deliveryMethods.map((m) => m.id), ["b-std", "b-exp"]);
    assert.equal(checkout.deliveryMethodId, "b-std");
  });

  test("a new render's cleanup invalidates the in-flight request and the newer render still lands", async () => {
    const checkout = createCheckoutController();

    const a = deferred();
    const b = deferred();

    // Render for A starts a request; the user switches to B before it resolves.
    const renderA = checkout.renderShipping("a", { methods: () => a.promise });
    renderA.cleanup();

    // Render for B starts the latest request.
    const renderB = checkout.renderShipping("b", { methods: () => b.promise });
    assert.equal(checkout.loadingDeliveryMethods, true);

    a.resolve({ success: true, data: countryA });
    assert.equal(await renderA.outcome, "stale", "the request from the replaced render is discarded");
    assert.equal(checkout.loadingDeliveryMethods, true, "its early settlement must not end the new load");
    assert.deepEqual(checkout.deliveryMethods, []);

    b.resolve({ success: true, data: countryB });
    assert.equal(await renderB.outcome, "applied");
    assert.equal(checkout.loadingDeliveryMethods, false);
    assert.deepEqual(checkout.deliveryMethods.map((m) => m.id), ["b-std", "b-exp"]);
    assert.equal(checkout.deliveryMethodId, "b-std");
  });
});

describe("checkout recalculation – failures clear state", () => {
  test("shipping failure clears methods and selection so the summary shows no shipping", async () => {
    const checkout = createCheckoutController();

    await checkout.loadShipping("a", { methods: async () => ({ success: true, data: countryA }) });
    assert.equal(checkout.totals(100).shippingCost, 5);

    // Selecting country B fails.
    await checkout.loadShipping("b", { methods: async () => Promise.reject(new Error("boom")) });
    assert.deepEqual(checkout.deliveryMethods, []);
    assert.equal(checkout.deliveryMethodId, "", "selection must be cleared");
    assert.equal(checkout.loadingDeliveryMethods, false);
    const totals = checkout.totals(100);
    assert.equal(totals.shippingCost, 0, "no leftover cost from the previous country");
    assert.equal(totals.qualifiesForFree, false);
  });

  test("an unsuccessful payload is a failure, not an empty success", async () => {
    const checkout = createCheckoutController();

    await checkout.loadShipping("a", { methods: async () => ({ success: true, data: countryA }) });
    await checkout.loadShipping("b", { methods: async () => ({ success: false, error: "Failed to fetch" }) });
    assert.deepEqual(checkout.deliveryMethods, []);
    assert.equal(checkout.deliveryMethodId, "");

    assert.throws(() => parseShippingResponse({ success: false, data: [] }));
    assert.throws(() => parseShippingResponse(null));
    assert.throws(() => parseTaxResponse({ success: false, data: [] }));
    assert.throws(() => parseTaxResponse({ success: true, data: undefined }));
  });

  test("tax failure clears rates so no tax from the previous country is charged", async () => {
    const checkout = createCheckoutController({ a: [{ id: "t-a", name: "A", rate: 10, code: "VAT" }] });

    await checkout.loadTaxes("a");
    await checkout.loadShipping("a", { methods: async () => ({ success: true, data: countryA }) });
    assert.equal(checkout.totals(100).tax, 10);

    await checkout.loadTaxes("b", { body: async () => Promise.reject(new Error("boom")) });
    assert.deepEqual(checkout.taxRates, []);
    assert.equal(checkout.loadingTaxes, false);
    const totals = checkout.totals(100);
    assert.equal(totals.tax, 0, "previous country's tax must not be reused");
  });

  test("a failed request is never reported as applied", async () => {
    const checkout = createCheckoutController();
    const outcome = await checkout.loadShipping("a", { methods: async () => Promise.reject(new Error("boom")) });
    assert.equal(outcome, "failed");
    assert.deepEqual(checkout.deliveryMethods, []);
  });
});

describe("LatestRequest guard", () => {
  test("only the most recent token is latest", () => {
    const guard = new LatestRequest();
    const first = guard.begin();
    const second = guard.begin();
    assert.equal(guard.isLatest(first), false);
    assert.equal(guard.isLatest(second), true);
    guard.invalidate();
    assert.equal(guard.isLatest(second), false);
  });

  test("invalidate makes an in-flight request stale without starting a new one", async () => {
    const guard = new LatestRequest();
    const pending = deferred();
    const outcomePromise = runLatestRequest(guard, () => pending.promise, { onSuccess: () => {}, onFailure: () => {} });
    guard.invalidate();
    pending.resolve("value");
    assert.equal(await outcomePromise, "stale");
  });
});
