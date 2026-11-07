// PROTOTYPE (style exploration, #228). Sample data and the variant switcher.
// Shop counts and prices are made up; card images are Scryfall's, uncropped.
window.SAMPLE = {
  area: "Tulsa, 74103",
  radius: "25 mi",
  trending: [
    {
      name: "Sol Ring",
      shops: 9,
      from: "1.49",
      artist: "Hector Ortiz",
      img: "https://cards.scryfall.io/normal/front/f/c/fc817e07-c1f3-469f-9cf7-0945dea7400f.jpg?1793021181",
    },
    {
      name: "The One Ring",
      shops: 3,
      from: "54.00",
      artist: "Dan Frazier",
      img: "https://cards.scryfall.io/normal/front/b/d/bdd2c783-1483-490a-ae93-c4664a0a9564.jpg?1786128363",
    },
    {
      name: "Lightning Bolt",
      shops: 11,
      from: "0.89",
      artist: "Irina Nordsol",
      img: "https://cards.scryfall.io/normal/front/1/3/132dc07f-74e2-4bd7-bdb1-4f5d5253c7f2.jpg?1787678033",
    },
    {
      name: "Rhystic Study",
      shops: 4,
      from: "38.50",
      artist: "Serena Malyon",
      img: "https://cards.scryfall.io/normal/front/0/4/043b2d30-a40f-4d47-933b-80544512f9c2.jpg?1783914927",
    },
    {
      name: "Cyclonic Rift",
      shops: 6,
      from: "24.99",
      artist: "Minoru",
      img: "https://cards.scryfall.io/normal/front/6/5/65c6b4f4-2aef-4150-9a7f-70ca5f337766.jpg?1783903913",
    },
    {
      name: "Smothering Tithe",
      shops: 5,
      from: "17.25",
      artist: "Tyler Walpole",
      img: "https://cards.scryfall.io/normal/front/7/8/7839cdc8-0cc9-4a17-9642-fb23f6e0be06.jpg?1783907442",
    },
  ],
  commander: [
    "Arcane Signet",
    "Command Tower",
    "Swords to Plowshares",
    "Counterspell",
    "Cultivate",
    "Beast Within",
  ],
  // Crops of the working logo (logo.png, 828 × 831): Sev's three variations.
  crops: { wordmark: [18, 28, 792, 352], mascot: [58, 378, 352, 392], badge: [458, 378, 352, 344] },
};

(function () {
  const VARIANTS = [
    ["print-shop.html", "Print Shop"],
    ["ledger.html", "Ledger"],
    ["gallery.html", "Gallery"],
  ];
  if (new URLSearchParams(location.search).has("embed")) return;
  const here = location.pathname.split("/").pop();
  const i = VARIANTS.findIndex(([f]) => f === here);
  if (i < 0) return;
  const go = (d) => (location.href = VARIANTS[(i + d + VARIANTS.length) % VARIANTS.length][0]);
  const bar = document.createElement("div");
  bar.setAttribute("aria-label", "Prototype switcher");
  bar.style.cssText =
    "position:fixed;left:50%;bottom:calc(12px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:99;display:flex;align-items:center;gap:4px;padding:4px;border-radius:999px;background:#ffde59;color:#111;font:600 13px/1 system-ui;box-shadow:0 4px 16px rgba(0,0,0,.4)";
  const btn = (label, d) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText =
      "all:unset;cursor:pointer;width:44px;height:44px;display:grid;place-items:center;border-radius:999px";
    b.onclick = () => go(d);
    return b;
  };
  const name = document.createElement("span");
  name.textContent = `${i + 1}/3 · ${VARIANTS[i][1]}`;
  name.style.padding = "0 6px";
  bar.append(btn("←", -1), name, btn("→", 1));
  document.addEventListener("DOMContentLoaded", () => document.body.append(bar));
  addEventListener("keydown", (e) => {
    if (e.target.closest("input,textarea,[contenteditable]")) return;
    if (e.key === "ArrowLeft") go(-1);
    if (e.key === "ArrowRight") go(1);
  });
})();
