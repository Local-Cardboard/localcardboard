# Use TypeScript for the backend

Local Cardboard uses TypeScript for the backend, with Next.js hosting the HTTP API (`/api/suggest`) while the player-facing UI lives in a separate repository. A future web or mobile client can share the search logic written in TypeScript. Choosing Django would put that logic in a different language from the client.
