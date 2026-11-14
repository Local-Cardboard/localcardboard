"use client";

import { useRef, useState } from "react";
import {
  FILTER_SETS,
  LONGEST_NAME,
  STRESS_SYNTAX,
  TWO_FACED_NAME,
  filterSet,
} from "@/app/preview/search-bar-samples";
import { SearchBar } from "@/components/search-bar/SearchBar";
import { siteFont } from "@/components/site-font";
import styles from "./harness.module.css";
import { TYPING, play } from "./typing";

// The search bar Ronny kept (docs/agents/design.md § Designing a component,
// step 2), on a page for trying it with hard content. The picker is gone:
// nothing is left to flip. The component itself is in src/components/search-bar,
// and /preview shows it one frame per state.
//
// How it got here (Nov 9), each round a riff on Ronny's pick from the one before:
// 1. Gives way, Wraps, Chips → Chips: the bar holds only what was typed; the
//    advanced filters sit outside it, in plain words.
// 2. Row, Wrapped, Tray, Summary → Summary: the filters take one quiet line.
// 3. Line, Floats, Attached, Button → Floats: the line opens over the page, so
//    nothing below moves.
// 4. Floats, Bricks, Swap, Note → Note: the panel is for reading the filters,
//    as text, not chips.
// 5. Sentence, Ledger, Outline → Ledger: Scryfall's syntax shown readably
//    ("t:creature" as "Type: Creature") in a two-column table, with AND / OR /
//    NOT as small capitals. Ronny: "that is the look I'm going for."
// 6. Count, Values, First row, Peek → First row, kept: the line under the bar
//    is the ledger's first row ("Type: Creature AND Legendary") and "+4 more".
//
// The font (design.md: picked on the search bar). Twelve were tried: the system
// font, Geist, Figtree, Instrument Sans, Bricolage Grotesque, Familjen Grotesk,
// Funnel Sans, Atkinson Hyperlegible Next, Barlow, DM Mono, Special Elite and
// Projekt Blackbird. Ronny picked Bricolage Grotesque, then its width from six
// steps between 100% and 87.5%: 95%. At 100% it was the widest of the twelve;
// at 95% the two-faced Garruk name fits one line at 375px. 85% was "too squeezed".
// 7. Starting to type, four rounds: Deal, Handoff, Pulse → Handoff (the words
//    "Search cards" answer the first letter); Lift, Push, Wipe, Scatter → Lift;
//    Original, Tuned, Rotate, Crumble, Vanish (from Aceternity UI's "Placeholders
//    and Vanish Input", which Ronny brought) → Original; Back 15, Back 5, Through
//    15, Through 5 → Through 15, kept: the words leave 15px upward and come
//    back up from 15px below, 300ms at a constant speed.
// 8. Nov 13: "Search cards", after a council round: Now, Gentle, Hold + blur,
//    Instant → Instant: keys never move the words; the clear button fades
//    them back in.

// DESIGN.md § Known hard content, the lines that fit a search bar.
const SAMPLES = [
  { label: "Empty", text: "" },
  { label: "Sol Ring", text: "Sol Ring" },
  { label: "Long typed syntax", text: STRESS_SYNTAX },
  { label: "Two-faced name", text: TWO_FACED_NAME },
  { label: "Longest name", text: LONGEST_NAME },
];

// Real card names with accents, digits and look-alike letters (I, l, 1), the
// two-faced and longest names, and prices from cents to thousands.
const SPECIMEN_NAMES = [
  "Sol Ring",
  "Lim-Dûl’s Vault",
  "Jötun Grunt",
  "Dandân",
  "Illusionary Mask",
  "Ill-Gotten Gains",
  "Llanowar Elves",
  "Borrowing 100,000 Arrows",
  TWO_FACED_NAME,
  LONGEST_NAME,
];
const SPECIMEN_PRICES = ["$0.25", "$1.11", "$14.99", "$1,111.00", "$24,999.99"];

export function Harness() {
  const [text, setText] = useState("");
  // Which sample set the round button turns on, and whether it's on.
  const [setKey, setSetKey] = useState("and-or");
  const [on, setOn] = useState(true);
  // Search isn't wired up here, so Enter pretends: it "loads" for a moment, then "finds".
  const [status, setStatus] = useState<"idle" | "searching" | "found">("idle");

  const filters = on ? filterSet(setKey) : [];
  // The typing being played into the bar, if any; a new one stops the last.
  const playing = useRef(0);
  const phone = useRef<HTMLDivElement>(null);

  return (
    <div className={styles.page}>
      {/* The phone: 375px, dark ground. Parts not designed yet are labelled boxes. */}
      <div
        ref={phone}
        className={styles.phone}
        data-frame="Phone"
        style={siteFont}
        // An edit of one's own (typing, pasting, cutting, dropping) stops a
        // typing sample that is playing; the sample's own edits are synthetic.
        onInput={(e) => {
          if (e.nativeEvent.isTrusted) playing.current++;
        }}
      >
        <div className={styles.box} style={{ height: 56 }}>
          Top bar
        </div>
        <div className={styles.searchArea}>
          <SearchBar
            value={text}
            onChange={(next) => {
              setText(next);
              setStatus("idle");
            }}
            onSearch={() => {
              setStatus("searching");
              setTimeout(() => setStatus("found"), 1200);
            }}
            status={status}
            filters={filters}
            onClearFilters={() => setOn(false)}
            onUndoClear={() => setOn(true)}
            onAdvancedSearch={() => setOn(!on)}
          />
        </div>
        <div className={styles.box} style={{ height: 480, margin: "0 16px" }}>
          Trending shelf
        </div>
      </div>

      {/* Not a design: the text the rest of the site will have to set, in the site's font. */}
      <p className={styles.label}>
        <strong>Hard text in the site&rsquo;s font</strong> (a specimen, not a design)
      </p>
      <div className={styles.specimen} style={siteFont}>
        <ul>
          {SPECIMEN_NAMES.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
        <ul className={styles.prices}>
          {SPECIMEN_PRICES.map((price) => (
            <li key={price}>{price}</li>
          ))}
        </ul>
        <p className={styles.lookalikes}>Il1 O0 rn m 5S 8B</p>
        <p>
          <strong>Semibold 600.</strong> Regular 400.{" "}
          <span className={styles.small}>
            Brick &amp; Board Games and Cards · 2.4&nbsp;mi · 2h ago
          </span>
        </p>
      </div>

      <div className={styles.label}>
        <p>
          <strong>Filters to try</strong>
        </p>
        <div className={styles.samples}>
          <button type="button" aria-pressed={!on} onClick={() => setOn(false)}>
            None
          </button>
          {FILTER_SETS.map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={on && s.key === setKey}
              onClick={() => {
                setSetKey(s.key);
                setOn(true);
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
        <p>
          <strong>Typed text to try</strong>
        </p>
        <div className={styles.samples}>
          {SAMPLES.map((s) => (
            <button
              key={s.label}
              type="button"
              onClick={() => {
                // A chosen text stops a typing sample that is playing.
                playing.current++;
                setText(s.text);
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
        <p>
          <strong>Typing to try</strong> (played into the bar, to watch the icon)
        </p>
        <div className={styles.samples}>
          {TYPING.map((t) => (
            <button
              key={t.label}
              type="button"
              onClick={() => {
                const input = phone.current?.querySelector<HTMLInputElement>('input[name="q"]');
                if (!input) return;
                const id = ++playing.current;
                void play(input, t.steps, () => playing.current === id);
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
        <p>
          Advanced search isn&rsquo;t designed yet, so the round button just turns the chosen sample
          filters on and off.
        </p>
      </div>
    </div>
  );
}
