"use client";

import type { CardFound, PrintingSummary } from "@localcardboard/contracts";
import { createContext, type ReactNode, useContext, useState } from "react";
import {
  type FilterName,
  type Filters,
  filterOptions,
  matchingShops,
  NO_FILTERS,
  type Sort,
  SORTS,
} from "./listings";

export type ShopContact = { phone: string | null; address: string };

/** A printing in the modal's list. The API also sends its listings, which the website doesn't use. */
export type ModalPrinting = Omit<PrintingSummary, "listings">;
type ModalCard = Pick<
  CardFound["card"],
  | "cardKey"
  | "name"
  | "typeLine"
  | "manaCost"
  | "power"
  | "toughness"
  | "loyalty"
  | "defense"
  | "oracleText"
>;
type ModalCardPrinting = Pick<
  CardFound["printing"],
  | "scryfallId"
  | "setCode"
  | "collectorNumber"
  | "releasedAt"
  | "language"
  | "setName"
  | "setSymbol"
  | "setType"
  | "rarity"
  | "layout"
  | "legalities"
  | "finishes"
  | "marketPrices"
  | "artist"
  | "flavorText"
  | "images"
>;
type ModalFace = Pick<
  CardFound["faces"][number],
  | "name"
  | "typeLine"
  | "manaCost"
  | "power"
  | "toughness"
  | "loyalty"
  | "defense"
  | "oracleText"
  | "artist"
  | "flavorText"
  | "image"
>;
/** What the card modal reads for one card, leaving out fields the site never shows (such as rulings). */
export type CardDetails = {
  card: ModalCard;
  printing: ModalCardPrinting;
  faces: ModalFace[];
  shops: CardFound["shops"];
  coverage: CardFound["coverage"];
  printings: ModalPrinting[];
  nextCursor: CardFound["nextCursor"];
};

export type CardModalProps = {
  /** Shown until the card's own details arrive. */
  name?: string;
  /** The result tile's card image, if it pictures the selected printing. It shows until the large one is here. */
  picture?: string;
  /** The large card image to load next, once the selected printing's is here. */
  nextPicture?: string;
  /**
   * The last details that loaded. They can belong to the printing the player just left, so the
   * card stays readable while the next one loads.
   */
  details?: CardDetails;
  /** Every printing loaded so far. */
  printings: ModalPrinting[];
  /** There are printings still to load. */
  more?: boolean;
  /** Load more printings. */
  onMore?: () => void;
  /** The selected printing's ID. */
  printing?: string;
  /** "gone" means the card exists but the printing doesn't. "missing" means neither does. */
  status: "ready" | "loading" | "failed" | "gone" | "missing";
  /** Why it failed, in the API's words. */
  message?: string;
  onRetry: () => void;
  onPrintingChange: (id: string) => void;
  /** How to reach each shop, by slug. */
  contacts?: Record<string, ShopContact>;
  /** This printing's own link, to copy. Leave out locations, filters and searches. */
  link: string;
  /** Another way to find the card, for a link that leads nowhere. */
  search?: ReactNode;
  /** Runs once the modal has finished closing. Go back to the page's own link here. */
  onClose: () => void;
};

const SORT_KEY = "card-modal-sort";
/** Browsers that block site storage throw on any use of it. The sort then lasts until the modal closes. */
function savedSort(): Sort {
  try {
    return SORTS.find((one) => one === localStorage.getItem(SORT_KEY)) ?? "shop";
  } catch {
    return "shop";
  }
}
function saveSort(sort: Sort) {
  try {
    localStorage.setItem(SORT_KEY, sort);
  } catch {
    // It still applies while the modal is open.
  }
}

type Face = Pick<
  CardFound["faces"][number],
  | "name"
  | "typeLine"
  | "manaCost"
  | "oracleText"
  | "flavorText"
  | "artist"
  | "power"
  | "toughness"
  | "loyalty"
  | "defense"
>;

/** The faces one picture shows. A split card has two on its only side. */
function facesOn({ card, printing, faces }: CardDetails, side: number): Face[] {
  if (faces.length === 0) {
    return [{ ...card, artist: printing.artist, flavorText: printing.flavorText }];
  }
  if (printing.images.length < 2) return faces;
  return faces.slice(printing.images[side]?.face, printing.images[side + 1]?.face);
}

function useModal(props: CardModalProps & { details: CardDetails }) {
  const { details, printing, printings } = props;
  const [filters, setFilters] = useState(NO_FILTERS);
  // Only ever runs in the browser, because the modal renders in a portal.
  const [sort, setSortState] = useState(savedSort);
  const [turned, setTurned] = useState(false);

  /** The selected printing's details, or nothing until they load. */
  const current = details.printing.scryfallId === printing ? details : undefined;
  // The side stays turned while browsing, and one-sided printings ignore it.
  const side = turned && details.printing.images.length > 1 ? 1 : 0;

  return {
    ...props,
    current,
    selected: printings.find(({ scryfallId }) => scryfallId === printing),
    side,
    turn: () => setTurned(!turned),
    faces: facesOn(details, side),
    filters,
    filtering: Object.values(filters).some((values) => values.length > 0),
    options: filterOptions(current?.shops ?? [], current?.printing.finishes ?? [], filters),
    toggle: (name: FilterName, value: string) =>
      setFilters((old: Filters) => ({
        ...old,
        [name]: old[name].includes(value)
          ? old[name].filter((one) => one !== value)
          : [...old[name], value],
      })),
    clear: () => setFilters(NO_FILTERS),
    sort,
    setSort: (next: Sort) => {
      saveSort(next);
      setSortState(next);
    },
    shops: matchingShops(current?.shops ?? [], filters, sort),
  };
}

const Context = createContext<ReturnType<typeof useModal> | null>(null);

export function CardProvider({
  children,
  ...props
}: CardModalProps & { details: CardDetails; children: ReactNode }) {
  return <Context value={useModal(props)}>{children}</Context>;
}

export function useCard() {
  const value = useContext(Context);
  if (!value) throw new Error("Put this inside <CardProvider>");
  return value;
}
