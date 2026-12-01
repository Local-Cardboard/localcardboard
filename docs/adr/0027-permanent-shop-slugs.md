# Keep a shop’s slug when it changes name

The shop import matches an incoming shop to its existing row by slug, and search accepts that slug as a shop identifier. The slug is set from the common name and city once, so a later name change updates the same shop and existing searches can still find it.
