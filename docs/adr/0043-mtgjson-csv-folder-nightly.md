# Stream MTGJSON’s CSV price and identifier files

The listed JSON downloads put the data on a single line, and the complete identifiers line exceeded the size of a Node string. The price import uses MTGJSON’s CSV folder so it can stream both feeds in bounded memory. It uses the build date to recognize a newer snapshot because the checksum can change even if no price moves.
