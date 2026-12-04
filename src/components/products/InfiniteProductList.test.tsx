import type { PaginatedResponse, Product, ProductListParams } from "@spree/sdk";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InfiniteProductList } from "./InfiniteProductList";

let intersect: (() => void) | undefined;

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/components/products/ProductCard", () => ({
  ProductCard: ({ product }: { product: Product }) => (
    <div data-testid="product-card">{product.id}</div>
  ),
}));

const product = (id: string) => ({ id }) as Product;
const visibleIds = () =>
  screen.getAllByTestId("product-card").map((node) => node.textContent);

/**
 * A promise whose settlement is controlled by the test, so out-of-order
 * responses can be simulated precisely (resolve the newer request before
 * the older one).
 */
interface Deferred {
  promise: Promise<PaginatedResponse<Product>>;
  resolve: (value: PaginatedResponse<Product>) => void;
  reject: (error: unknown) => void;
}

function deferred(): Deferred {
  let resolve!: (value: PaginatedResponse<Product>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<PaginatedResponse<Product>>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const page = (ids: string[], pages = 2): PaginatedResponse<Product> => ({
  data: ids.map(product),
  meta: {
    page: 2,
    limit: 12,
    count: ids.length,
    pages,
    from: 1,
    to: ids.length,
    in: ids.length,
    previous: 1,
    next: pages > 2 ? 3 : null,
  },
});

function renderList(
  fetchPage: (params: ProductListParams) => Promise<PaginatedResponse<Product>>,
  totalPages = 2,
) {
  return render(
    <InfiniteProductList
      initialProducts={[product("p1")]}
      initialPage={1}
      totalPages={totalPages}
      listParams={{ limit: 12 }}
      fetchPage={fetchPage}
      basePath="/us/en"
    />,
  );
}

beforeEach(() => {
  intersect = undefined;

  class MockIntersectionObserver {
    constructor(callback: IntersectionObserverCallback) {
      intersect = () =>
        callback(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        );
    }
    observe() {}
    disconnect() {}
    unobserve() {}
    takeRecords() {
      return [];
    }
  }

  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("InfiniteProductList", () => {
  it("deduplicates IDs already rendered and repeated within the fetched page", async () => {
    const fetchPage = vi.fn().mockResolvedValue({
      data: [product("one"), product("two"), product("two"), product("three")],
      meta: { pages: 2 },
    });

    render(
      <InfiniteProductList
        initialProducts={[product("one")]}
        initialPage={1}
        totalPages={2}
        listParams={{ limit: 12 }}
        fetchPage={fetchPage}
        basePath="/us/en"
      />,
    );

    await act(async () => {
      intersect?.();
    });

    await waitFor(() => {
      expect(visibleIds()).toEqual(["one", "two", "three"]);
    });
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage).toHaveBeenCalledWith({ limit: 12, page: 2 });
  });

  it("does not request a page beyond the last one when the sentinel intersects again", async () => {
    const fetchPage = vi.fn().mockResolvedValue({
      data: [product("two"), product("two")],
      meta: { pages: 2 },
    });

    render(
      <InfiniteProductList
        initialProducts={[product("one")]}
        initialPage={1}
        totalPages={2}
        listParams={{ limit: 12 }}
        fetchPage={fetchPage}
        basePath="/us/en"
      />,
    );

    await act(async () => {
      intersect?.();
    });
    await waitFor(() => {
      expect(visibleIds()).toEqual(["one", "two"]);
    });

    await act(async () => {
      intersect?.();
    });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("drops a stale response that resolves after a newer listing state's response", async () => {
    // Two listing states are mounted in sequence (the remount happens on
    // filter / sort / search change via the listingKey in ProductListing).
    // The first mount's page-2 request is slow; the second mount (a fresh
    // filter state) issues its own page-2 request and resolves first.
    const oldRequest = deferred();
    const newRequest = deferred();
    const fetchPage = vi
      .fn()
      .mockImplementationOnce(() => oldRequest.promise)
      .mockImplementationOnce(() => newRequest.promise);

    const { unmount } = renderList(fetchPage);

    // Old listing state fires its page-2 request.
    await act(async () => {
      intersect?.();
    });
    expect(fetchPage).toHaveBeenNthCalledWith(1, { limit: 12, page: 2 });

    // Filter / sort / search change: ProductListing swaps the keyed island,
    // unmounting the old state and mounting a new one with fresh page 1.
    unmount();
    renderList(fetchPage);

    await act(async () => {
      intersect?.();
    });
    expect(fetchPage).toHaveBeenNthCalledWith(2, { limit: 12, page: 2 });

    // New state resolves first and commits its products.
    await act(async () => {
      newRequest.resolve(page(["new-1", "new-2"]));
    });
    await waitFor(() => {
      expect(visibleIds()).toEqual(["p1", "new-1", "new-2"]);
    });

    // The old request settles afterwards: its expired products must never
    // reach the current list, page or total-pages state. The pages value
    // carried by the stale response (5) must not replace the new state's
    // known page count either.
    await act(async () => {
      oldRequest.resolve(page(["stale-1", "stale-2"], 5));
    });
    expect(visibleIds()).toEqual(["p1", "new-1", "new-2"]);
    expect(screen.queryByText("stale-1")).not.toBeInTheDocument();
  });

  it("discards a stale rejection so it cannot flip the newer listing state into an error", async () => {
    // Out-of-order failure: the request of the previous filter state fails
    // after the new state already mounted and loaded its own page. The
    // stale rejection must be dropped silently — no error log and no
    // retry entry appearing on the current list.
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const oldRequest = deferred();
    const newRequest = deferred();
    const fetchPage = vi
      .fn()
      .mockImplementationOnce(() => oldRequest.promise)
      .mockImplementationOnce(() => newRequest.promise);

    const { unmount } = renderList(fetchPage);

    await act(async () => {
      intersect?.();
    });

    unmount();
    renderList(fetchPage);
    await act(async () => {
      intersect?.();
    });

    // New state's request succeeds first.
    await act(async () => {
      newRequest.resolve(page(["new-1"]));
    });
    await waitFor(() => {
      expect(visibleIds()).toEqual(["p1", "new-1"]);
    });

    // The old state's request rejects late. Nothing on the new list may
    // react to it.
    await act(async () => {
      oldRequest.reject(new Error("old state failed"));
    });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "retry" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("loadMoreFailed")).not.toBeInTheDocument();
    expect(visibleIds()).toEqual(["p1", "new-1"]);

    errorSpy.mockRestore();
  });

  it("ignores a response that arrives after the component has unmounted", async () => {
    const pending = deferred();
    const fetchPage = vi.fn(() => pending.promise);
    const setStateSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { unmount } = renderList(fetchPage);

    await act(async () => {
      intersect?.();
    });
    expect(fetchPage).toHaveBeenCalledTimes(1);

    // Unmount while the page-2 request is still in flight.
    unmount();

    // Neither the success path nor a rejection may touch state after
    // unmount (no React warnings, no error log from the catch branch).
    await act(async () => {
      pending.resolve(page(["late-1"]));
    });
    expect(setStateSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId("product-card")).not.toBeInTheDocument();

    setStateSpy.mockRestore();
  });

  it("ignores an error response arriving after unmount without surfacing an error state", async () => {
    const pending = deferred();
    const fetchPage = vi.fn(() => pending.promise);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { unmount } = renderList(fetchPage);

    await act(async () => {
      intersect?.();
    });
    unmount();

    await act(async () => {
      pending.reject(new Error("network down"));
    });

    // The post-unmount rejection must not run the catch-side logging or
    // flip any error state.
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("shows a retry entry on failure and re-requests the same page, then resumes scrolling", async () => {
    const user = userEvent.setup();
    const failedRequest = deferred();
    const retryRequest = deferred();
    const fetchPage = vi
      .fn()
      .mockImplementationOnce(() => failedRequest.promise)
      .mockImplementationOnce(() => retryRequest.promise);

    renderList(fetchPage, 3);

    // First load-more attempt fails.
    await act(async () => {
      intersect?.();
    });
    await act(async () => {
      failedRequest.reject(new Error("boom"));
    });

    const retryButton = await screen.findByRole("button", { name: "retry" });
    expect(screen.getByText("loadMoreFailed")).toBeInTheDocument();
    // While the error is stuck, the "no more" hint is hidden and the
    // observer cannot trigger further automatic loads.
    expect(screen.queryByText("noMoreProducts")).not.toBeInTheDocument();
    expect(visibleIds()).toEqual(["p1"]);

    // Retry clears the error and re-requests the SAME page (page 2), not
    // the next one.
    await act(async () => {
      await user.click(retryButton);
    });
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(fetchPage).toHaveBeenNthCalledWith(2, { limit: 12, page: 2 });
    expect(screen.queryByText("loadMoreFailed")).not.toBeInTheDocument();

    // A successful retry commits the page and normal scrolling resumes.
    await act(async () => {
      retryRequest.resolve(page(["p2", "p3"], 3));
    });
    await waitFor(() => {
      expect(visibleIds()).toEqual(["p1", "p2", "p3"]);
    });

    // Remaining pages keep loading via the sentinel as usual.
    const lastPage = deferred();
    fetchPage.mockImplementationOnce(() => lastPage.promise);
    await act(async () => {
      intersect?.();
    });
    expect(fetchPage).toHaveBeenNthCalledWith(3, { limit: 12, page: 3 });
    await act(async () => {
      lastPage.resolve(page(["p4"], 3));
    });
    await waitFor(() => {
      expect(visibleIds()).toEqual(["p1", "p2", "p3", "p4"]);
    });

    // Once the last page is committed, the exhausted hint comes back.
    expect(await screen.findByText("noMoreProducts")).toBeInTheDocument();
  });

  it("keeps the retry entry when the retried request fails again", async () => {
    const user = userEvent.setup();
    const firstFailure = deferred();
    const secondFailure = deferred();
    const fetchPage = vi
      .fn()
      .mockImplementationOnce(() => firstFailure.promise)
      .mockImplementationOnce(() => secondFailure.promise);

    renderList(fetchPage);

    await act(async () => {
      intersect?.();
    });
    await act(async () => {
      firstFailure.reject(new Error("boom 1"));
    });

    const retryButton = await screen.findByRole("button", { name: "retry" });
    await act(async () => {
      await user.click(retryButton);
    });
    await act(async () => {
      secondFailure.reject(new Error("boom 2"));
    });

    // The error state returns and the same failed page can be retried again.
    expect(screen.getByText("loadMoreFailed")).toBeInTheDocument();
    expect(visibleIds()).toEqual(["p1"]);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(fetchPage).toHaveBeenLastCalledWith({ limit: 12, page: 2 });
  });
});
