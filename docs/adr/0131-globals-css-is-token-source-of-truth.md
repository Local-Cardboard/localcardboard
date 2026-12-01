# Make CSS authoritative for executable design tokens

Paper cannot represent all the colour spaces, units or contrast overrides the site uses. The executable values in `src/app/globals.css` therefore settle token disagreements. The design guide records their rules and Paper mirrors the values it can represent, so lint and contrast tests check the same theme that players see.
