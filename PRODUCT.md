# Flume

Source: written from `README.md`, `Flume-Brand-Kit/README.md` and the app's own copy on 2026-12-05. It was not confirmed in an interview; correct anything that is off.

## What it is

Flume is a router in front of PREDICT pm-AMM prediction markets on Solana. Two channels trade against one pool:

- **Verified Channel**: people who prove once with World ID that they are one person. 0.00% effective entry fee, within per-person limits.
- **Public Channel**: everyone else, bots included. PREDICT's full 2%, plus a 0.25% to 1.00% skew surcharge on buys that push the pool further from 50/50.

The fees bots pay are routed to the pool's liquidity providers as the **LP Shield**, paid pro rata after a market resolves.

## Who uses it

- A trader deciding whether to place an order, who wants to see the fee before signing.
- A liquidity provider deciding whether a market behind Flume is worth depositing into.
- A judge or reviewer trying the product on devnet or in the local simulation.

## Surfaces

- Landing page (`/`): explains the two channels, the fee flows, the limits and the attack run.
- App: Trade, Arena, LP Shield, Stats. With no cluster configured it runs a local model with a test wallet.

## Brand commitments

- Brand Kit is binding. The palette is Ember, chosen by the owner on 2026-12-05 over Night Circuit: Porcelain `#FFF0D8` ground, Oxblood `#551C35` ink and wordmark, Vermilion `#BF4438` as the hot colour. Verified `#57D9A6` and Public `#FCC276` are the status colours. Be Vietnam Pro for text, Geist Mono for prices, fees and timers, the two-inlet symbol.
- "Verified Channel" and "Public Channel" stay visible as words wherever a colour marks the route.
- The owner's bar, in their words: no "AI slop". The reference for layout language is the Fabric Token landing page; identity stays Flume's own.

## What must stay true

- No invented customers, testimonials or metrics. Demonstration figures are labelled as a model run or an example market.
- The LP Shield returns part of LPs' loss to arbitrage; the copy never claims it removes the loss.
- The software is unaudited and says so.
