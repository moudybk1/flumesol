# Flume brand kit

**Two channels. One pool.**

A flume is a channel that carries water. The Flume symbol borrows its form from two inlets feeding a single basin.

The upper inlet represents the **Verified Channel**, where eligible World ID users can receive a fee rebate. The lower inlet represents the **Public Channel**, which is open without verification. Both touch the same circular rim. Its single opening stands for the liquidity pool they share.

In the Night Circuit palette, iris follows the verified route and citron follows the public route. These assignments describe the symbol. In the trading terminal, written labels and dedicated status colors identify the active route. The diagonal cuts give both inlets a common direction of travel.

## Choose a palette

| Palette | Ground | Verified inlet | Public inlet | Wordmark | Typical application |
| --- | --- | --- | --- | --- | --- |
| Night Circuit | Black Plum `#231840` | Iris `#AD95FF` | Citron `#DAFC71` | Citron | Primary identity, launch graphics, app icons |
| Glacier | Deep Fjord `#102D43` | Glacier Teal `#46D6D0` | Ice `#E5F3F3` | Ice | Dark product presentations and terminal headers |
| Ember | Porcelain `#FFF0D8` | Oxblood `#551C35` | Vermilion `#BF4438` | Oxblood | Light presentations, posters and print |

Choose one palette per composition. Use its ground behind the transparent artwork. Header text, numeric values and the primary action can use the wordmark color against this ground. Keep the two current colors in the order shown.

## Choose an asset

| Placement | File |
| --- | --- |
| Navigation or partner banner | `logos/<palette>/horizontal.svg` |
| Centered cover or social tile | `logos/<palette>/stacked.svg` |
| Symbol beside an existing title | `logos/<palette>/mark.svg` |
| Single-ink print or photo overlay | `logos/mono-dark/` or `logos/mono-white/` |
| Browser tab | `icons/<palette>/favicon.ico` |
| App launcher or avatar | `icons/<palette>/app-icon.svg` or `icon-512.png` |
| Brand guide and examples | `Flume-Brand-Guide.pdf` |
| Annotated symbol and three palette examples | `Flume-Brand-Preview.png` |

Replace `<palette>` with `night-circuit`, `glacier` or `ember`. All logo SVGs include outlined lettering. Matching transparent PNGs are supplied at 1400 px wide for the horizontal logo and 800 px wide for the symbol and stacked logo. App icons include the palette background and come in 16, 32, 48, 180 and 512 px sizes.

Give each logo clear space of at least one quarter of its symbol height. Use the horizontal logo at 96 px wide or larger. For a 16 px browser tab, use the supplied favicon.

## Type and web use

Use **Be Vietnam Pro** for headlines, labels and body text. Use **Geist Mono** for prices, fees, timers and transaction identifiers. Right-align numeric columns and give comparable values the same decimal precision.

Keep the `web/` and `fonts/` folders beside each other. Load `web/flume.css` and select a palette using `data-flume-theme`. For example:

```html
<link rel="stylesheet" href="web/flume.css">
<header class="flume-brand" data-flume-theme="night-circuit">
  <img src="logos/night-circuit/horizontal.svg" width="128" alt="Flume">
</header>
```

Use `flume-number` for tabular figures and `flume-amount` for right-aligned amounts. For dark trading screens, `flume-terminal` defines supporting neutral and status colors. Keep “Verified Channel” and “Public Channel” visible as words when a color indicates the current route. The example quote in the guide illustrates a 1.00% effective entry fee when the additional rebate is unavailable.

The fonts and their SIL Open Font License files are included in `fonts/`.
