# Zenvoy simulator

A small city where scripted AI agents and visitors buy from three shops, all at once, first with sample data and then on testnet. Every movement on the page comes from an event;
the page always names its source (sample data, live testnet or a recording). The film-like scene script in `design/` is superseded.

- `design/`: the approved screens (open any file in a browser) and the generator that drew them in `design/source/`.
- `design/preview.html`: a rough moving version.
- `data/sim.py`: one simulated day, with invented prices and limits; results in `data/out/`.

The page itself is not built yet. Private while in development. No licence has been chosen.
