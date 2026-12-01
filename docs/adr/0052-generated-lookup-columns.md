# Derive lookup columns inside PostgreSQL

When the importer computed lookup fields, a formula change reached only printings whose Scryfall object happened to change later. PostgreSQL generated columns derive the fields from the stored object and apply a formula change to existing rows. Built-in expressions also keep the schema and the computation together.
