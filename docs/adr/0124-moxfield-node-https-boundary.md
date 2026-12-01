# Keep Moxfield requests in a dedicated transport

Moxfield issued Local Cardboard a private User-Agent for its deck API, while Scryfall and MTGJSON use the project’s public identification. A dedicated server transport checks that the private credential exists and confines it to the intended provider. A mode on a shared client could send one provider’s identifier to another.
