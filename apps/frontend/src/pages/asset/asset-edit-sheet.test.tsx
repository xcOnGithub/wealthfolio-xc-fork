import { fireEvent, render, screen, waitFor } from "@/test/render";
import { Activity, useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Asset } from "@/lib/types";
import { AssetEditSheet } from "./asset-edit-sheet";

const mutateAsync = vi.fn();

function setInputValue(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

// The Sheet renders through a portal; swap it for plain markup so queries work.
vi.mock("@wealthfolio/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@wealthfolio/ui")>()),
  Sheet: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div>{children}</div> : null,
  SheetContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  SheetDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
}));

vi.mock("@/adapters", () => ({
  getExchanges: vi.fn().mockResolvedValue([]),
  resolveSymbolQuote: vi.fn(),
  logger: { error: vi.fn() },
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQuery: () => ({ data: [], isLoading: false }),
}));

vi.mock("@/components/asset-logo/asset-logo-dialog", () => ({ AssetLogoDialog: () => null }));
vi.mock("@/hooks/use-custom-providers", () => ({ useCustomProviders: () => ({ data: [] }) }));
vi.mock("@/hooks/use-market-data-providers", () => ({
  useMarketDataProviders: () => ({ data: [] }),
}));
vi.mock("@/hooks/use-taxonomies", () => ({
  useTaxonomies: () => ({ data: [], isLoading: false }),
}));
vi.mock("./hooks/use-asset-profile-mutations", () => ({
  useAssetProfileMutations: () => ({
    updateAssetProfileMutation: { mutateAsync, isPending: false },
  }),
}));

const completeOption = {
  underlyingAssetId: "AAPL",
  expiration: "2026-12-18",
  right: "CALL",
  strike: 200,
  multiplier: 100,
};

function buildAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: "asset-1",
    kind: "INVESTMENT",
    name: "Test Asset",
    displayCode: "TEST",
    notes: "",
    isActive: true,
    quoteMode: "MARKET",
    quoteCcy: "USD",
    instrumentType: "EQUITY",
    metadata: {},
    ...overrides,
  } as Asset;
}

function renderSheet(asset: Asset) {
  return render(<AssetEditSheet asset={asset} open onOpenChange={vi.fn()} />);
}

async function saveAndGetMetadata(): Promise<Record<string, unknown>> {
  fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
  await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
  return mutateAsync.mock.calls.at(-1)![0].metadata as Record<string, unknown>;
}

describe("AssetEditSheet contract multiplier", () => {
  beforeEach(() => {
    mutateAsync.mockReset();
    mutateAsync.mockResolvedValue(undefined);
  });

  it("shows the field for an EQUITY asset, covering futures and CFDs", () => {
    renderSheet(buildAsset());
    expect(screen.getByTestId("asset-contract-multiplier")).toBeInTheDocument();
  });

  it("shows the default as a placeholder, not a value, when nothing is stored", () => {
    // Holding only an explicit override means an untouched field cannot pin a
    // stale value across an instrument-type change, and the placeholder always
    // matches the current type's default rather than contradicting the hint.
    renderSheet(buildAsset({ instrumentType: "OPTION" }));

    const input = screen.getByTestId("asset-contract-multiplier");
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("placeholder", "100");
  });

  it("seeds an explicitly stored override", () => {
    renderSheet(buildAsset({ metadata: { contractMultiplier: 50 } }));
    expect(screen.getByTestId("asset-contract-multiplier")).toHaveValue("50");
  });

  it("writes a CFD multiplier to the top-level key", async () => {
    renderSheet(buildAsset());
    setInputValue(screen.getByTestId("asset-contract-multiplier"), "50");

    expect(await saveAndGetMetadata()).toMatchObject({ contractMultiplier: 50 });
  });

  it("removes the top-level key when reset to the non-option default", async () => {
    renderSheet(buildAsset({ metadata: { contractMultiplier: 50 } }));
    setInputValue(screen.getByTestId("asset-contract-multiplier"), "1");

    expect(await saveAndGetMetadata()).not.toHaveProperty("contractMultiplier");
  });

  it("keeps a complete OptionSpec deserializable when reset to 100", async () => {
    renderSheet(
      buildAsset({
        instrumentType: "OPTION",
        metadata: { option: { ...completeOption, multiplier: 10 } },
      }),
    );
    setInputValue(screen.getByTestId("asset-contract-multiplier"), "100");

    // Dropping `multiplier` would make the whole spec fail to parse in Rust,
    // breaking resolution, option display and expiry handling.
    expect((await saveAndGetMetadata()).option).toMatchObject({
      ...completeOption,
      multiplier: 100,
    });
  });

  it("writes top-level when the option spec is partial", async () => {
    renderSheet(
      buildAsset({ instrumentType: "OPTION", metadata: { option: { multiplier: 100 } } }),
    );
    setInputValue(screen.getByTestId("asset-contract-multiplier"), "10");

    expect(await saveAndGetMetadata()).toMatchObject({ contractMultiplier: 10 });
  });

  it("preserves sibling metadata namespaces", async () => {
    renderSheet(
      buildAsset({
        metadata: {
          identifiers: { isin: "US0378331005" },
          bond: { couponRate: 0.04375 },
          profile: { marketCap: 1 },
        },
      }),
    );
    setInputValue(screen.getByTestId("asset-contract-multiplier"), "5");

    const metadata = await saveAndGetMetadata();
    expect(metadata.bond).toEqual({ couponRate: 0.04375 });
    expect(metadata.profile).toEqual({ marketCap: 1 });
    expect(metadata.identifiers).toMatchObject({ isin: "US0378331005" });
  });

  it("leaves metadata alone when the multiplier is never touched", async () => {
    // The field is seeded from the asset's original instrument type. Writing an
    // untouched value would pin an override the user never chose — retyping an
    // equity to an option would persist 1 instead of the option default of 100.
    renderSheet(buildAsset({ metadata: { identifiers: { isin: "US0378331005" } } }));

    const metadata = await saveAndGetMetadata();
    expect(metadata).not.toHaveProperty("contractMultiplier");
    expect(metadata.identifiers).toMatchObject({ isin: "US0378331005" });
  });

  it("preserves a stored multiplier across an unrelated save", async () => {
    renderSheet(buildAsset({ metadata: { contractMultiplier: 50 } }));
    expect(await saveAndGetMetadata()).toMatchObject({ contractMultiplier: 50 });
  });

  it("saves with the multiplier left empty", async () => {
    renderSheet(buildAsset());
    setInputValue(screen.getByTestId("asset-contract-multiplier"), "");

    // A blocking validation error here would also break the Market Data tab,
    // which submits this same form with no visible FormMessage.
    expect(await saveAndGetMetadata()).not.toHaveProperty("contractMultiplier");
  });
});

describe("AssetEditSheet bond spec", () => {
  beforeEach(() => {
    mutateAsync.mockReset();
    mutateAsync.mockResolvedValue(undefined);
  });

  it("shows bond fields only for bonds", () => {
    renderSheet(buildAsset({ instrumentType: "EQUITY" }));
    expect(screen.queryByTestId("asset-coupon-rate")).not.toBeInTheDocument();
  });

  it("seeds the coupon rate as a percent", () => {
    renderSheet(
      buildAsset({ instrumentType: "BOND", metadata: { bond: { couponRate: 0.04375 } } }),
    );
    expect(screen.getByTestId("asset-coupon-rate")).toHaveValue("4.375");
  });

  it("stores the coupon rate back as a fraction", async () => {
    renderSheet(buildAsset({ instrumentType: "BOND" }));
    setInputValue(screen.getByTestId("asset-coupon-rate"), "2.5");

    const bond = (await saveAndGetMetadata()).bond as Record<string, unknown>;
    expect(bond.couponRate).toBeCloseTo(0.025, 10);
  });

  it("saves a zero-coupon bond", async () => {
    renderSheet(buildAsset({ instrumentType: "BOND" }));
    setInputValue(screen.getByTestId("asset-coupon-rate"), "0");

    // `.positive()` here would reject T-bills and, because the Market Data tab
    // shares this form, break that save with no visible error.
    const bond = (await saveAndGetMetadata()).bond as Record<string, unknown>;
    expect(bond.couponRate).toBe(0);
  });

  it("preserves faceValue, which the UI does not manage", async () => {
    renderSheet(buildAsset({ instrumentType: "BOND", metadata: { bond: { faceValue: 100 } } }));
    setInputValue(screen.getByTestId("asset-coupon-rate"), "1");

    expect((await saveAndGetMetadata()).bond).toMatchObject({ faceValue: 100 });
  });
});

describe("AssetEditSheet preferred provider hint", () => {
  function renderMarketData(asset: Asset) {
    return render(
      <AssetEditSheet asset={asset} open onOpenChange={vi.fn()} defaultTab="market-data" />,
    );
  }

  it("explains that a custom provider is the only source for the security", () => {
    renderMarketData(
      buildAsset({
        providerConfig: { preferred_provider: "CUSTOM_SCRAPER", custom_provider_code: "fund" },
      }),
    );

    expect(screen.getByText(/come only from this custom provider/i)).toBeInTheDocument();
    expect(screen.queryByText(/which provider to try first/i)).not.toBeInTheDocument();
  });

  it("keeps the try-first hint for built-in providers", () => {
    renderMarketData(buildAsset({ providerConfig: { preferred_provider: "YAHOO" } }));

    expect(screen.getByText(/which provider to try first/i)).toBeInTheDocument();
  });
});

describe("AssetEditSheet automatic updates", () => {
  it("says whether automatic updates are on from the trigger itself", () => {
    const { unmount } = render(
      <AssetEditSheet asset={buildAsset()} open onOpenChange={vi.fn()} defaultTab="market-data" />,
    );
    expect(screen.getByRole("button", { name: "Automatic updates" })).toHaveAccessibleDescription(
      "Prices sync automatically from market data providers.",
    );
    unmount();

    render(
      <AssetEditSheet
        asset={buildAsset({ quoteMode: "MANUAL" })}
        open
        onOpenChange={vi.fn()}
        defaultTab="market-data"
      />,
    );
    expect(screen.getByRole("button", { name: "Automatic updates" })).toHaveAccessibleDescription(
      "Automatic syncing is off. You manage prices manually.",
    );
  });
});

describe("AssetEditSheet on a screen kept out of sight", () => {
  beforeEach(() => mutateAsync.mockReset());

  it("keeps an unsaved edit when the screen is shown again", () => {
    const asset = buildAsset();
    const view = (hidden: boolean) => (
      <Activity mode={hidden ? "hidden" : "visible"}>
        <AssetEditSheet asset={asset} open onOpenChange={vi.fn()} />
      </Activity>
    );
    const { rerender } = render(view(false));
    setInputValue(screen.getByTestId("asset-contract-multiplier"), "25");

    rerender(view(true));
    rerender(view(false));
    expect(screen.getByTestId("asset-contract-multiplier")).toHaveValue("25");
  });
});

describe("AssetEditSheet unfinished edits", () => {
  beforeEach(() => {
    mutateAsync.mockReset();
    mutateAsync.mockResolvedValue(undefined);
  });

  it("closes a pristine editor without prompting or saving", () => {
    const onOpenChange = vi.fn();
    render(<AssetEditSheet asset={buildAsset()} open onOpenChange={onOpenChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("keeps a dirty draft until the user explicitly discards it", async () => {
    const onOpenChange = vi.fn();
    render(<AssetEditSheet asset={buildAsset()} open onOpenChange={onOpenChange} />);
    const name = screen.getByRole("textbox", { name: "Name" });
    setInputValue(name, "Unfinished name");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep Editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(name).toHaveValue("Unfinished name");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("clears discarded edits even when the parent keeps the same asset object", async () => {
    const asset = buildAsset();
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button onClick={() => setOpen(true)}>Reopen editor</button>
          <AssetEditSheet asset={asset} open={open} onOpenChange={setOpen} />
        </>
      );
    }
    render(<Harness />);
    setInputValue(screen.getByRole("textbox", { name: "Name" }), "Discard this draft");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    fireEvent.click(screen.getByRole("button", { name: "Reopen editor" }));
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Test Asset");
    expect(mutateAsync).not.toHaveBeenCalled();
  });
});

function exchangeTrigger(): HTMLElement {
  return screen.getByRole("combobox", { name: "Exchange" });
}

describe("AssetEditSheet exchange", () => {
  beforeEach(() => {
    mutateAsync.mockReset();
    mutateAsync.mockResolvedValue(undefined);
  });

  it("clears a stored exchange with the No exchange option", async () => {
    renderSheet(buildAsset({ instrumentExchangeMic: "XSTU" }));

    const exchange = exchangeTrigger();
    expect(exchange).toHaveTextContent("XSTU");
    fireEvent.click(exchange);
    fireEvent.click(await screen.findByRole("option", { name: "No exchange" }));
    expect(exchange).toHaveTextContent("No exchange");
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(mutateAsync.mock.calls.at(-1)![0]).toMatchObject({ instrumentExchangeMic: null });
  });

  it("shows No exchange for an asset without one", () => {
    renderSheet(buildAsset());
    expect(exchangeTrigger()).toHaveTextContent("No exchange");
  });

  it("keeps a stored exchange on an unrelated save", async () => {
    renderSheet(buildAsset({ instrumentExchangeMic: "XSTU" }));
    setInputValue(screen.getByRole("textbox", { name: /^name$/i }), "Renamed");
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(mutateAsync.mock.calls.at(-1)![0]).toMatchObject({
      name: "Renamed",
      instrumentExchangeMic: "XSTU",
    });
  });

  it("leaves the exchange out when an asset without one is saved untouched", async () => {
    renderSheet(buildAsset());
    setInputValue(screen.getByRole("textbox", { name: /^name$/i }), "Renamed");
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const payload = mutateAsync.mock.calls.at(-1)![0];
    expect(payload).toMatchObject({ name: "Renamed" });
    expect(payload.instrumentExchangeMic).toBeUndefined();
  });
});

describe("AssetEditSheet default unit price", () => {
  beforeEach(() => {
    mutateAsync.mockReset();
    mutateAsync.mockResolvedValue(undefined);
  });

  function renderMarketDataSheet(asset: Asset) {
    return render(
      <AssetEditSheet asset={asset} open defaultTab="market-data" onOpenChange={vi.fn()} />,
    );
  }

  it("lets the user apply the 1 par default and save it to metadata", async () => {
    renderMarketDataSheet(buildAsset({ quoteMode: "MANUAL" }));

    fireEvent.click(screen.getByTestId("asset-default-unit-price-set-par"));
    expect(screen.getByTestId("asset-default-unit-price")).toHaveValue("1");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    expect(await saveAndGetMetadata()).toMatchObject({ defaultUnitPrice: 1 });
  });

  it("loads a seeded par default and lets the user modify or clear it", async () => {
    renderMarketDataSheet(buildAsset({ quoteMode: "MANUAL", metadata: { defaultUnitPrice: 1 } }));

    const input = screen.getByTestId("asset-default-unit-price");
    expect(input).toHaveValue("1");

    setInputValue(input, "1.05");
    expect(await saveAndGetMetadata()).toMatchObject({ defaultUnitPrice: 1.05 });

    mutateAsync.mockReset();
    mutateAsync.mockResolvedValue(undefined);
    fireEvent.click(screen.getByTestId("asset-default-unit-price-clear"));
    expect(input).toHaveValue("");
    expect(await saveAndGetMetadata()).not.toHaveProperty("defaultUnitPrice");
  });

  it("preserves a stored defaultUnitPrice on an unrelated General tab save", async () => {
    renderSheet(buildAsset({ quoteMode: "MANUAL", metadata: { defaultUnitPrice: 1 } }));
    setInputValue(screen.getByRole("textbox", { name: /^name$/i }), "Renamed Sweep");

    expect(await saveAndGetMetadata()).toMatchObject({ defaultUnitPrice: 1 });
  });

  it("preserves untouched string defaultUnitPrice values without coercing hex or losing decimal precision", async () => {
    const { unmount } = renderSheet(
      buildAsset({ quoteMode: "MANUAL", metadata: { defaultUnitPrice: "0x10" } }),
    );
    setInputValue(screen.getByRole("textbox", { name: /^name$/i }), "Renamed Hex");
    expect(await saveAndGetMetadata()).toMatchObject({ defaultUnitPrice: "0x10" });
    unmount();

    mutateAsync.mockReset();
    mutateAsync.mockResolvedValue(undefined);
    renderSheet(
      buildAsset({
        quoteMode: "MANUAL",
        metadata: { defaultUnitPrice: "1.0000000000000001" },
      }),
    );
    setInputValue(screen.getByRole("textbox", { name: /^name$/i }), "Renamed Precise");
    expect(await saveAndGetMetadata()).toMatchObject({
      defaultUnitPrice: "1.0000000000000001",
    });
  });

  it("clears defaultUnitPrice when emptied via keyboard input and rejects zero", async () => {
    renderMarketDataSheet(buildAsset({ quoteMode: "MANUAL", metadata: { defaultUnitPrice: 1 } }));

    const input = screen.getByTestId("asset-default-unit-price");
    setInputValue(input, "0");
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() =>
      expect(screen.getByText(/default unit price must be greater than 0/i)).toBeInTheDocument(),
    );
    expect(mutateAsync).not.toHaveBeenCalled();

    setInputValue(input, "");
    expect(await saveAndGetMetadata()).not.toHaveProperty("defaultUnitPrice");
  });

  it("rejects defaultUnitPrice above the valuation engine maximum and accepts the boundary", async () => {
    renderMarketDataSheet(buildAsset({ quoteMode: "MANUAL" }));

    const input = screen.getByTestId("asset-default-unit-price");
    setInputValue(input, "1000000000000000000000");
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() =>
      expect(screen.getByText(/default unit price is too large/i)).toBeInTheDocument(),
    );
    expect(mutateAsync).not.toHaveBeenCalled();

    setInputValue(input, "100000000000000000000");
    expect(await saveAndGetMetadata()).toMatchObject({ defaultUnitPrice: 1e20 });
  });

  it("does not show defaultUnitPrice on FX or alternative assets", () => {
    renderMarketDataSheet(buildAsset({ kind: "FX" }));
    expect(screen.queryByTestId("asset-default-unit-price")).not.toBeInTheDocument();

    renderMarketDataSheet(buildAsset({ kind: "PROPERTY" }));
    expect(screen.queryByTestId("asset-default-unit-price")).not.toBeInTheDocument();
  });

  async function selectCurrency(code: string) {
    fireEvent.click(screen.getByRole("combobox", { name: "Currency" }));
    const search = await screen.findByPlaceholderText("Search currency...");
    fireEvent.change(search, { target: { value: code } });
    fireEvent.keyDown(search, { key: "Enter" });
  }

  function stubCurrencyInputDom() {
    class ResizeObserverStub {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    const originalScrollIntoView = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollIntoView",
    );
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    return () => {
      vi.unstubAllGlobals();
      if (originalScrollIntoView) {
        Object.defineProperty(Element.prototype, "scrollIntoView", originalScrollIntoView);
      } else {
        Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      }
    };
  }

  it("rescales defaultUnitPrice when switching between subunit and major quote currencies", async () => {
    const restoreDom = stubCurrencyInputDom();
    try {
      const { unmount } = renderSheet(
        buildAsset({ quoteMode: "MANUAL", quoteCcy: "GBp", metadata: { defaultUnitPrice: 100 } }),
      );
      await selectCurrency("GBP");
      fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
      await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
      expect(mutateAsync.mock.calls.at(-1)![0]).toMatchObject({
        quoteCcy: "GBP",
        metadata: { defaultUnitPrice: 1 },
      });
      unmount();

      mutateAsync.mockReset();
      mutateAsync.mockResolvedValue(undefined);
      renderSheet(
        buildAsset({ quoteMode: "MANUAL", quoteCcy: "GBP", metadata: { defaultUnitPrice: 1 } }),
      );
      await selectCurrency("GBp");
      fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
      await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
      expect(mutateAsync.mock.calls.at(-1)![0]).toMatchObject({
        quoteCcy: "GBp",
        metadata: { defaultUnitPrice: 100 },
      });
    } finally {
      restoreDom();
    }
  });

  it("requires confirmation before saving defaultUnitPrice after changing to a different major currency", async () => {
    const restoreDom = stubCurrencyInputDom();
    try {
      renderSheet(
        buildAsset({ quoteMode: "MANUAL", quoteCcy: "USD", metadata: { defaultUnitPrice: 1 } }),
      );
      await selectCurrency("EUR");

      // Saving before confirming switches to Market Data and blocks persistence.
      fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
      expect(await screen.findByTestId("default-unit-price-currency-warning")).toBeInTheDocument();
      expect(mutateAsync).not.toHaveBeenCalled();

      // Confirming allows saving the price in the new currency.
      fireEvent.click(screen.getByTestId("default-unit-price-confirm-currency"));
      expect(screen.queryByTestId("default-unit-price-currency-warning")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
      await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
      expect(mutateAsync.mock.calls.at(-1)![0]).toMatchObject({
        quoteCcy: "EUR",
        metadata: { defaultUnitPrice: 1 },
      });
    } finally {
      restoreDom();
    }
  });
});
