# Writing

## Terms

- Use the [glossary](../../GLOSSARY.md)'s terms in everything you write, including guides and code comments. Check its _Avoid_ lists. “Card” can mean a Magic card or a UI component, so name the part you mean.
- Flag conflicting meanings and agree on new terms with the maintainer. Record an agreed term in the glossary right away.
- Use “local pilot” when describing the rollout.
- Preserve shop names, locations and permanent slugs.

## People

- Refer to people by role in public guidance, code comments and test descriptions.
- Keep personal instructions out of tracked files.

## Guides and decisions

- When the maintainer settles a lasting decision during a change, record it in the guide it affects. Otherwise, say which guide needs updating.
- Verify link destinations and run `npm run check:guides`. Stage new files first so it can see them.
- Put a new rule in the guide for its topic. The root AGENTS.md holds only what every task needs.
- Keep one AGENTS.md, at the root. Codex and Antigravity don't load nested ones in sessions that start there.
