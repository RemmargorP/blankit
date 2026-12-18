---
name: Blankit
description: Coordinator for a volunteer winter blanket drive, drawn as a cotton quilt where every blanket's movement is a line of stitch.
colors:
  snow: "#f5fafe"
  cotton: "#ffffff"
  frost-50: "#f5fafe"
  frost-100: "#e8f4fc"
  frost-200: "#cfe8f9"
  frost-300: "#a6d5f5"
  frost-400: "#6bb8ee"
  frost-500: "#3e8fd6"
  frost-600: "#2a74be"
  frost-700: "#1d5fa6"
  frost-800: "#174c86"
  frost-900: "#123a63"
  ink: "#123a63"
  muted: "#48698c"
  marigold-50: "#fff8ec"
  marigold-100: "#fff1da"
  marigold-300: "#f7c977"
  marigold-400: "#f2a93b"
  marigold-700: "#8a5a0e"
  pine-50: "#f0faf4"
  pine-100: "#e3f6ec"
  pine-500: "#2f9e6b"
  pine-700: "#1d6b45"
  berry-50: "#fff5f5"
  berry-100: "#fdecec"
  berry-500: "#d04545"
  berry-700: "#a4302f"
typography:
  display:
    fontFamily: "'Bricolage Grotesque Variable', ui-sans-serif, system-ui, sans-serif"
    fontSize: "30px"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "'Bricolage Grotesque Variable', ui-sans-serif, system-ui, sans-serif"
    fontSize: "19px"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.015em"
  count:
    fontFamily: "'Bricolage Grotesque Variable', ui-sans-serif, system-ui, sans-serif"
    fontSize: "28px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.01em"
    fontFeature: "'tnum' 1, 'lnum' 1"
  body:
    fontFamily: "'Shantell Sans Variable', ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.5
    fontVariation: "'BNCE' 0, 'INFM' 25, 'SPAC' 0"
  label:
    fontFamily: "'Shantell Sans Variable', ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1
    fontVariation: "'BNCE' 0, 'INFM' 25, 'SPAC' 0"
rounded:
  sm: "8px"
  md: "12px"
  lg: "16px"
  quilt: "18px"
  full: "9999px"
spacing:
  xs: "6px"
  sm: "8px"
  md: "12px"
  lg: "20px"
  xl: "24px"
  gutter: "28px"
components:
  button-primary:
    backgroundColor: "{colors.frost-700}"
    textColor: "{colors.cotton}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.frost-800}"
  button-secondary:
    backgroundColor: "{colors.cotton}"
    textColor: "{colors.frost-800}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "44px"
  button-secondary-hover:
    backgroundColor: "{colors.frost-50}"
  button-quiet:
    textColor: "{colors.frost-700}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "44px"
  button-danger:
    backgroundColor: "{colors.cotton}"
    textColor: "{colors.berry-700}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "44px"
  button-warm:
    backgroundColor: "{colors.marigold-400}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "44px"
  panel:
    backgroundColor: "{colors.cotton}"
    textColor: "{colors.ink}"
    rounded: "{rounded.quilt}"
    padding: "20px"
  tag-frost:
    backgroundColor: "{colors.frost-100}"
    textColor: "{colors.frost-800}"
    rounded: "{rounded.full}"
    padding: "4px 10px"
  tag-deep:
    backgroundColor: "{colors.frost-700}"
    textColor: "{colors.cotton}"
    rounded: "{rounded.full}"
    padding: "4px 10px"
  tag-marigold:
    backgroundColor: "{colors.marigold-100}"
    textColor: "{colors.marigold-700}"
    rounded: "{rounded.full}"
    padding: "4px 10px"
  tag-pine:
    backgroundColor: "{colors.pine-100}"
    textColor: "{colors.pine-700}"
    rounded: "{rounded.full}"
    padding: "4px 10px"
  tag-berry:
    backgroundColor: "{colors.berry-100}"
    textColor: "{colors.berry-700}"
    rounded: "{rounded.full}"
    padding: "4px 10px"
  tag-quiet:
    backgroundColor: "{colors.cotton}"
    textColor: "{colors.muted}"
    rounded: "{rounded.full}"
    padding: "4px 10px"
  stepper:
    backgroundColor: "{colors.cotton}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "44px"
  nav-tab-active:
    backgroundColor: "{colors.snow}"
    textColor: "{colors.frost-800}"
    rounded: "{rounded.md}"
    padding: "10px 16px 12px"
---

# Design System: Blankit

## Overview

**Creative North Star: "The Kantha Quilt"**

Blankit is drawn as a white cotton quilt. The page is a snow-white ground with plain cotton panels laid on it; a block-printed band of sky blue runs across the top; and everything that moves (a route, a hold, a commitment) is drawn as stitch. The world exists so that a shelter coordinator, a driver in a cold car and a hub clerk can all read where every blanket is at a glance, and so a judge can watch one event land across three roles.

Stitch is the system's grammar, not its ornament. A running stitch (evenly dashed line) is a committed path or a quiet divider. A loose basting stitch (sparse, dotted marigold) is something held but not yet committed: an offer, a detour, a pending claim. A settled state carries no line at all. Colour is reserved for meaning: the blue family is the cloth, marigold is the only warm thread and always means "waiting on a person or a clock", pine means delivered, berry means conflict or a deadline about to run out.

The voice is friendly and plain. A hand-marker UI face (Shantell Sans, held straight with no bounce) gives the copy warmth without wobble; a grotesque display face (Bricolage Grotesque) carries headings and every number. Density is moderate: three-column operations board on wide screens, single column on a phone, generous touch targets throughout.

**Key Characteristics:**
- Snow ground, white cotton panels, a blue block-print header band with a white running-stitch hem.
- Every state pairs a colour, an icon and a word; none relies on colour alone.
- Running stitch for committed, basting stitch for held, nothing for settled.
- Marigold is the single warm colour and is reserved for waiting.
- Whole-unit tabular counts in the display face.
- A real OpenStreetMap base of central Bhopal, tinted to the quilt palette, labelled as simulated.

## Colors

A winter cotton palette: one ten-step sky-blue ramp for the cloth, plus three small semantic threads.

### Primary
- **Indigo Sky** (frost-700): primary buttons, the rank-1 badge, checked checkboxes, the hub marker, the "deep" state tone, caret colour. The colour of a committed action.
- **Night Seam** (frost-800): committed routes on the map, button hover, active nav text, the arithmetic result, tag text on frost fills.
- **Block-print Sky** (frost-500): free volunteers on the map, reserved-but-not-departed routes.
- **Light Sky** (frost-400): focus outline, resting-volunteer ring, empty-state icons.

### Secondary
- **Marigold Thread** (marigold-400): basting outlines on held panels and tags, held-route stitch, offer rings on the map, countdown fill, the warm button. marigold-100/50 fill held containers; marigold-700 is its readable text.

### Tertiary
- **Pine** (pine-500 / pine-700 on pine-100): delivered and partly delivered.
- **Berry** (berry-500 / berry-700 on berry-100): conflict, reconfirm needed, the offline banner, a countdown under 30 seconds, destructive actions.

### Neutral
- **Snow** (snow): the page ground.
- **Cotton** (cotton): panels, popovers, inputs, secondary buttons.
- **Ice** (frost-100 / frost-200): quiet fills, selected rows, tag rings, input strokes, running-stitch dividers, selection highlight.
- **Ink** (ink): all primary text; the same value as frost-900, so text stays inside the blue family.
- **Slate Muted** (muted): secondary text, field labels, legends.

### Named Rules
**The One Warm Thread Rule.** Marigold is the only warm colour and it always means "waiting on a person or a clock" (an offer out, a hold, a detour, a countdown). Never use it for emphasis, branding or decoration.

**The Never Colour Alone Rule.** Every state pairs colour with an icon and a word through the shared state vocabulary (request, volunteer and stock looks). A new state gets an entry there, not an ad hoc colour.

**The Thirty Seconds Rule.** A countdown turns berry when under 30 seconds remain; otherwise it is frost-800 with a marigold bar.

## Typography

**Display Font:** Bricolage Grotesque Variable (with ui-sans-serif, system-ui)
**Body Font:** Shantell Sans Variable (with ui-sans-serif, system-ui), exposed as the swappable UI face
**Numbers:** Bricolage Grotesque with tabular, lining figures

**Character:** A sturdy, slightly quirky grotesque for headings and figures over a hand-marker face for everything people read and tap. The marker is held straight (bounce 0, informality 25) so it reads warm but never childish.

### Hierarchy
- **Display** (800, 30px, line-height 1, -0.03em): the Blankit wordmark only.
- **Headline** (700, 19px to 24px, tight): panel titles and view headings; h1 to h3 are always the display face, balanced, -0.015em.
- **Count** (700, 26px to 40px, line-height 1, tabular): whole-unit counts, countdowns, stepper values, server clock.
- **Body** (400 to 600, 15px, 1.5): base copy. 14px for secondary rows and reasons.
- **Label** (600, 13px): tags, legends, field labels (14px), count captions. Sentence case, no uppercase tracking.

### Named Rules
**The Every Number Is Display Rule.** Any figure a person must compare (quantities, minutes, clocks, ranks) uses the tabular display face, never the marker face.

**The Straight Marker Rule.** The UI face always carries its straight variation settings; the display face resets variation to normal. A replacement UI face is swapped at the UI font token, not per component.

## Layout

Content sits in a centred container capped at 1480px with 16px side padding on phones and 28px from the small breakpoint up. Views are built from panels on a grid with 20px to 24px gaps.

- **Dispatch board:** three columns on extra-large screens (340px requests rail, flexible map centre, 370px decision panel); stacks to one column below that.
- **Role views (shelter, volunteer, hub):** two columns from the large breakpoint (a fixed 400px to 460px action column plus a flexible column), one column on phones with the primary action reachable first.
- **Spacing rhythm:** 6px, 8px and 12px inside components; 20px panel padding; 20px to 24px between panels.
- **Header band:** wraps on narrow screens; the role switcher, actor picker, simulated tag, server clock and demo menu flow onto a second line rather than shrinking.

## Elevation & Depth

Depth is soft and blue-tinted, like cloth lifted off a table. Panels rest on one ambient shadow; floating layers (popovers, selects, toasts) take a stronger lift. Rows and fills inside a panel are flat and separated by tone and stitch, never by extra shadow.

### Shadow Vocabulary
- **Quilt** (`0 1px 2px rgb(29 95 166 / 0.08), 0 8px 24px -6px rgb(29 95 166 / 0.14)`): every panel at rest.
- **Lift** (`0 2px 4px rgb(29 95 166 / 0.1), 0 18px 40px -10px rgb(29 95 166 / 0.28)`): popovers, select menus, toasts.
- **Primary glow** (`inset 0 1px 0 rgb(255 255 255 / 0.2), 0 6px 16px -6px rgb(23 76 134 / 0.6)`): the primary button only.

### Named Rules
**The Blue Shadow Rule.** Shadows are tinted with the sky ramp, never neutral grey or black, and always soft and offset downward.

## Shapes

Soft, pillowy corners and stitched edges. Panels use the quilt radius (18px); buttons, inputs, steppers and list rows use 12px; popovers and empty states 16px; small demo buttons 8px; tags, count badges and status pills are full pills. Dividers are running-stitch lines (2px tall, 14px repeat, 58 to 60 percent ink) in frost-200, and the header band carries a white stitched hem at 40 percent opacity. Held containers wear a 2px dashed marigold outline (basting); empty and skipped states use a 2px dashed frost-200 border.

## Components

### Buttons
Tactile, rounded, and unmistakably labelled.
- **Shape:** gently rounded (12px); heights 36px (small), 44px (default), 56px (large, for phone-first actions).
- **Primary:** indigo sky fill, white text, soft blue glow; deepens to night seam on hover and presses down 1px on active.
- **Secondary:** cotton with a 2px ice ring and night-seam text; ring and fill warm a step on hover.
- **Quiet:** text only in indigo sky, ice fill on hover.
- **Danger:** cotton with a berry-100 ring and berry-700 text.
- **Warm:** marigold fill with dark brown text; reserved for accepting something that is waiting on a clock.
- **Busy / disabled:** a spinner replaces the icon; disabled drops to 50 percent opacity.

### Tags (state chips)
- **Style:** full pill, 13px semibold, icon at 14px, 1px ring in the tone's colour. Six tones: frost, deep, marigold, pine, berry, quiet.
- **Basting variant:** a held state (matching, offered) swaps the ring for a 2px dashed marigold outline.

### Panels
- **Corner Style:** quilt radius (18px).
- **Background:** cotton on snow.
- **Shadow Strategy:** Quilt shadow at rest (see Elevation).
- **Internal Padding:** 20px; title row is a 19px bold display headline with an optional action on the right.
- **Held panel:** a panel holding a live offer wears the basting outline.

### Inputs / Fields
- **Style:** cotton fill, 2px ice ring, 12px radius, 44px tall (56px for the large stepper); numeric and time values in the bold tabular display face.
- **Focus:** ring steps up to light sky; global focus-visible is a 3px light-sky outline offset 2px.
- **Labels:** 14px semibold muted, above the control; hints 13px muted below.
- **Stepper:** minus and plus buttons flank a centred number; the signature control for splitting a load.
- **Checkbox:** 24px, 6px radius, ice ring; fills indigo sky with a white check when on.

### Navigation
- **Role switcher:** a segmented control inside the band (translucent white track, 14px radius); the active role is a white chip with night-seam text.
- **Section tabs:** sit at the band's bottom edge; the active tab is a snow-coloured tab with a rounded top that merges into the page, inactive tabs are white text.
- **Mobile:** tabs scroll horizontally; the simulated tag shortens to one word.

### Countdown
Display-only server countdown: a large tabular minutes-seconds figure with a small muted unit, over a thin marigold progress bar in an ice track. Under 30 seconds both turn berry. At zero it says the server is checking, never declares an outcome.

### Quilt Map
A real OpenStreetMap base of central Bhopal re-tinted to the palette: snow-blue land with a faint dot grain, pale green parks, light-sky water, white roads cased in ice, dashed grey rail. The hub is a rounded indigo square, shelters are white rings with an indigo centre, volunteers are dots with state rings (free: sky dot; offer out: dashed marigold ring; on trip: solid night-seam ring; resting: white dot with dashed light-sky ring). Committed routes are night-seam running stitch on a white casing, animated as thread being pulled; reserved routes use block-print sky; held routes are loose marigold basting. Labels are bold ink with a white halo. A legend sits under the map and the attribution sits on it.

### Why List
Ranked candidates with a round rank badge (rank 1 filled indigo, others ice), name, the time sum in tabular figures and a plain reason; skipped candidates follow with a dashed empty badge and their reason.

### Stitched Step Track
Request and trip progress is a row of round 24px to 36px step badges joined by short stitch segments (3px tall, 10px repeat). A done step is an indigo badge with a check and an indigo seam after it; the current step is a white badge with a marigold ring and a marigold segment leading out; upcoming steps are white with an ice ring and ice stitch; a skipped stop is a dashed empty badge. Each step carries a plain label and an optional muted note, and the track always sits under real counts, never in place of them.

### Toasts
White, 16px radius, lift shadow, 2px ring in the outcome tone, a tone icon, and a dismiss button; they enter with a short upward fade on the expo-out curve.

## Do's and Don'ts

### Do:
- **Do** route every new state through the shared state vocabulary so it gets a label, an icon, a tone and a line type together.
- **Do** draw held-but-uncommitted things with marigold basting and committed things with running stitch.
- **Do** set every comparable number in the tabular display face.
- **Do** keep text, shadows and strokes inside the blue family (ink is frost-900).
- **Do** label simulated positions and times wherever the map or clock appears.
- **Do** honour reduced motion; the only ambient motion is the thread pulled along active routes.

### Don't:
- **Don't** use marigold for anything that is not waiting on a person or a clock.
- **Don't** convey a state with colour alone.
- **Don't** draw progress as a solid bar or a generic delivery-app status card; steps are joined by stitch segments and backed by counts and the custody ledger.
- **Don't** use neutral grey or black shadows, or hard offset shadows.
- **Don't** let the marker face bounce, or set numbers in it.
- **Don't** borrow a yellow and green quick-commerce look; the cloth is white and sky blue.
