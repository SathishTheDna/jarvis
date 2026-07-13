# Jarvis Design System — "Visco Industrial"

> Brand anchor: **visco.no** (Visco — Industrial Visualization).
> Values below were extracted directly from the live site's computed styles.
> Tone: professional, technical, high-contrast enterprise B2B. No sci-fi, no
> neon glow, no purple gradients, no soft floating cards.

---

## 1. Brand DNA (scraped from visco.no)

| Token | Value | Source on visco.no |
| --- | --- | --- |
| Primary teal | `#00AAB4` | Section fills, brand marks |
| Teal bright | `#0CCFD3` | Accent fills / hover energy |
| Teal light | `#84E6FF` | Highlights, tints |
| Electric blue | `#164FF9` | Body links, interactive text |
| Ink (chrome) | `#0A0A0A` | Header / footer bar |
| Charcoal | `#212121` | Sub-headings |
| Slate | `#444444` | Heading text |
| Steel gray | `#676767` | Body copy |
| Mint tint | `#EEFBFA` | Soft section backgrounds |
| Panel gray | `#F4F4F4` | Card / panel surfaces |
| Paper | `#FFFFFF` | Page background |

**Primary typeface:** `Poppins` (loaded 300–900 on visco.no; headings ship at
weight **900**). **Body radius:** `4px` (sharp, technical — not rounded).

> Anti-slop bans honored: no Inter, Roboto, Arial, or Space Grotesk anywhere.
> Poppins is the genuine Visco brand face; a technical monospace (`IBM Plex
> Mono`) carries code, tokens, and tabular/telemetry data.

---

## 2. Color System (semantic tokens)

All UI reads from semantic CSS variables (never raw hex in components). Both
modes are first-class.

### Light mode
| Token | Hex | Role |
| --- | --- | --- |
| `--background` | `#FFFFFF` | App canvas |
| `--foreground` | `#1A1A1A` | Primary text |
| `--card` / `--popover` | `#FFFFFF` | Raised surfaces |
| `--card-foreground` | `#1A1A1A` | Text on surfaces |
| `--primary` | `#00AAB4` | Primary actions (Visco teal) |
| `--primary-foreground` | `#FFFFFF` | Text on teal |
| `--secondary` / `--muted` | `#F4F4F4` | Panels, quiet fills |
| `--secondary-foreground` | `#212121` | Text on panels |
| `--muted-foreground` | `#676767` | Secondary/steel text |
| `--accent` | `#EEFBFA` | Hover tint / highlight |
| `--accent-foreground` | `#007680` | Deep teal on tint |
| `--destructive` | `#D92D20` | Danger / errors |
| `--border` | `#E4E4E4` | Hairlines |
| `--input` | `#DADADA` | Field borders |
| `--ring` | `#164FF9` | Focus ring (electric blue) |

### Dark mode
| Token | Hex | Role |
| --- | --- | --- |
| `--background` | `#0A0A0A` | App canvas (Visco ink) |
| `--foreground` | `#F5F5F5` | Primary text |
| `--card` / `--popover` | `#141414` | Raised surfaces |
| `--primary` | `#0CCFD3` | Primary actions (bright teal) |
| `--primary-foreground` | `#04252A` | Ink text on bright teal |
| `--secondary` / `--muted` | `#1C1C1C` | Panels, quiet fills |
| `--muted-foreground` | `#A1A1A1` | Secondary/steel text |
| `--accent` | `#0E2E31` | Hover tint (dark teal) |
| `--accent-foreground` | `#7FE9F0` | Teal text on tint |
| `--destructive` | `#F0503C` | Danger / errors |
| `--border` | `rgb(255 255 255 / 10%)` | Hairlines |
| `--input` | `rgb(255 255 255 / 14%)` | Field borders |
| `--ring` | `#2E6BFF` | Focus ring (bright blue) |

### Chrome (sidebar / nav bar) — persistent Visco ink in BOTH modes
`--sidebar #0A0A0A`, `--sidebar-foreground #F5F5F5`, `--sidebar-primary
#0CCFD3`, `--sidebar-accent #1C1C1C`, `--sidebar-border rgb(255 255 255 / 10%)`,
`--sidebar-ring #2E6BFF`. This mirrors visco.no's always-dark header/footer.

### Data / chart ramp (teal → blue, no rainbow)
Light: `#00AAB4 · #0CCFD3 · #164FF9 · #007680 · #84E6FF`
Dark: `#0CCFD3 · #14C4CE · #2E6BFF · #00AAB4 · #84E6FF`

---

## 3. Typography Ramp

- **Sans (UI/body):** `Poppins` — `--font-sans`.
- **Heading:** `Poppins` at 700/900 with tight tracking — `--font-heading`.
- **Mono (code/data/telemetry):** `IBM Plex Mono` — `--font-mono`.

| Step | Size / Line | Weight | Tracking | Usage |
| --- | --- | --- | --- | --- |
| Display | `clamp(1.75rem,4vw,2.5rem)` / 1.05 | 900 | `-0.02em` | Hero, landing |
| H1 | `1.5rem` / 1.15 | 700 | `-0.015em` | Page title |
| H2 | `1.25rem` / 1.2 | 700 | `-0.01em` | Section |
| H3 | `1.0rem` / 1.3 | 600 | `-0.005em` | Sub-section |
| Body | `0.875rem` (14px) / 1.55 | 400 | `0` | Default UI text |
| Small | `0.8125rem` / 1.5 | 400 | `0` | Secondary |
| Micro | `0.75rem` / 1.4 | 500 | `0` | Labels / meta |
| Eyebrow | `0.6875rem` / 1 | 600 | `0.12em` UPPER | Nav / wordmark / kickers |
| Code | `0.85em` | 400–500 | `0` | Inline & block code (mono) |

Enterprise density: base UI text is 14px, controls are 32px (`h-8`) tall, and
vertical rhythm uses the 4px spacing grid — tuned for information-dense internal
admin surfaces.

---

## 4. Spacing Scale (4px base grid)

`0 · 1(4px) · 2(8px) · 3(12px) · 4(16px) · 5(20px) · 6(24px) · 8(32px) ·
10(40px) · 12(48px) · 16(64px)`.

- Control padding: `px-2.5` (10px) default, `px-2` (8px) compact.
- Panel padding: `p-4` (16px) compact, `p-6` (24px) comfortable.
- Section gaps: `gap-4`; dense tables/rows: `gap-2`.

---

## 5. Radius Scale — sharp/technical (base `4px`)

`--radius: 0.25rem` (4px, matches visco.no). Derived:

| Token | Value | Use |
| --- | --- | --- |
| `--radius-sm` | ~2.4px | Chips, inline code |
| `--radius-md` | ~3.2px | Small buttons, inputs |
| `--radius-lg` | 4px | Buttons, fields |
| `--radius-xl` | ~5.6px | Cards, panels |
| `--radius-2xl` | ~7.2px | Dialogs |

No pill shapes except deliberate status badges.

---

## 6. Elevation & Borders

Enterprise flat: rely on **1px borders** (`--border`) over shadow. Shadows are
subtle only (`shadow-xs`/`shadow-sm`) for raised menus/dialogs. No glow, no
colored drop-shadows.

---

## 7. Interaction States (5-state contract)

Every interactive control defines all five states with Visco brand colors:

| State | Rule |
| --- | --- |
| **Default** | Semantic surface + foreground token |
| **Hover** | Teal darken (light) / brighten (dark) via `color-mix`, or `accent` tint for quiet controls |
| **Active** | One step darker/brighter than hover + `translate-y-px` press |
| **Focus** | `focus-visible:ring-3 ring-ring/50` + `border-ring` (electric-blue ring — never removed) |
| **Disabled** | `opacity-50` + `pointer-events-none` |

Applied to `Button` variants (`default`, `outline`, `secondary`, `ghost`,
`destructive`, `link`) and all inputs/links. See
`jarvis-app/components/ui/button.tsx` and `jarvis-app/app/globals.css`.
