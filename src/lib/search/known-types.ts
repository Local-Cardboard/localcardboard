// The types Scryfall knows: its type catalogs (https://api.scryfall.com/catalog/<name>,
// fetched Oct 31, 2026; research note §2, "t: and the types Scryfall knows"). t: matches
// one of these as a whole type (t:land doesn't find a Lander) and any other word inside
// the type line (t:legend finds Legendary). We keep the list here rather than load it:
// search never asks Scryfall (decision 58). A new set's new types are added by hand; till
// then t: finds them inside longer words too, as it did before #101.
const CATALOGS = [
  // card-types (19)
  `Artifact, Battle, Boss, Conspiracy, Creature, Dungeon, Emblem, Enchantment, Event,
  Hero, Instant, Kindred, Land, Phenomenon, Plane, Planeswalker, Scheme, Sorcery,
  Vanguard`,
  // supertypes (7)
  `Basic, Elite, Legendary, Ongoing, Snow, Token, World`,
  // artifact-types (20)
  `Attraction, Blood, Bobblehead, Book, Clue, Contraption, Equipment, Food,
  Fortification, Gold, Incubator, Infinity, Junk, Map, Powerstone, Stone, Terminus,
  Treasure, Vehicle, Spacecraft`,
  // battle-types (1)
  `Siege`,
  // creature-types (377)
  `Advisor, Aenar, Aetherborn, Alien, Ally, Andorian, Android, Angel, Antelope, Ape,
  Archer, Archon, Armadillo, Army, Artificer, Assassin, Assembly-Worker, Astartes,
  Atog, Aurochs, Automaton, Avatar, Azra, Badger, Bajoran, Balloon, Barbarian, Bard,
  Basilisk, Bat, Bear, Beast, Beaver, Beeble, Beholder, Berserker, Betazoid, Bird,
  Bison, Blinkmoth, Boar, Bolian, Borg, Brainiac, Brikar, Bringer, Brushwagg, C'tan,
  Caitian, Camarid, Camel, Capybara, Cardassian, Caribou, Carrier, Cat, Centaur,
  Chicken, Child, Chimera, Citizen, Cleric, Clown, Cockatrice, Construct, Coward,
  Coyote, Crab, Crocodile, Custodes, Cyberman, Cyclops, Dalek, Dauthi, Demigod, Demon,
  Denobulan, Deserter, Detective, Devil, Dinosaur, Djinn, Doctor, Dog, Dragon, Drake,
  Dreadnought, Drix, Drone, Druid, Dryad, Dwarf, Echidna, Edosian, Efreet, Egg,
  El-Aurian, Elder, Eldrazi, Elemental, Elephant, Elf, Elk, Employee, Eternal,
  Excalbian, Eye, Faerie, Ferengi, Ferret, Fish, Flagbearer, Fox, Fractal, Frog,
  Fungus, Gamer, Gamma, Gargoyle, Germ, Giant, Giraffe, Gith, Glimmer, Gnoll, Gnome,
  Goat, Goblin, God, Golem, Gorgon, Gorn, Graveborn, Gremlin, Griffin, Guest, Hag,
  Halfling, Hamster, Harpy, Head, Hedgehog, Hellion, Hero, Hippo, Hippogriff, Hirogen,
  Homarid, Homunculus, Horror, Horse, Human, Hydra, Hyena, Illusion, Illyrian, Imp,
  Incarnation, Inhuman, Inkling, Inquisitor, Insect, Jackal, Jellyfish, Jem'Hadar,
  Juggernaut, Kangaroo, Kavu, Kelpien, Kirin, Kithkin, Klingon, Knight, Kobold, Kor,
  Kraken, Kree, Kwejian, Lamia, Lammasu, Lanthanite, Leech, Lemur, Leviathan, Lhurgoyf,
  Licid, Lizard, Llama, Lobster, Manticore, Masticore, Medusan, Melkotian, Mercenary,
  Merfolk, Metathran, Mindless-One, Minion, Minotaur, Mite, Mole, Monger, Mongoose,
  Monk, Monkey, Moogle, Moonfolk, Mount, Mouse, Mutant, Myr, Mystic, Na'kuhl, Naga,
  Nautilus, Necron, Nephilim, Nightmare, Nightstalker, Ninja, Noble, Noggle, Nomad,
  Nymph, Ocampa, Octopus, Officer, Ogre, Ooze, Orb, Orc, Orgg, Orion, Otter, Ouphe, Ox,
  Oyster, Pangolin, Peasant, Pegasus, Pentavite, Performer, Pest, Phelddagrif, Phoenix,
  Phyrexian, Pilot, Pincher, Pirate, Plant, Platypus, Porcupine, Possum, Praetor,
  Primarch, Prism, Processor, Q, Qu, Rabbit, Raccoon, Ranger, Rat, Rebel, Reflection,
  Reveler, Rhino, Rigger, Robot, Rogue, Romulan, Rukh, Sable, Salamander, Samurai,
  Sand, Saproling, Satyr, Scarecrow, Scientist, Scion, Scorpion, Scout, Sculpture,
  Seal, Serf, Serpent, Servo, Shade, Shaman, Shapeshifter, Shark, Sheep, Shi'ar, Siren,
  Skeleton, Skrull, Skunk, Slith, Sliver, Sloth, Slug, Snail, Snake, Soldier, Soltari,
  Sorcerer, Spawn, Specter, Spellshaper, Sphinx, Spider, Spike, Spirit, Splinter,
  Sponge, Spy, Squid, Squirrel, Starfish, Surrakar, Survivor, Symbiote, Synth,
  Talaxian, Talosian, Tamarian, Teddy, Tellarite, Tentacle, Tetravite, Thalakos,
  Tholian, Thopter, Thrull, Tiefling, Time Lord, Tosk, Toy, Treefolk, Tribble, Trill,
  Trilobite, Triskelavite, Troll, Turtle, Tyranid, Unicorn, Urzan, Utrom, Vampire,
  Varmint, Vau-N'Akat, Vedalken, Villain, Volver, Vorta, Vulcan, Wall, Walrus, Warlock,
  Warrior, Weasel, Weird, Werewolf, Whale, Wizard, Wolf, Wolverine, Wombat, Worm,
  Wraith, Wurm, Xindi, Yeti, Zombie, Zubera`,
  // enchantment-types (13)
  `Aura, Background, Cartouche, Case, Class, Curse, Plan, Role, Room, Rune, Saga, Shard,
  Shrine`,
  // land-types (18)
  `Cave, Cloud, Desert, Forest, Gate, Island, Lair, Locus, Mine, Mountain, Sphere,
  Plains, Planet, Power-Plant, Swamp, Tower, Town, Urza's`,
  // planeswalker-types (99)
  `Abian, Ajani, Aminatou, Angrath, Arlinn, Arzakon, Ashiok, B.O.B., Bahamut, Basri,
  Bolas, Calix, Chandra, Comet, Dack, Dakkon, Daretti, Davriel, Deb, Dellian, Dihada,
  Domri, Dovin, Duck, Dungeon, Dyfed, Ellywick, Elminster, Elspeth, Ersta, Estrid,
  Feroz, Freyalise, Garruk, Gideon, Greensleeves, Grist, Guff, Huatli, Inzerva, Jace,
  Jared, Jaya, Jeska, Kaito, Karn, Kasmina, Kaya, Kiora, Koth, Liliana, Lolth, Lukka,
  Luxior, Master, Minsc, Monopoly, Mordenkainen, Nahiri, Narset, Niko, Nissa, Nixilis,
  Oko, Quintorius, Ral, Rowan, Saheeli, Samut, Sarkhan, Serra, Sifa, Sivitri, Sorin,
  Svega, Szat, Tamiyo, Tasha, Teferi, Teyo, Tezzeret, Thomil, Tibalt, Tyvar, Ugin,
  Urza, Venser, Vivien, Vraska, Vronos, Wanderer, Will, Windgrace, Worzel, Wrenn,
  Xenagos, Yanggu, Yanling, Zariel`,
  // spell-types (6)
  `Adventure, Arcane, Chorus, Lesson, Omen, Trap`,
];

const KNOWN_TYPES = new Set(
  CATALOGS.flatMap((catalog) => catalog.split(/,\s*/)).map((type) => type.toLowerCase()),
);

// Scryfall's one known type that finds others too: t:urza finds Urza's lands and the
// Urzan Automaton token, though t:"urza's" and t:urzan find only their own (Oct 31,
// 2026).
const ALSO_FOUND: Record<string, string[]> = { urza: ["urza's", "urzan"] };

// The types the value names, if Scryfall knows it as a type, whatever its capitals and
// however many spaces it has (t:"time  lord" is Time Lord), lower-cased; else none.
export function knownTypes(value: string): string[] {
  const type = value.replace(/\s+/g, " ").trim().toLowerCase();
  if (!KNOWN_TYPES.has(type)) return [];
  return [type, ...(ALSO_FOUND[type] ?? [])];
}
