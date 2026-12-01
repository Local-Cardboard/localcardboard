# Send browser requests to the site and provider requests through the server

Autocomplete requests for successive keystrokes must not queue behind one another as Server Actions would. Client components can fetch the site’s own routes, while server modules use the shared HTTP policy for upstream requests. The client directive distinguishes the two because server and browser modules can live in the same folder.

## Considered Options

The original browser exception allowed fetch without restricting its destination. That would let a browser contact a provider outside the server’s identification and pacing rules.
