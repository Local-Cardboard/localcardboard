"use client";

import * as React from "react";
import { ArrowUpRightIcon } from "lucide-react";
import { ButtonBase } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Suggestion } from "@/lib/search/suggest-types";
import { AdvancedDialog, NavBar } from "../landing/nav-bar";
import { ThemeSwitch, fade, useScheme } from "../theme-switch/theme";
import { CardDetailPreview } from "./card-detail-sheet";
import { prefetchCardPrintings, representativeOf, seedCardPrintings } from "./data";
import { ProtoPicker, VARIANT_OPTIONS } from "./picker";
import type {
  CardExample,
  CardPrintingsResponse,
  CardSelection,
  Distance,
  InitialPaletteSeed,
  Recent,
  ShopExample,
} from "./types";
import { VariantInspect } from "./variant-inspect";
import { VariantLedger } from "./variant-ledger";
import { VariantTabs } from "./variant-tabs";
import { VariantWide } from "./variant-wide";

// page.tsx loads the seed's printings at this distance.
const SEED_DISTANCE: Distance = "25";

// A card detail preview shows data loaded at one distance, so its area labels name that distance.
type Destination = { selection: CardSelection; distance: Distance };

function atDistance(selection: CardSelection, data: CardPrintingsResponse): CardSelection {
  const displayPrinting =
    data.printings.find((p) => p.scryfallId === selection.displayPrinting.scryfallId) ??
    representativeOf(data);
  return {
    ...selection,
    data,
    displayPrinting,
    printing: selection.printing ? displayPrinting : null,
  };
}

function initialDrillFromSeed(
  seed: InitialPaletteSeed,
): { card: Suggestion; data: CardPrintingsResponse } | null {
  if (!seed.highlightedCard || !seed.highlightedPrintings) return null;
  return { card: seed.highlightedCard, data: seed.highlightedPrintings };
}

export function PaletteVariantsHarness({
  cards,
  shops,
  seed,
  initialRecent,
  initialVariantIndex,
}: {
  cards: CardExample[];
  shops: ShopExample[];
  seed: InitialPaletteSeed;
  initialRecent: Recent[];
  initialVariantIndex: number;
}) {
  const scheme = useScheme();
  const [flips, setFlips] = React.useState(0);
  const flipTheme = React.useCallback(() => {
    setFlips((n) => n + 1);
    fade(scheme.flip);
  }, [scheme.flip]);

  const [variantIndex, setVariantIndex] = React.useState(initialVariantIndex);
  const [replayCount, setReplayCount] = React.useState(0);
  const [distance, setDistance] = React.useState<Distance>(SEED_DISTANCE);
  const [paletteOpen, setPaletteOpen] = React.useState(true);
  const [autoFocusInput, setAutoFocusInput] = React.useState(false);
  const [paletteSeed, setPaletteSeed] = React.useState<InitialPaletteSeed>(seed);
  // Start in Step 2 on Lightning Bolt so flipping 1-4 compares the refined visual pickers directly.
  const [drilledState, setDrilledState] = React.useState<{
    card: Suggestion;
    data: CardPrintingsResponse;
  } | null>(() => initialDrillFromSeed(seed));
  const [recent, setRecent] = React.useState<Recent[]>(initialRecent);
  const [chosen, setChosen] = React.useState<Recent | undefined>();
  const [destination, setDestination] = React.useState<Destination | null>(null);
  const [advancedOpen, setAdvancedOpen] = React.useState(false);

  const anchorRef = React.useRef<HTMLDivElement>(null);
  const advancedRef = React.useRef<HTMLButtonElement>(null);

  // Seed client cache synchronously so first paint renders Lightning Bolt printings immediately.
  seedCardPrintings(seed.highlightedCard, SEED_DISTANCE, seed.highlightedPrintings);

  const handleDistanceChange = React.useCallback((next: Distance) => {
    setDistance(next);
    setDrilledState(null);
  }, []);

  // Reload a shown card detail preview at the new distance; until then it keeps its own labels.
  React.useEffect(() => {
    if (!destination || destination.distance === distance) return;
    let live = true;
    prefetchCardPrintings(destination.selection.card, distance).then(
      (data) => {
        if (!live || !data) return;
        setDestination({ selection: atDistance(destination.selection, data), distance });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [destination, distance]);

  const selectVariant = React.useCallback(
    (nextIndex: number) => {
      if (nextIndex < 0 || nextIndex >= VARIANT_OPTIONS.length) return;
      setVariantIndex(nextIndex);
      setReplayCount((c) => c + 1);
      setDestination(null);
      setPaletteSeed(seed);
      setAutoFocusInput(false);
      setPaletteOpen(true);
      const url = new URL(window.location.href);
      url.searchParams.set("v", String(nextIndex + 1));
      window.history.replaceState(null, "", url);
    },
    [seed],
  );

  const replayVariant = React.useCallback(() => {
    setDistance(SEED_DISTANCE);
    setDestination(null);
    setPaletteSeed(seed);
    setDrilledState(initialDrillFromSeed(seed));
    setAutoFocusInput(false);
    setPaletteOpen(true);
    setReplayCount((c) => c + 1);
  }, [seed]);

  const openPaletteWith = React.useCallback(
    (text: string) => {
      setDrilledState(null);
      setPaletteSeed(
        text === seed.query
          ? seed
          : {
              query: text,
              suggestions: [],
              highlightedCard: null,
              highlightedPrintings: null,
            },
      );
      setAutoFocusInput(true);
      setPaletteOpen(true);
      setReplayCount((c) => c + 1);
    },
    [seed],
  );

  const handleNavigateCard = React.useCallback(
    (selection: CardSelection) => {
      const recentEntry: Recent = {
        kind: "card",
        text: selection.card.name,
        card: selection.card,
      };
      setChosen(recentEntry);
      setRecent((prev) => [
        recentEntry,
        ...prev.filter((r) => !(r.kind === "card" && r.card.cardKey === selection.card.cardKey)),
      ]);
      setDestination({ selection, distance });
      setPaletteOpen(false);
    },
    [distance],
  );

  const handleChooseOther = React.useCallback((r: Recent) => {
    setChosen(r);
    setDestination(null);
    setDrilledState(null);
    setPaletteOpen(false);
  }, []);

  const handleBackToSearch = React.useCallback(() => {
    setDestination(null);
    setPaletteSeed(seed);
    setAutoFocusInput(false);
    setPaletteOpen(true);
    setReplayCount((c) => c + 1);
  }, [seed]);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target;
      const inField =
        target instanceof HTMLElement &&
        (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openPaletteWith(seed.query);
        return;
      }
      if (inField || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "d" || e.key === "D") {
        if (e.repeat) return;
        e.preventDefault();
        flipTheme();
      } else if (e.key === "/" && !paletteOpen) {
        e.preventDefault();
        openPaletteWith("");
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [openPaletteWith, seed.query, flipTheme, paletteOpen]);

  const activeVariant = VARIANT_OPTIONS[variantIndex] ?? VARIANT_OPTIONS[0]!;
  const variantKey = `${activeVariant.id}-${replayCount}`;

  return (
    <TooltipProvider delay={400}>
      <div className="flex min-h-dvh flex-col bg-background pb-20">
        <NavBar
          chosen={chosen}
          distance={distance}
          onDistance={handleDistanceChange}
          onOpen={(text) => openPaletteWith(text || seed.query)}
          onClear={() => {
            setChosen(undefined);
            setDestination(null);
            setDrilledState(null);
          }}
          onAdvanced={() => setAdvancedOpen(true)}
          anchorRef={anchorRef}
          advancedRef={advancedRef}
        />

        {destination ? (
          <main className="grow">
            <CardDetailPreview
              key={`${destination.selection.card.cardKey}-${destination.selection.displayPrinting.scryfallId}-${destination.selection.handoffMode}-${destination.selection.selectedShopSlug ?? ""}`}
              selection={destination.selection}
              distance={destination.distance}
              onBackToSearch={handleBackToSearch}
            />
          </main>
        ) : (
          <main className="mx-auto flex w-full max-w-6xl grow flex-col gap-8 px-5 py-8 sm:gap-10 sm:px-8 sm:py-10">
            <section aria-labelledby="explore-cards">
              <h1 id="explore-cards" className="mb-4 font-heading text-3xl font-semibold">
                Explore cards
              </h1>
              <ul data-proto="cards-grid">
                {cards.map((card) => (
                  <li key={card.name} className="min-w-0 snap-start">
                    <ButtonBase
                      type="button"
                      aria-haspopup="dialog"
                      aria-label={`Search for ${card.name}`}
                      data-proto="card-trigger"
                      onClick={() => openPaletteWith(card.name)}
                    >
                      {/* Original Scryfall image keeps artist and copyright line intact. */}
                      {/* oxlint-disable-next-line next-plugin/no-img-element */}
                      <img src={card.image} alt="" width={488} height={680} data-proto="card-art" />
                      <span className="flex flex-col gap-0.5">
                        <span
                          data-proto="card-title"
                          className="font-heading text-base font-semibold wrap-anywhere"
                        >
                          {card.name}
                        </span>
                        <span className="text-sm text-muted-foreground">{card.setName}</span>
                      </span>
                    </ButtonBase>
                  </li>
                ))}
              </ul>
            </section>
            <section aria-labelledby="local-shops" className="border-t border-border pt-6 sm:pt-8">
              <h2 id="local-shops" className="mb-4 font-heading text-2xl font-semibold">
                Local shops
              </h2>
              <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {shops.map((shop) => (
                  <li key={shop.slug}>
                    <a
                      href={shop.website}
                      className="group flex h-full items-start justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-card-foreground outline-offset-2 hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <div>
                        <h3 className="font-semibold group-hover:underline group-hover:underline-offset-3">
                          {shop.name}
                        </h3>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {shop.street}
                          <br />
                          {shop.city}, {shop.state}
                        </p>
                      </div>
                      <ArrowUpRightIcon
                        aria-hidden="true"
                        className="mt-1 size-4 shrink-0 text-muted-foreground"
                      />
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          </main>
        )}

        <footer className="border-t border-border">
          <div className="mx-auto flex max-w-6xl flex-col-reverse items-start justify-between gap-4 px-5 py-6 sm:flex-row sm:px-8">
            <div data-proto="footer-copy">
              <p>Card data and images from Scryfall.</p>
              <p className="mt-1">
                Local Cardboard is unofficial Fan Content permitted under the Fan Content Policy.
                Not approved/endorsed by Wizards. Portions of the materials used are property of
                Wizards of the Coast. ©Wizards of the Coast LLC.
              </p>
            </div>
            <ThemeSwitch shown={scheme.shown} flips={flips} onFlip={flipTheme} />
          </div>
        </footer>

        {activeVariant.id === "ledger" && (
          <VariantLedger
            key={variantKey}
            open={paletteOpen}
            seed={paletteSeed}
            recent={recent}
            distance={distance}
            autoFocusInput={autoFocusInput}
            initialDrilled={drilledState}
            onDrillStateChange={setDrilledState}
            onNavigate={handleNavigateCard}
            onChooseOther={handleChooseOther}
            onAdvanced={() => {
              setPaletteOpen(false);
              setAdvancedOpen(true);
            }}
            onClose={() => setPaletteOpen(false)}
          />
        )}

        {activeVariant.id === "tabs" && (
          <VariantTabs
            key={variantKey}
            open={paletteOpen}
            seed={paletteSeed}
            recent={recent}
            distance={distance}
            autoFocusInput={autoFocusInput}
            initialDrilled={drilledState}
            onDrillStateChange={setDrilledState}
            onNavigate={handleNavigateCard}
            onChooseOther={handleChooseOther}
            onAdvanced={() => {
              setPaletteOpen(false);
              setAdvancedOpen(true);
            }}
            onClose={() => setPaletteOpen(false)}
          />
        )}

        {activeVariant.id === "wide" && (
          <VariantWide
            key={variantKey}
            open={paletteOpen}
            seed={paletteSeed}
            recent={recent}
            distance={distance}
            autoFocusInput={autoFocusInput}
            initialDrilled={drilledState}
            onDrillStateChange={setDrilledState}
            onNavigate={handleNavigateCard}
            onChooseOther={handleChooseOther}
            onAdvanced={() => {
              setPaletteOpen(false);
              setAdvancedOpen(true);
            }}
            onClose={() => setPaletteOpen(false)}
          />
        )}

        {activeVariant.id === "inspect" && (
          <VariantInspect
            key={variantKey}
            open={paletteOpen}
            seed={paletteSeed}
            recent={recent}
            distance={distance}
            autoFocusInput={autoFocusInput}
            initialDrilled={drilledState}
            onDrillStateChange={setDrilledState}
            onNavigate={handleNavigateCard}
            onChooseOther={handleChooseOther}
            onAdvanced={() => {
              setPaletteOpen(false);
              setAdvancedOpen(true);
            }}
            onClose={() => setPaletteOpen(false)}
          />
        )}

        <AdvancedDialog open={advancedOpen} onOpenChange={setAdvancedOpen} />

        <ProtoPicker activeIndex={variantIndex} onSelect={selectVariant} onReplay={replayVariant} />
      </div>
    </TooltipProvider>
  );
}
