# Jarvis Design System — "Ink & Emerald"

> Tone: professional, technical, high-contrast enterprise B2B. No sci-fi, no
> neon glow, no purple gradients, no soft floating cards.

---

## 1. Brand DNA

| Token | Value | Role |
| --- | --- | --- |
| Emerald (deep) | `#047857` | Primary actions in light mode |
| Emerald | `#10B981` | Accent fills, charts |
| Emerald (bright) | `#34D399` | Primary actions in dark mode and on chrome |
| Emerald (light) | `#6EE7B7` | Highlights, tints |
| Sky blue | `#0284C7` / `#38BDF8` | Focus rings (light / dark) |
| Ink (chrome) | `#09090B` | Header / sidebar bar |
| Zinc 800 | `#27272A` | Sub-headings, text on panels |
| Zinc 500 | `#71717A` | Secondary text |
| Mint tint | `#ECFDF5` | Soft hover / highlight backgrounds |
| Panel gray | `#F4F4F5` | Card / panel surfaces |
| Paper | `#FFFFFF` | Page background |

**Primary typeface:** `Poppins` (300–900; headings at weight 700/900).
**Body radius:** `4px` (sharp, technical — not rounded).

> Anti-slop bans honored: no Inter, Roboto, Arial, or Space Grotesk anywhere.
> A technical monospace (`IBM Plex Mono`) carries code, tokens, and
> tabular/telemetry data.

---

## 2. Color System (semantic tokens)

All UI reads from semantic CSS variables (never raw hex in components). Both
modes are first-class.

### Light mode
| Token | Hex | Role |
| --- | --- | --- |
| `--background` | `#FFFFFF` | App canvas |
| `--foreground` | `#18181B` | Primary text |
| `--card` / `--popover` | `#FFFFFF` | Raised surfaces |
| `--card-foreground` | `#18181B` | Text on surfaces |
| `--primary` | `#047857` | Primary actions (deep emerald) |
| `--primary-foreground` | `#FFFFFF` | Text on emerald |
| `--secondary` / `--muted` | `#F4F4F5` | Panels, quiet fills |
| `--secondary-foreground` | `#27272A` | Text on panels |
| `--muted-foreground` | `#71717A` | Secondary text |
| `--accent` | `#ECFDF5` | Hover tint / highlight |
| `--accent-foreground` | `#065F46` | Deep emerald on tint |
| `--destructive` | `#D92D20` | Danger / errors |
| `--border` | `#E4E4E7` | Hairlines |
| `--input` | `#D4D4D8` | Field borders |
| `--ring` | `#0284C7` | Focus ring (sky blue) |

### Dark mode
| Token | Hex | Role |
| --- | --- | --- |
| `--background` | `#09090B` | App canvas (ink) |
| `--foreground` | `#FAFAFA` | Primary text |
| `--card` / `--popover` | `#131316` | Raised surfaces |
| `--primary` | `#34D399` | Primary actions (bright emerald) |
| `--primary-foreground` | `#022C22` | Ink text on bright emerald |
| `--secondary` / `--muted` | `#1C1C1F` | Panels, quiet fills |
| `--muted-foreground` | `#A1A1AA` | Secondary text |
| `--accent` | `#0B2A22` | Hover tint (dark emerald) |
| `--accent-foreground` | `#6EE7B7` | Emerald text on tint |
| `--destructive` | `#F0503C` | Danger / errors |
| `--border` | `rgb(255 255 255 / 10%)` | Hairlines |
| `--input` | `rgb(255 255 255 / 14%)` | Field borders |
| `--ring` | `#38BDF8` | Focus ring (bright sky blue) |

### Chrome (sidebar / nav bar) — persistent ink in BOTH modes
`--sidebar #09090B`, `--sidebar-foreground #FAFAFA`, `--sidebar-primary
#34D399`, `--sidebar-accent #1C1C1F`, `--sidebar-border rgb(255 255 255 / 10%)`,
`--sidebar-ring #38BDF8`. An always-dark header/sidebar frames the workspace.

### Data / chart ramp (emerald → sky, no rainbow)
Light: `#047857 · #10B981 · #0284C7 · #065F46 · #6EE7B7`
Dark: `#34D399 · #10B981 · #38BDF8 · #059669 · #6EE7B7`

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

`--radius: 0.25rem` (4px). Derived:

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

Every interactive control defines all five states with the brand colors:

| State | Rule |
| --- | --- |
| **Default** | Semantic surface + foreground token |
| **Hover** | Emerald darken (light) / brighten (dark) via `color-mix`, or `accent` tint for quiet controls |
| **Active** | One step darker/brighter than hover + `translate-y-px` press |
| **Focus** | `focus-visible:ring-3 ring-ring/50` + `border-ring` (sky-blue ring — never removed) |
| **Disabled** | `opacity-50` + `pointer-events-none` |

Applied to `Button` variants (`default`, `outline`, `secondary`, `ghost`,
`destructive`, `link`) and all inputs/links. See
`jarvis-app/components/ui/button.tsx` and `jarvis-app/app/globals.css`.
