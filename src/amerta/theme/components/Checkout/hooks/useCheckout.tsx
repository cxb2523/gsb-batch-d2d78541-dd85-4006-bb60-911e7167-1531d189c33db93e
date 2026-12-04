"use client";

import { createContext, useState, useEffect, useCallback, useRef, useContext } from "react";
import { useForm, UseFormReturn } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { CartWithCalculations, PaymentMethod } from "@/amerta/core/types";
import { Customer, EcommerceSettings } from "@/payload-types";
import { useGuestAddressStorage, SavedAddress } from "@/amerta/theme/components/Checkout/GuestAddressSection";
import { PaymentHandle } from "@/amerta/theme/components/Payment/gateways/types";
import { CheckoutFormValues } from "@/amerta/theme/components/Checkout";
import { OrderSubmissionPayload } from "@/amerta/core/types/order-submission";
import { addressRefinement } from "@/amerta/core/utilities/address-rules";
import { useEcommerce } from "@/amerta/core/providers/EcommerceProvider";
import { COUNTRIES } from "@/amerta/constants";
import { LatestRequest, runLatestRequest } from "@/amerta/theme/components/Checkout/hooks/last-request";
import { applyDeliveryMethodsFailure, applyDeliveryMethodsSuccess, getCityOptions, parseShippingResponse } from "@/amerta/theme/components/Checkout/hooks/delivery-methods";
import { applyTaxRatesFailure, applyTaxRatesSuccess, parseTaxResponse } from "@/amerta/theme/components/Checkout/hooks/tax-rates";
import { calculateCheckoutTotals, DeliveryMethodPricing, TaxRatePricing } from "@/amerta/theme/components/Checkout/hooks/checkout-totals";
import { resolveEffectiveLocation } from "@/amerta/theme/components/Checkout/hooks/effective-location";

export const requiredString = (message: string) => z.string({ error: message }).min(1, message);

export const checkoutSchema = z.object({
  email: z.email("Please enter a valid email address"),
  firstName: requiredString("First name is required"),
  lastName: requiredString("Last name is required"),
  company: z.string().optional(),
  // address, apartment, state and postalCode: required or not depends on the country (see address-rules.ts)
  address: z.string().optional(),
  street: requiredString("Street is required"),
  floor: z.string().optional(),
  apartment: z.string().optional(),
  building: z.string().optional(),
  city: requiredString("City is required"),
  country: requiredString("Country is required"),
  state: z.string().optional(),
  postalCode: z.string().optional(),
  phoneCountryCode: requiredString("Country code is required"),
  phone: z.number("Phone number is required").min(1, "Phone number is required"),
  deliveryMethodId: requiredString("Please select a delivery method"),
  paymentMethodId: requiredString("Payment method is required"),
  orderNote: z.string().optional(),
  billingAddressId: z.string().optional(),
});

export const loggedInCheckoutSchema = z.object({
  addressId: requiredString("Please select a shipping address"),
  billingAddressId: z.string().optional(),
  deliveryMethodId: requiredString("Please select a delivery method"),
  paymentMethodId: requiredString("Payment method is required"),
  orderNote: z.string().optional(),
});

export const CheckoutContext = createContext<{
  form: UseFormReturn<CheckoutFormValues>;
  checkoutState: ReturnType<typeof useCheckout>;
  data: { countries: any[]; paymentMethods: PaymentMethod[] };
  customer: Customer | null;
  ecommerceSettings: EcommerceSettings;
  deliveryMethods: any[];
  loadingDeliveryMethods: boolean;
  locale: string;
  paymentMethodRef: React.MutableRefObject<PaymentHandle | null>;
}>({} as any);

export const useCheckoutContext = () => useContext(CheckoutContext);

interface UseCheckoutProps {
  cart: CartWithCalculations | null;
  customer: Customer | null;
  data: { countries: any[]; paymentMethods: PaymentMethod[] };
  paymentMethodRef: React.MutableRefObject<PaymentHandle | null>;
  locale: string;
}

export function useCheckout({ cart: initialCart, customer, data, paymentMethodRef, locale }: UseCheckoutProps) {
  const [cart, setCart] = useState<CartWithCalculations | null>(initialCart);
  const [deliveryMethods, setDeliveryMethods] = useState<any[]>([]);
  const [loadingDeliveryMethods, setLoadingDeliveryMethods] = useState(false);
  const [cities, setCities] = useState<Array<{ id: string; name: string }>>([]);
  const [hasSpecificCities, setHasSpecificCities] = useState(false);

  const [taxRates, setTaxRates] = useState<Array<{ id: string; name: string; rate: number; code: string }>>([]);
  const [loadingTaxes, setLoadingTaxes] = useState(false);

  const { saveAddress: saveGuestAddress } = useGuestAddressStorage();
  const [showErrorDialog, setShowErrorDialog] = useState(false);

  // A delivery country is preselected, so delivery methods show without waiting for a choice:
  // the shop's home country (the one of its default phone code) when it delivers there, otherwise the first one.
  const { defaultPhoneCountryCode } = useEcommerce();
  const homeCountryNames = COUNTRIES.filter((c) => c.code === defaultPhoneCountryCode).map((c) => c.name.toLowerCase());
  const defaultCountryId = (data?.countries?.find((c) => homeCountryNames.includes((c.name || "").toLowerCase())) || data?.countries?.[0])?.id || "";

  const form = useForm<CheckoutFormValues>({
    resolver: zodResolver(
      customer
        ? loggedInCheckoutSchema
        : (checkoutSchema.superRefine(addressRefinement((id) => data.countries.find((c) => c.id === id)?.iso_2)) as unknown as typeof checkoutSchema),
    ),
    mode: "onSubmit",
    defaultValues: {
      email: customer?.email || "",
      firstName: customer?.firstName || "",
      lastName: customer?.lastName || "",
      country: defaultCountryId,
      city: "",
      paymentMethodId: data?.paymentMethods?.[0]?.id || "",
      addressId: customer?.address?.items?.find((a) => a.isDefaultShipping)?.id || "",
      billingAddressId: "",
    },
  });

  const watchCountry = form.watch("country");
  const watchCity = form.watch("city");
  const watchDeliveryMethod = form.watch("deliveryMethodId");
  const watchPaymentMethodId = form.watch("paymentMethodId");
  const watchAddressId = form.watch("addressId");

  // Latest accepted delivery-method selection. Kept in a ref so in-flight requests can read it
  // without re-triggering a shipping request every time the selection changes.
  const deliveryMethodRef = useRef(watchDeliveryMethod);

  // One guard per async chain: only the response of the latest selection may write state.
  const shippingRequestRef = useRef(new LatestRequest());
  const taxRequestRef = useRef(new LatestRequest());
  // Country for which the currently displayed delivery methods were fetched.
  const shippingCountryRef = useRef("");

  // Logged-in customers deliver to the selected saved address; guests to the address they typed.
  // Any change here (country, city or saved address) restarts the recalculation chain below.
  const effectiveLocation = resolveEffectiveLocation({
    customer,
    addressId: watchAddressId as string | undefined,
    country: watchCountry,
    city: watchCity,
  });
  const effectiveCountryId = effectiveLocation.countryId;
  const effectiveCity = effectiveLocation.city;

  // Updates the city options for a country. The city list is derived synchronously from the country
  // data, so the last call always wins without needing a request guard.
  const handleCountryChange = useCallback(
    (countryId: string) => {
      const options = getCityOptions(countryId ? data.countries.find((c) => c.id === countryId) : undefined);
      setHasSpecificCities(options.hasSpecificCities);
      setCities(options.cities);
    },
    [data.countries],
  );

  useEffect(() => {
    deliveryMethodRef.current = watchDeliveryMethod;
  }, [watchDeliveryMethod]);

  // Tax rates + city options follow the effective country (address-aware).
  useEffect(() => {
    // Ignore the outstanding request when this effect is cleaned up (new selection or unmount).
    const guard = taxRequestRef.current;
    handleCountryChange(effectiveCountryId);

    if (!effectiveCountryId) {
      guard.invalidate();
      setTaxRates([]);
      setLoadingTaxes(false);
      return () => guard.invalidate();
    }

    setLoadingTaxes(true);
    void runLatestRequest(
      guard,
      async () => {
        const response = await fetch(`/api/tax-rate/get-by-country?country=${effectiveCountryId}`);
        return parseTaxResponse(await response.json());
      },
      {
        onSuccess: (rates) => setTaxRates(applyTaxRatesSuccess(rates)),
        onFailure: (error) => {
          console.error("Failed to fetch tax rates", error);
          // A failure means "no tax known for this country", never the previous country's rates.
          setTaxRates(applyTaxRatesFailure());
        },
        onSettled: () => setLoadingTaxes(false),
      },
    );

    return () => guard.invalidate();
  }, [effectiveCountryId, handleCountryChange]);

  // Delivery methods follow the effective country + city.
  useEffect(() => {
    const guard = shippingRequestRef.current;

    if (!effectiveCountryId) {
      shippingCountryRef.current = "";
      guard.invalidate();
      setDeliveryMethods([]);
      setLoadingDeliveryMethods(false);
      if (deliveryMethodRef.current) {
        deliveryMethodRef.current = "";
        form.setValue("deliveryMethodId", "");
      }
      return () => guard.invalidate();
    }

    // Moving to another country: drop the previous country's prices right away so the summary never
    // pairs the new country with the old shipping cost while the request is in flight. The user's
    // selection is kept in the form and re-validated against the fresh list below.
    if (shippingCountryRef.current !== effectiveCountryId) {
      shippingCountryRef.current = effectiveCountryId;
      setDeliveryMethods([]);
    }

    const params = new URLSearchParams({ country: effectiveCountryId, locale: locale });
    if (effectiveCity) params.append("city", effectiveCity);

    setLoadingDeliveryMethods(true);
    void runLatestRequest(
      guard,
      async () => {
        const response = await fetch(`/api/shipping/get?${params.toString()}`);
        return parseShippingResponse(await response.json());
      },
      {
        onSuccess: (methods) => {
          // Keep the user's choice when it is still offered, otherwise fall back to the first method.
          const state = applyDeliveryMethodsSuccess(deliveryMethodRef.current, methods);
          setDeliveryMethods(state.deliveryMethods);
          if (state.deliveryMethodId !== deliveryMethodRef.current) {
            deliveryMethodRef.current = state.deliveryMethodId;
            form.setValue("deliveryMethodId", state.deliveryMethodId);
          }
        },
        onFailure: (error) => {
          console.error("Error loading shipping methods:", error);
          // Failure clears the methods and the selection, so the summary shows no shipping cost.
          const state = applyDeliveryMethodsFailure();
          setDeliveryMethods(state.deliveryMethods);
          deliveryMethodRef.current = state.deliveryMethodId;
          form.setValue("deliveryMethodId", state.deliveryMethodId);
        },
        onSettled: () => setLoadingDeliveryMethods(false),
      },
    );

    return () => guard.invalidate();
  }, [effectiveCountryId, effectiveCity, locale, form]);

  const selectedShippingMethod = deliveryMethods.find((m) => m.id === watchDeliveryMethod);
  const subtotal = cart?.subtotal || 0;
  const discount = cart?.discount || 0;
  const totals = calculateCheckoutTotals({
    subtotal,
    discount,
    cartFreeDelivery: cart?.freeDelivery,
    selectedDeliveryMethod: selectedShippingMethod as DeliveryMethodPricing | undefined,
    taxRates: taxRates as TaxRatePricing[],
  });
  const { qualifiesForFree, shippingCost, orderTaxPercentage, tax } = totals;
  const safeTotal = totals.total;
  const [, setInvalidSubmissionCount] = useState(0);
  const [useShippingAsBilling, setUseShippingAsBilling] = useState(true);

  const handleFailedAttempt = async () => {
    await paymentMethodRef.current?.validate();

    setInvalidSubmissionCount((prev) => {
      const newCount = prev + 1;

      if (newCount % 2 === 0) {
        setShowErrorDialog(true);
      }
      return newCount;
    });
  };

  const onSubmit = async (values: CheckoutFormValues) => {
    try {
      form.clearErrors();

      const isPaymentValid = await paymentMethodRef?.current?.validate();
      if (!isPaymentValid || !paymentMethodRef?.current) {
        form.setError("paymentMethodId", { message: "Please check your payment details" });
        handleFailedAttempt();
        return;
      }

      let payload: OrderSubmissionPayload;

      const baseData = {
        paymentMethodId: watchPaymentMethodId,
        deliveryMethodId: watchDeliveryMethod!,
        cartTotal: safeTotal,
        orderNote: values.orderNote || "",
        locale,
        useShippingAsBilling,
      };

      if (customer) {
        const loggedInValues = values as z.infer<typeof loggedInCheckoutSchema>;
        if (!loggedInValues.addressId) {
          form.setError("root", { message: "Please select a shipping address" });
          return;
        }
        payload = {
          ...baseData,
          customerId: customer.id,
          shippingAddressId: loggedInValues.addressId,
          billingAddressId: loggedInValues.billingAddressId || loggedInValues.addressId,
          guest: false,
        };
      } else {
        const guestValues = values as z.infer<typeof checkoutSchema>;
        const getCountryName = (id: string) => data.countries.find((c) => c.id === id)?.name || id;
        const getCityName = (countryId: string, cityId: string) => {
          const country = data.countries.find((c) => c.id === countryId);
          const city = country?.cities?.find((c: any) => c.code === cityId || c.city === cityId);
          return city?.city || cityId;
        };

        const guestAddress: SavedAddress = {
          id: Date.now().toString(),
          firstName: guestValues.firstName,
          lastName: guestValues.lastName,
          email: guestValues.email,
          address: guestValues.address || "",
          street: guestValues.street,
          apartment: guestValues.apartment || "",
          building: guestValues.building,
          floor: guestValues.floor,
          city: guestValues.city,
          cityName: getCityName(guestValues.country, guestValues.city),
          country: guestValues.country,
          countryName: getCountryName(guestValues.country),
          postalCode: guestValues.postalCode,
          phone: guestValues.phone,
          phoneCountryCode: guestValues.phoneCountryCode,
        };

        saveGuestAddress(guestAddress);
        payload = {
          ...baseData,
          guest: true,
          email: guestValues.email,
          address: guestAddress,
          billingAddress: guestAddress,
        };
      }

      const response = await fetch("/api/orders/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const responseData = await response.json();

      if (!response.ok) {
        if (responseData.errors) {
          Object.keys(responseData.errors).forEach((key) => {
            form.setError(key as any, { message: responseData.errors[key] });
          });
        }
        form.setError("root", { message: responseData.error || "Failed to create order" });
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      if (responseData.redirect) {
        window.location.href = responseData.redirect;
        return;
      }

      if (responseData.id) {
        await paymentMethodRef.current.confirm(responseData.id);
      } else {
        form.setError("root", { message: "Failed to create order" });
      }
    } catch (err) {
      console.error(err);
      form.setError("root", { message: err instanceof Error ? err.message : "An unexpected error occurred" });
    }
  };

  const onInvalid = async () => {
    await paymentMethodRef.current?.validate();
    handleFailedAttempt();
  };

  return {
    form,
    deliveryMethods,
    loadingDeliveryMethods,
    cities,
    hasSpecificCities,
    taxRates,
    loadingTaxes,
    subtotal,
    discount,
    shippingCost,
    tax,
    orderTaxPercentage,
    total: safeTotal,
    qualifiesForFree,
    showErrorDialog,
    setShowErrorDialog,
    onSubmit,
    onInvalid,
    handleCountryChange,
    setCart,
    useShippingAsBilling,
    setUseShippingAsBilling,
  };
}
