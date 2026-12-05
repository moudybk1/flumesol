---
name: Flume
description: Two channels. One pool. A light, flat poster system in Flume's Ember colours.
colors:
  oxblood: "#551c35"
  oxblood-raised: "#6b2a45"
  vermilion: "#bf4438"
  porcelain: "#fff0d8"
  rose: "#e8c6cd"
  mint: "#57d9a6"
  amber: "#fcc276"
  blush: "#f4a590"
  mint-soft: "#cfeedd"
  amber-soft: "#fbd9a5"
  blush-soft: "#fbd3c5"
  canvas: "#fff0d8"
  panel: "#fffaf0"
  raised: "#f8e2c0"
  line: "#e6ceab"
  ink: "#551c35"
  dim: "#774557"
  faint: "#845767"
  verified: "#0c6b4b"
  public: "#85490a"
  danger: "#a32a1e"
typography:
  display:
    fontFamily: "Be Vietnam Pro, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(2.5rem, 9.4vw, 6rem)"
    fontWeight: 700
    lineHeight: 0.98
    letterSpacing: "-0.035em"
  headline:
    fontFamily: "Be Vietnam Pro, ui-sans-serif, system-ui, sans-serif"
    fontSize: "2.25rem"
    fontWeight: 700
    lineHeight: 1.12
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Be Vietnam Pro, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 700
    lineHeight: 1.5
  body:
    fontFamily: "Be Vietnam Pro, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.625
  body-app:
    fontFamily: "Be Vietnam Pro, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.43
  label:
    fontFamily: "Be Vietnam Pro, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.25
  number:
    fontFamily: "Geist Mono, ui-monospace, SF Mono, Menlo, monospace"
    fontSize: "0.875rem"
    fontWeight: 400
    letterSpacing: "-0.01em"
    fontFeature: "\"lnum\", \"tnum\""
  number-hero:
    fontFamily: "Geist Mono, ui-monospace, SF Mono, Menlo, monospace"
    fontSize: "3rem"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "-0.04em"
    fontFeature: "\"lnum\", \"tnum\""
rounded:
  badge: "6px"
  xs: "8px"
  field: "10px"
  notice: "12px"
  panel: "14px"
  block: "16px"
  pill: "999px"
spacing:
  gap: "16px"
  gap-lg: "20px"
  panel: "16px"
  panel-lg: "24px"
  gutter: "20px"
  gutter-lg: "32px"
  section: "48px"
  section-lg: "80px"
components:
  button-primary:
    backgroundColor: "{colors.oxblood}"
    textColor: "{colors.porcelain}"
    rounded: "{rounded.pill}"
    padding: "6px 20px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.vermilion}"
    textColor: "{colors.porcelain}"
  button-primary-active:
    backgroundColor: "{colors.oxblood-raised}"
    textColor: "{colors.porcelain}"
  button-primary-disabled:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.faint}"
  button-primary-on-dark:
    backgroundColor: "{colors.porcelain}"
    textColor: "{colors.oxblood}"
  button-primary-on-dark-hover:
    backgroundColor: "{colors.amber}"
    textColor: "{colors.oxblood}"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "6px 20px"
    height: "44px"
  button-quiet-hover:
    backgroundColor: "{colors.raised}"
  panel:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
    padding: "16px"
  field:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.field}"
    padding: "0 14px"
    height: "48px"
  field-hover:
    backgroundColor: "{colors.canvas}"
  field-invalid:
    backgroundColor: "{colors.blush-soft}"
  chip-verified:
    backgroundColor: "{colors.mint}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "3px 10px"
  chip-public:
    backgroundColor: "{colors.amber}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "3px 10px"
  chip-state:
    backgroundColor: "{colors.blush}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "3px 10px"
  chip-blocked:
    backgroundColor: "{colors.vermilion}"
    textColor: "{colors.porcelain}"
    rounded: "{rounded.pill}"
    padding: "3px 10px"
  segment-selected:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.porcelain}"
    rounded: "{rounded.pill}"
    height: "36px"
  marker:
    backgroundColor: "{colors.vermilion}"
    textColor: "{colors.porcelain}"
  badge-number:
    backgroundColor: "{colors.amber}"
    textColor: "{colors.ink}"
    rounded: "{rounded.badge}"
    size: "40px"
  notice:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.dim}"
    rounded: "{rounded.notice}"
    padding: "12px 14px"
---

# Design System: Flume

## Overview

**Creative North Star: "The Flat Poster"**

Flume is drawn as a friendly flat poster, read at a laptop in daylight. The ground is Porcelain, the Brand Kit's Ember ground; everything written or outlined is Oxblood; Vermilion is the one hot colour, and blush, amber and mint appear as flat fields that own whole regions, a feature block, a call-to-action panel, a result tile, a chip. This world replaced a dark plum trading terminal with 2px corners and hairlines, and that near-black dashboard with one neon accent is the one look it refuses.

The same parts build both registers. The landing page is loose: a centred uppercase hero, numbered rows that alternate sides with product UI sitting on a flat colour block, one oxblood statement section, one vermilion panel to close. The app is dense: warm-white outlined panels in a three-column grid, label-and-figure rows on hairlines, mono figures everywhere a trader compares numbers. Nothing changes material between them; only spacing and type size do.

There is no depth. Shapes are separated by a 1.5px oxblood outline or by a change of flat colour, never by shadow, gradient, glow or blur. The brand's two-inlet symbol is the only illustration, outlined in the same oxblood, and the Ember logos sit straight on the porcelain ground with nothing behind them.

**Key Characteristics:**
- Porcelain ground, Oxblood ink, Vermilion as the one hot colour
- Warm-white panels with a 1.5px oxblood outline; inner dividers are pale hairlines
- Full pill buttons, segmented pills and filled chips
- Uppercase bold display lines with one word on a flat marker block
- Geist Mono, tabular, for every price, fee, timer and address
- Channel colour never appears without the words "Verified Channel" or "Public Channel"

## Colors

The Brand Kit's Ember palette (Porcelain, Oxblood, Vermilion) plus the kit's Verified and Public status colours, with blush as a light tint of vermilion.

### Primary
- **Oxblood** (`oxblood`, `ink`): all text and every outline, the primary button, selected segments and tabs, the price bar's fill, the one dark statement section, and a marker block when a second one is needed. In the symbol it is the Verified inlet. `oxblood-raised` is the primary button's pressed step.
- **Vermilion** (`vermilion`): the hot colour. The default marker block, the primary button's hover, the closing call-to-action panel, a feature row's field, the text selection, the caret, link underlines, the "blocked" chip, the control pool's chart line. In the symbol it is the Public inlet. Text on it is porcelain.

### Secondary
- **Verified Mint** (`mint`): the Verified Channel wherever a route is marked in the app (channel chips, the channel bar), and the protected result: the Flume LPs tile, money returned to the trader, a live-on-devnet chip. `mint-soft` is its selected or informational wash and the judge panel's fill; `verified` is the same role as text on a light surface.
- **Public Amber** (`amber`): the Public Channel, and the LP Shield's colour: its share in fee bars, its result tile, the LP step badges. Also "missing" in the setup checklist and the primary button's hover on a dark region. `amber-soft` is its wash; `public` is its text form.

### Tertiary
- **Blush** (`blush`): vermilion made light enough to carry ink text. "Simulation", "Simulated market" and "Model run" chips, the control pool's result tile, the control figure written on oxblood. `blush-soft` backs the selected market card, invalid fields and danger notices; `danger` is error text.

### Neutral
- **Porcelain** (`porcelain`, `canvas`): the page, a field's hover fill, the chart's block inside the oxblood section, and all text on oxblood and vermilion.
- **Warm White** (`panel`): cards, fields, menus, the segmented switch, quiet buttons that sit in the app header.
- **Raised Porcelain** (`raised`): hover fill, neutral notices, the simulation strip and simulation-only panels, skeletons, disabled primary buttons, the "other" share in fee bars.
- **Hairline** (`line`): dividers inside a panel and under the app header, and the scrollbar thumb. Never an outer outline.
- **Dim** (`dim`) and **Faint** (`faint`): secondary text and hints on light surfaces. **Rose** (`rose`) is secondary text on oxblood.

### Named Rules
**The Flat Field Rule.** A colour is a solid fill. No gradients, no glow, no translucency on a field. Text on amber, mint, blush and the three washes is ink; text on oxblood and vermilion is porcelain.

**The Words With Colour Rule.** A channel colour always carries its name. Chips read "Verified Channel" or "Public Channel" with an icon. Below `sm` the header chip is hidden and the trade ticket names the channel instead.

**The Two Colour Sets Rule.** Oxblood and vermilion mark the two inlets only where the symbol itself is drawn (the landing hero figure and its two chips). Everywhere a route is marked in the app, the status pair is used: mint for verified, amber for public.

**The Dark Region Rule.** An oxblood or vermilion region is declared once and its contents flip to suit it: text and the focus ring become porcelain, the primary button inverts to porcelain with oxblood text (hover amber), the quiet button is outlined and written in porcelain.

## Typography

**Display Font:** Be Vietnam Pro (with ui-sans-serif, system-ui)
**Body Font:** Be Vietnam Pro, weights 400, 500, 600, 700
**Label/Mono Font:** Geist Mono (with ui-monospace, SF Mono, Menlo)

**Character:** One friendly geometric sans does everything written, set heavy and tight when it shouts and plain when it explains. The mono is reserved for quantities, so a figure is recognisable as a figure before it is read.

### Hierarchy
- **Display** (700, uppercase, -0.035em, line-height 0.98): the landing hero at `clamp(2.5rem, 9.4vw, 6rem)`; section statements step down to clamps topping out at 4rem (the not-found page), 3.75rem, 3.5rem, 3rem (Arena and Stats page titles) and 2.75rem (the oxblood statement, line-height 1.08).
- **Headline** (700, sentence case, -0.025em): feature-row titles at 1.75rem rising to 2.25rem (line-height 1.12); market titles in the app at 1.5rem rising to 2rem (line-height 1.1).
- **Title** (700, 1rem): the heading of every app panel ("Pool", "Router ledger", "Markets").
- **Body** (400, 1rem, line-height 1.625 on the landing page; 0.875rem in the app): explanatory copy in `dim`, capped between 30rem and 40rem on the landing page and 60 to 70ch in the app. The hero paragraph is 1.125rem.
- **Label** (0.75rem; 600 in chips and switches, 400 for hints and captions): chips, hints under a row label, table headers, footers. Sentence case, no tracking.
- **Number** (Geist Mono, lining tabular figures, -0.01em): every price, fee, balance, timer and address, right-aligned in rows and tables. Hero prices are 600 at 2.25rem rising to 3rem with -0.04em; result figures are 600 at 1.5rem.

### Named Rules
**The Mono Means Quantity Rule.** Geist Mono is used for figures a reader compares and for identifiers, with tabular lining numerals and the same decimal precision down a column. It is never used for prose or headings.

**The Marker Rule.** A display line may set one word on a flat marker block: a tight inline block, vermilion with porcelain text by default, or oxblood with porcelain text, or amber with ink text. One marked word per sentence; the hero marks one word per line, the first in vermilion and the second in oxblood. On the vermilion panel the marker is oxblood.

**The Capitals Rule.** Uppercase belongs to display lines and to the "Shared pool" label drawn inside the hero symbol. Panel titles, labels, chips, buttons and table headers are sentence case.

## Layout

Two containers. The landing page is a centred column, 1180px wide with 20px gutters (32px from `lg`), in sections spaced 48px top and bottom (80px from `lg`). The app is 1440px wide with 16px gutters and gaps (24px and 20px from `lg`); Stats sits in the 1180px column.

The landing page reads as a sequence: centred hero with the symbol bleeding off the left edge on the container's own grid lines; numbered feature rows in two columns that alternate sides, copy sticky beside a flat colour block (16px padding rising to 40px) holding a warm-white panel of real product UI; a centred list of the four screens; a full-width oxblood section; a vermilion panel; a footer. The three rows take amber, vermilion and oxblood in that order. Rows collapse to one column below `lg`.

Trade and LP Shield share one grid: a 16rem market rail, a flexible market column and a 23rem ticket column at `xl`; at `lg` the rail becomes a row above two columns; on phones everything stacks in reading order (markets as a horizontal snap strip, the market, the ticket, then the detail). The market strip scrolls sideways with its scrollbar hidden. Pairs of panels inside a column split by container query, not by viewport.

The app header is 64px. From `lg` its grid is `auto 1fr auto`: logo, tabs centred in the middle column, controls at the right. Below `lg` it is `auto 1fr` and the tabs drop into a four-column row under it. Below `sm` the logo is the symbol alone and the channel chip is hidden.

On Stats the cluster panels share a row in halves; when only one cluster is live it takes two thirds and the unconfigured one a third. Below `sm` the two Stats tables stop being tables and never scroll sideways: the header row is kept for screen readers only and each row becomes a stacked block. A market shows its name on one line and its four figures in a four-column grid, each under a small `dim` label; a setup variable shows its name (wrapping anywhere), what it unlocks and its state on separate lines, under a group heading ruled in 1.5px ink.

Inside a panel, padding is 16px (20 to 24px from `lg`) and content is a list of label-and-figure rows on hairlines with 10px vertical padding.

## Elevation & Depth

Flat. There are no shadows anywhere in the build, including menus, tooltips and the wallet popover, which are warm-white panels with the same 1.5px oxblood outline. Stacking is conveyed by outline and by fill: warm white on porcelain, a colour field under a warm-white panel, oxblood for the one dark region.

### Named Rules
**The Outline Not Shadow Rule.** Anything that sits above the page is separated by a 1.5px ink outline. If a surface seems to need a shadow, it needs an outline or a different fill.

## Shapes

Round and outlined. Controls are full pills (buttons, tabs, segmented switches, chips, bars). Containers step up in radius with size: 10px fields, 12px notices and selectable cards, 14px panels, 16px for full-width colour blocks and menus. The one square-ish form is the numbered badge (6px), with small list markers at the same radius. Small inner items (menu rows, skeletons) use 8px.

The outline is always 1.5px ink on the outer edge of a shape. Hairlines in `line` at 1px divide content inside it. Flat colour blocks behind feature visuals have square corners and no outline; the vermilion closing panel and the porcelain chart block are 16px with no outline. Icons are one family on a 16px grid with a 1.5px stroke, square caps and mitred joins. Drawn figures carry the same ink outline; cut edges run at the symbol's 45 degrees.

### Named Rules
**The Two Lines Rule.** Ink at 1.5px for the outside of a thing and between two colour fields that touch (bar segments, result tiles, a stacked table's group heading); pale hairline at 1px for rows on one surface.

## Components

### Buttons
Soft, obvious, never raised.
- **Shape:** full pill (999px), 44px minimum height, 600 weight at 0.875rem, 1.5px border. Long labels wrap inside the pill. Hero and closing buttons are 52px with 32px side padding at 1rem; header buttons are 36px at 0.75rem.
- **Primary:** oxblood fill and border, porcelain text: the Brand Kit's ground colour on its wordmark colour. Hover turns the fill vermilion; active is `oxblood-raised`; disabled is `raised` with a hairline border and faint text.
- **Quiet:** transparent with an ink outline; hover fills `raised`. In the app header it takes a warm-white fill.
- **On a dark region:** primary is porcelain with oxblood text and hovers to amber; quiet is outlined and written in porcelain and, on the vermilion panel, hovers to an oxblood fill.
- **Feature CTA:** takes its row's colour as fill with an ink outline (ink text on amber, porcelain on vermilion and oxblood), hovers to ink with porcelain text, and ends in the arrow icon.
- **Transitions:** background, border and text colour over 180ms on an expo-out curve. No movement.

### Chips
- **Style:** filled pill, 600 weight, ink text, 3px by 10px padding, usually 0.75rem. Mint and amber for the two channels (with the verified or public icon), blush for simulated or model states, mint for live, amber for missing. Vermilion with porcelain text for blocked. The header chip adds the 1.5px ink outline. The hero's two chips are oxblood and vermilion with porcelain text, matching the inlets beside them.
- **State:** chips are labels, not controls.

### Cards / Containers
- **Panel:** warm white, 1.5px ink outline, 14px radius, 16 to 24px padding. Sections inside are divided by hairlines, not nested cards.
- **Tinted panel:** the same shape on `raised` for simulation-only panels, on `mint-soft` for the judge panel.
- **Selectable card:** 12px radius, warm white. The market card hovers to `raised` and is `blush-soft` with bold text when selected; the channel choice in the ticket hovers to `canvas` and takes its channel's soft wash when selected.
- **Notice:** 12px radius, ink outline, flat tinted field (`raised`, `mint-soft`, `amber-soft`, `blush-soft`); a 600 ink title carries the tone, the body is `dim`.
- **Result tiles:** a row of flat fields inside a panel, divided by 1.5px ink: blush for the control pool, mint for the Flume pool, amber for the LP Shield, each a 0.75rem 600 label over a 1.5rem mono figure in ink.
- **Colour block:** vermilion with a 16px radius for the closing panel; square-cornered amber, vermilion or oxblood behind a feature's panel.

### Inputs / Fields
- **Style:** warm white, 1.5px ink outline, 10px radius, 48px minimum height, 14px side padding. Amounts are typed text inputs with tabular numerals; the caret is vermilion.
- **Hover / Focus:** hover fills `canvas`. Focus is the global ring: 2px ink outline offset 2px (porcelain inside a dark region).
- **Error:** `danger` border on a `blush-soft` fill, with a 0.75rem `danger` message below.
- **Segmented switch:** a radio group drawn as one warm-white outlined pill with 4px inner padding; options are 36px pills, `dim` at rest, `raised` on hover, ink with porcelain text when selected. The cluster switch in the header is the same thing at 32px with 2px padding.

### Navigation
- **Landing:** an 80px bar on the porcelain ground: the horizontal logo placed directly on it, 600-weight text links whose vermilion underline appears on hover, a quiet and a primary pill at the right.
- **App:** a 64px bar over a hairline: logo, centred tabs as 36px pills (ink with porcelain text when current, `raised` on hover), then the cluster switch, channel chip and wallet pill. Below `lg` the tabs form a four-column row beneath.
- **Links:** inherit their text colour, underlined in vermilion at 1.5px, the underline turning to the text colour on hover. External links end in the external icon.

### Data rows and tables
Label on the left in `dim`, figure on the right in mono, on a hairline with 10px vertical padding. The row that states the result is 600 in ink. Table headers are 0.75rem `dim` at normal or medium weight; numeric columns are right-aligned. Below `sm` the Stats tables become stacked blocks (see Layout).

### Bars
A 14 to 16px pill with an ink outline. The price bar fills ink on warm white; fee and channel bars are divided to scale into flat colour segments separated by ink lines (mint for verified or the trader, amber for public or the LP Shield, `raised` for the rest), with a legend of outlined dots, percentages and names beneath.

### Numbered badge
A 40px square with a 6px radius and ink outline, filled with its row's colour, holding a two-digit mono numeral. It opens each numbered feature row on the landing page; a 24px amber version numbers the LP Shield's steps in the app.

### Chart
On a flat light field (a panel in the app, a porcelain block inside the oxblood section), with ink gridlines at 15% (60% for zero) and axis figures in ink at 70%. The Flume series is ink at 3px; the control series is vermilion at 2px; each line ends in a dot and a direct label. The tooltip is a small warm-white outlined panel.

### Motion
State changes are colour transitions of 150 to 200ms; buttons, fields and links use `cubic-bezier(0.16, 1, 0.3, 1)` at 180ms. Loading is a `raised` skeleton that breathes in opacity. The hero's orders drift along their lanes on a slow linear loop. Skeleton and drift are off under reduced motion.

## Do's and Don'ts

### Do:
- **Do** outline every card, field, menu and control in 1.5px ink, and divide rows inside it with 1px `line`.
- **Do** put ink text on amber, mint, blush and the washes, and porcelain text on oxblood and vermilion.
- **Do** name the channel beside its colour: mint with "Verified Channel", amber with "Public Channel".
- **Do** keep amber for the LP Shield and mint for the protected result wherever the two pools are compared.
- **Do** set every price, fee, balance, timer and address in Geist Mono with tabular numerals, right-aligned in rows.
- **Do** make controls full pills and keep their minimum height at 44px (36px in the app header).
- **Do** let one colour own a region: a feature row's badge, button and block share one colour.
- **Do** keep the focus ring: 2px ink, offset 2px, porcelain inside an oxblood or vermilion region.
- **Do** place the Ember logo straight on porcelain, with no chip or pill behind it.

### Don't:
- **Don't** use shadows, gradients, glow, blur or glass. Depth is an outline or a change of flat fill.
- **Don't** build a dark screen. Oxblood is ink and one statement section, not the ground.
- **Don't** use `line` as an outer border.
- **Don't** set uppercase anywhere but display lines, or add letter-spaced small-caps labels above headings.
- **Don't** mark a channel with oxblood or vermilion in the app; those belong to the symbol.
- **Don't** set prose or headings in the mono.
- **Don't** nest outlined panels inside outlined panels; divide with hairlines.
- **Don't** let a table scroll sideways on a phone; stack its rows.
