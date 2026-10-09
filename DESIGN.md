---
name: Running Training Tracker
description: Calm training diary for a personal running plan and recorded results.
colors:
  ink: "#273b36"
  muted: "#62716c"
  primary: "#436d5d"
  primary-light: "#e6f1ea"
  mint: "#436d5d"
  mint-light: "#e6f1ea"
  lavender: "#e8e3f5"
  purple: "#71618f"
  apricot: "#f5e1d4"
  amber: "#805737"
  amber-light: "#fbefe5"
  danger: "#9b4c52"
  danger-light: "#f9e9e9"
  line: "#dce5de"
  surface: "#ffffff"
  surface-quiet: "#eff4f0"
  ground: "#f6f8f5"
typography:
  display:
    fontFamily: '"Golos Text Variable", "Golos Text", sans-serif'
    fontSize: "42px"
    fontWeight: 600
    lineHeight: 1.18
    letterSpacing: "-0.03em"
  headline:
    fontFamily: '"Golos Text Variable", "Golos Text", sans-serif'
    fontSize: "30px"
    fontWeight: 650
    lineHeight: 1.24
    letterSpacing: "-0.025em"
  title:
    fontFamily: '"Golos Text Variable", "Golos Text", sans-serif'
    fontSize: "19px"
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: "-0.025em"
  body:
    fontFamily: '"Golos Text Variable", "Golos Text", sans-serif'
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
  body-compact:
    fontFamily: '"Golos Text Variable", "Golos Text", sans-serif'
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: '"Golos Text Variable", "Golos Text", sans-serif'
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.5
  status:
    fontFamily: '"Golos Text Variable", "Golos Text", sans-serif'
    fontSize: "11px"
    fontWeight: 500
    lineHeight: 1.5
  metric:
    fontFamily: '"Golos Text Variable", "Golos Text", sans-serif'
    fontSize: "25px"
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: "-0.025em"
rounded:
  calendar-entry: "8px"
  control: "10px"
  button: "12px"
  panel: "14px"
  feature: "16px"
  pill: "999px"
spacing:
  tight: "4px"
  small: "8px"
  control: "12px"
  medium: "16px"
  large: "20px"
  surface: "24px"
  form: "28px"
  section: "32px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.surface}"
    rounded: "{rounded.button}"
    padding: "12px 17px"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.button}"
    padding: "12px 17px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    rounded: "{rounded.button}"
    padding: "12px 9px"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.surface}"
    rounded: "{rounded.button}"
    padding: "12px 17px"
  icon-button:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    rounded: "{rounded.control}"
    height: "36px"
    width: "36px"
  field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "12px"
  navigation-active:
    backgroundColor: "{colors.primary-light}"
    textColor: "{colors.primary}"
    rounded: "{rounded.button}"
    padding: "12px 13px"
  status-completed:
    backgroundColor: "transparent"
    textColor: "{colors.mint}"
    typography: "{typography.status}"
  panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
    padding: "24px"
---

# Design System: Running Training Tracker

## Overview

**Creative North Star: "Calm training diary"**

The shipped interface uses a pale green ground, white working surfaces, sage actions, and one Cyrillic capable type family. Soft lavender and apricot distinguish training information. The runner illustration and stadium oval supply the running identity while headings, records, and controls remain the strongest reading layer.

The visual refinement keeps the existing personal profile, workout editor, calendar, mobile agenda, statistics, JSON exchange, and settings. This document records the implementation in `client/styles.css`, `client/Visuals.tsx`, `client/App.tsx`, and `client/main.tsx`. No PRODUCT.md or strategic brand claims were supplied; route composition and the Operate task are recorded separately in the surface brief.

**Key Characteristics:**

- Quiet tonal layering with clear dark text and restrained borders.
- A single self-hosted family for Russian copy, controls, and numeric data.
- Soft rectangular working surfaces and circular date/status markers.
- Running imagery paired with progress calculated from actual workout records.
- Compact desktop information that becomes a date grid plus agenda on smaller screens.

## Colors

The palette uses sage as its action color, tinted neutrals for structure, and soft training colors with darker matching foregrounds. Exact values in the frontmatter mirror the root CSS custom properties.

### Primary

- **Sage** (`primary`): primary actions, active navigation, focus, the current date, and the measured stadium path.
- **Pale sage** (`primary-light`): active navigation, the Today surface, easy runs, and quiet icon backgrounds.
- **Completion sage** (`mint`, `mint-light`): completed status and completed workout surfaces. These intentionally share the sage values.

### Secondary

- **Soft lavender** (`lavender`) with **Plum** (`purple`): long runs, rescheduling, and the local future-feature tags in settings.
- **Soft apricot** (`apricot`) with **Brown amber** (`amber`, `amber-light`): tempo/interval entries, partial completion, and informative notices.
- **Muted rose** (`danger`, `danger-light`): destructive actions, errors, races/tests, and skipped-status indicators.

### Neutral

- **Green ink** (`ink`): headings, numeric values, and primary text.
- **Quiet green gray** (`muted`): supporting text, units, and inactive navigation.
- **Pale ground** (`ground`): the app canvas and dates outside the current month.
- **White surface** (`surface`): panels, fields, dialogs, and navigation.
- **Quiet surface** (`surface-quiet`): secondary hover, segmented controls, and contextual notes.
- **Soft boundary** (`line`): panel outlines, table/calendar divisions, and separators.

### Named Rules

**The Semantic Color Rule.** Carry the written workout type or status beside its color; the calendar and agenda use text, border treatment, and status markers together.

## Typography

**Display and Body Font:** Golos Text Variable, with Golos Text and sans-serif fallbacks. The bundled `@fontsource-variable/golos-text@5.3.0` stylesheet supplies the local font resources; there is no remote font dependency.

**Character:** The same family keeps Russian text, labels, and workout numbers cohesive. Hierarchy comes from size, weight, spacing, and tabular figures rather than a decorative second family.

### Hierarchy

- **Display:** login heading; reduces from its desktop role to (34px) at the compact desktop breakpoint and (23px) in the small-screen layout.
- **Headline:** page heading; (27px) at the compact desktop breakpoint and (25px) at the small-screen breakpoint.
- **Title:** section headings. Panels use a local (18px) variant, reduced to (17px) on smaller screens.
- **Body:** root copy and fields; prose uses a (1.6) line height. Supporting paragraphs are usually (13px), reduced to (12px) where the responsive layout is compact.
- **Label and status:** data labels and supporting metadata. Calendar entry titles use (12px, 550); descriptions and status use (11px). These dense date-grid values are local exceptions, not a body-copy scale.
- **Metric:** summary values use tabular numerals; the stadium readout has compact (21px) and large (32px) variants. Units stay subordinate.
- **Mobile fields:** editable text inputs use (16px); date and select controls retain their local (12px) treatment.

**The One Family Rule.** Use the shipped Golos family for all application roles; preserve tabular numerals on comparable numeric values.

## Layout

The desktop shell has a fixed left navigation rail (232px), a main area offset by the same width, and a page container capped at (1450px). The topbar is at least (70px) high. Desktop page padding is (32px 34px 28px).

At (1150px) and below, the rail contracts to (208px) and horizontal page padding becomes (25px). At (900px) and below, the rail disappears, the main area has no offset, a compact topbar and four-item fixed bottom navigation appear, and page padding becomes (24px 20px 26px). This same breakpoint switches the calendar to a seven-column compact date grid with status dots and a readable agenda underneath. The summary strip becomes two columns; statistics, exchange, and settings stack. At (360px) and below, local gutters reduce to (14px).

Desktop calendar days show compact workout records inside a seven-column grid. Smaller screens use (63px) date cells and day/week agenda switching. The page footer reserves space for the bottom navigation; navigation and dialog footers also include safe-area padding.

Common spacing steps are captured in the frontmatter, but the build uses contextual gaps as well; it does not enforce a single arithmetic spacing grid. Summary metrics share one bordered strip with internal dividers rather than separate elevated cards.

## Elevation & Depth

Resting application surfaces are flat. Pale backgrounds, white surfaces, and soft borders establish hierarchy. Shadows distinguish transient layers, while selection and drag/drop use inset outlines.

### Shadow Vocabulary

- **Toast:** `0 7px 28px #273b3625`.
- **Workout dialog:** `0 20px 70px #273b3638`, over a translucent green-ink backdrop.
- **Calendar drop target:** `inset 0 0 0 2px #436d5d80`.
- **Selected compact date:** `inset 0 0 0 1px var(--primary)`.

**The Flat Working Surface Rule.** Keep resting panels and summary cells flat; reserve external shadows for the toast and modal layer.

## Shapes

Working surfaces have soft corners: buttons (12px), panels and the calendar frame (14px), and the desktop Today surface/workout dialog (16px). Fields and icon controls use (10px); dense calendar records use (8px). These control and record radii are purposeful exceptions to the larger surface scale.

Circles identify dates, avatars, status dots, and progress markers. Pill geometry belongs to local tags and the mobile agenda switch. The stadium is an oval with concentric lanes. The mobile workout dialog becomes a full-width bottom sheet with (14px) top corners.

## Components

### Buttons

Compact, solid controls with a clear action hierarchy.

- Primary uses sage and white; secondary uses white with a soft boundary; ghost uses muted text; danger uses muted rose and white.
- Standard controls have a minimum height of (44px), a (550) weight, and the padding recorded in frontmatter. Small auxiliary buttons use a local (36px) minimum.
- Primary hover and active colors darken to `#365b4b` and `#304f42`. Secondary hover uses the quiet surface and a stronger border. Ghost hover uses the pale ground and ink. Danger hover/active uses `#803f46`.
- Keyboard focus on buttons, links, and disclosure controls uses a sage outline (3px) offset by (3px). Disabled buttons have (0.5) opacity and a disabled cursor.
- Background and border state changes use (180ms ease-out).

### Chips and status markers

Workout statuses are compact text plus a small circular mark, with separate written labels for planned, completed, partial, skipped, and rescheduled states. A partial calendar record also has a dashed border. The settings roadmap uses a lavender future-feature pill after its heading; this is a local availability label, not a global heading convention.

### Cards / Containers

White panels have soft borders, (14px) corners, and (24px) desktop padding, reduced to (20px) on smaller screens. The Today surface uses pale sage and its own (16px) desktop shape. Summary cells live inside one continuous strip, keeping labels, values, and plan/actual context aligned.

### Inputs / Fields

White fields use a quiet green border (`#bccdc1`), (10px) corners, and a minimum height of (44px). Labels stay above their controls. Focus uses a sage outline (2px) and sage border. Placeholder text is muted; error messages use the rose text and pale rose surface. Native checkbox accent, caret color, selection, and scrollbar colors follow the green palette.

### Navigation

The desktop rail uses full-width soft rectangles, icon plus written label, muted default text, and pale-ground hover. The active item uses pale sage, sage text, and a small trailing marker. On smaller screens the four destinations become fixed bottom-navigation items with an active sage line and safe-area spacing. Icons are SVGs from the existing Lucide component library.

### Workout calendar and agenda

Workout cards combine type color, written title, compact planned metrics, and a written status. On desktop they can be dragged between dates; the destination has a sage inset outline. At the small-screen breakpoint, cards move into the day/week agenda below the date grid. Calendar status dots supplement that agenda rather than replacing workout detail.

### Runner scene and stadium progress

The decorative runner asset is `public/assets/runner-stadium.png`, used at login and on the Today surface with empty alt text and `aria-hidden`. Its containing image box preserves the art with `object-fit: contain`. On smaller screens the Today image is contained at (104px × 90px), offset (8px) from the top and right, with reserved text space.

The stadium progress component draws an exact oval path with a percentage dash length and a marker measured along that same path. It displays completed/total workout counts and the measured percentage. With no records, it shows the first-workout invitation and omits the marker. The SVG is decorative; the textual values communicate the result.

Motion remains limited to state changes, progress updates, and the existing loading spinner. Reduced-motion preference removes transitions and reduces animation duration.

## Do's and Don'ts

### Do:

- **Do** reuse the root palette roles and keep dark foregrounds on tinted surfaces.
- **Do** keep status and type labels readable alongside their color and border treatment.
- **Do** use Golos throughout and tabular figures for comparable numeric data.
- **Do** preserve the compact date grid plus agenda at the 900px breakpoint.
- **Do** keep runner imagery decorative and contain it within its assigned box.
- **Do** derive stadium percentage and position from the actual workout statistics.
- **Do** preserve visible keyboard focus and the reduced-motion treatment.

### Don't:

- **Don't** turn soft background tints into low-contrast text colors.
- **Don't** add external shadows to resting panels or summary cells.
- **Don't** use the decorative runner or static stadium lanes as a substitute for recorded progress.
- **Don't** promote local date metadata, roadmap tags, or the Today composition into universal heading or layout rules.
