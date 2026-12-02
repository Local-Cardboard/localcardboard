"use client";

import * as React from "react";
import { ArrowUpRightIcon } from "lucide-react";
import { ButtonBase } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  Palette,
  useRecentlyViewed,
  barTextOf,
  type Anchor,
  type Recent,
} from "../search-palette/palette";
import { ThemeSwitch, fade, useScheme } from "../theme-switch/theme";
import { AdvancedDialog, NavBar, type Distance } from "./nav-bar";

type CardExample = { name: string; setName: string; image: string };
type ShopExample = {
  slug: string;
  name: string;
  street: string;
  city: string;
  state: string;
  website: string;
};

const HomeScreenBody = React.memo(function HomeScreenBody({
  cards,
  shops,
  onPickCard,
}: {
  cards: CardExample[];
  shops: ShopExample[];
  onPickCard: (name: string) => void;
}) {
  return (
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
                onClick={() => onPickCard(card.name)}
              >
                {/* The original Scryfall image includes the artist and copyright line. */}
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
  );
});

export function HomeScreenPrototype({
  cards,
  shops,
}: {
  cards: CardExample[];
  shops: ShopExample[];
}) {
  const scheme = useScheme();
  const [flips, setFlips] = React.useState(0);
  const flip = React.useCallback(() => {
    setFlips((n) => n + 1);
    fade(scheme.flip);
  }, [scheme.flip]);

  const [distance, setDistance] = React.useState<Distance>("25");
  const [advanced, setAdvanced] = React.useState(false);

  const [open, setOpen] = React.useState(false);
  const [openKey, setOpenKey] = React.useState(0);
  const [takingOver, setTakingOver] = React.useState(false);
  const [initial, setInitial] = React.useState({ text: "", select: false });
  const [chosen, setChosen] = React.useState<Recent>();
  const [anchor, setAnchor] = React.useState<Anchor>();
  const [advancedAnchor, setAdvancedAnchor] = React.useState<Anchor>();
  const { recent, add } = useRecentlyViewed();
  const anchorRef = React.useRef<HTMLDivElement>(null);
  const advancedRef = React.useRef<HTMLButtonElement>(null);

  const openWith = React.useCallback((text: string, select: boolean) => {
    const r = anchorRef.current?.getBoundingClientRect();
    const adv = advancedRef.current?.getBoundingClientRect();
    setAnchor(r && { top: r.top, left: r.left, width: r.width, height: r.height });
    setAdvancedAnchor(
      adv && { top: adv.top, left: adv.left, width: adv.width, height: adv.height },
    );
    setInitial({ text, select });
    setOpenKey((k) => k + 1);
    setTakingOver(true);
    setOpen(true);
  }, []);

  const clearChosen = React.useCallback(() => setChosen(undefined), []);
  const openAdvanced = React.useCallback(() => setAdvanced(true), []);
  const handleOpenChangeComplete = React.useCallback((isOpen: boolean) => {
    if (!isOpen) setTakingOver(false);
  }, []);

  const choose = React.useCallback(
    (r: Recent) => {
      add(r);
      setChosen(r);
    },
    [add],
  );

  const pickCard = React.useCallback((name: string) => openWith(name, true), [openWith]);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // React handles its events on the document too: leave keys the bar already took alone.
      if (e.defaultPrevented) return;
      const t = e.target;
      const inField =
        t instanceof HTMLElement &&
        (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openWith(chosen ? barTextOf(chosen) : "", true);
        return;
      }
      const inPopup = t instanceof Element && t.closest('[role="dialog"]');
      if (inField || inPopup || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      if (e.key === "d" || e.key === "D") {
        if (e.repeat) return;
        e.preventDefault();
        flip();
      } else if (e.key === "/") {
        e.preventDefault();
        openWith("", false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [openWith, chosen, flip]);

  return (
    <TooltipProvider delay={400}>
      <div className="flex min-h-dvh flex-col bg-background">
        <NavBar
          chosen={chosen}
          distance={distance}
          takingOver={takingOver}
          onDistance={setDistance}
          onOpen={openWith}
          onClear={clearChosen}
          onAdvanced={openAdvanced}
          anchorRef={anchorRef}
          advancedRef={advancedRef}
        />
        <HomeScreenBody cards={cards} shops={shops} onPickCard={pickCard} />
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
            <ThemeSwitch shown={scheme.shown} flips={flips} onFlip={flip} />
          </div>
        </footer>
        <Palette
          open={open}
          openKey={openKey}
          initial={initial.text}
          selectInitial={initial.select}
          distance={distance}
          anchor={anchor}
          advancedAnchor={advancedAnchor}
          recent={recent}
          onOpenChange={setOpen}
          onOpenChangeComplete={handleOpenChangeComplete}
          onChoose={choose}
          onAdvanced={openAdvanced}
        />
        <AdvancedDialog open={advanced} onOpenChange={setAdvanced} />
      </div>
    </TooltipProvider>
  );
}
