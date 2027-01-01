---
name: Seemplify
description: One design system for every Seemplify app
colors:
  canvas: "#efede7"
  surface: "#fffdfa"
  surface-muted: "#f5f2ec"
  ink: "#191816"
  muted: "#5d584f"
  subtle: "#6d675f"
  line: "#d7d2c8"
  line-strong: "#c7c0b5"
  positive: "#12705f"
  warning: "#955509"
  danger: "#b03a3a"
typography:
  title: { fontFamily: "Instrument Sans", fontSize: "1.5rem", fontWeight: 600, lineHeight: 1.25 }
  section: { fontFamily: "Instrument Sans", fontSize: "1.125rem", fontWeight: 600, lineHeight: 1.4 }
  body: { fontFamily: "Instrument Sans", fontSize: "0.875rem", fontWeight: 400, lineHeight: 1.5 }
  label: { fontFamily: "Instrument Sans", fontSize: "0.875rem", fontWeight: 500, lineHeight: 1.43 }
  small: { fontFamily: "Instrument Sans", fontSize: "0.75rem", fontWeight: 400, lineHeight: 1.5 }
rounded: { sm: "4px", md: "8px", lg: "12px" }
spacing: { xs: "4px", sm: "8px", md: "12px", lg: "16px", xl: "24px", 2xl: "32px" }
---

# Seemplify design system

## Overview

People use Seemplify at work, often all day, to run payroll, leave, hiring and reviews. Screens are plain, quick to scan and honest about what is happening. One font, one set of neutrals, one shape scale and one loading mark run through every app. Each app keeps its own accent colour. Everything works in light and dark.

The source is [design-system/](design-system/). The apps deploy separately, so `npm run design:sync` copies the shared files into each one. Edit the source, never a copy. To see everything on one page, open [design-system/index.html](design-system/index.html). To hand it to someone outside the repository, run `npm run design:export`.

## Colors

Use tokens, not hex values. In Tailwind they are `bg-suite-surface`, `text-suite-muted`, `border-suite-line` and so on. In CSS they are `var(--suite-surface)`.

| Token | Light | Dark | Use |
|---|---|---|---|
| canvas | #efede7 | #0f0e13 | Page background |
| surface | #fffdfa | #19171f | Cards, tables, dialogs, fields |
| surface-muted | #f5f2ec | #141219 | Hover, table heads, quiet areas |
| ink | #191816 | #f7f5fa | Main text |
| muted | #5d584f | #aaa3b2 | Supporting text |
| subtle | #6d675f | #8f8899 | Placeholders, timestamps |
| line, line-strong | #d7d2c8, #c7c0b5 | #302d38, #403b49 | Dividers, field borders |
| positive | #12705f | #36c69e | Done, approved, paid |
| warning | #955509 | #e1a34e | Needs attention |
| danger | #b03a3a | #ef7777 | Failed, removing something |

Each status colour has a `-soft` partner for the background behind it. Text in a status colour is readable on canvas, on surface and on its own soft background.

**Accents belong to the app.** Each app sets `--suite-accent`, `--suite-accent-soft`, `--suite-action` and `--suite-action-ink`: Seemplify purple (#7047eb, #8b6cff on dark) in Payroll, Leave, Time & Attendance and Recruiter, and blue in Performance. Payroll's own pages use amber for the main button. Where an app sets `--suite-action`, the main button takes that colour instead of the accent. Use the accent for the main action, the selected item and links. Do not use it as decoration.

## Typography

Instrument Sans is the only interface font. It is served from our own files, so no page asks Google for it. It has no naira sign, so we bundle Inter's ₦ for that one character.

| Role | Size | Weight |
|---|---|---|
| Page title | 24px (30 to 40px on a home dashboard) | 600 |
| Section title | 18px | 600 |
| Body, fields, tables | 14px | 400 |
| Label, button | 14px | 500 |
| Supporting text | 12 to 13px | 400 |

- Text people must read is at least 12px.
- Use weights 400, 500, 600 and 700. Heavier Tailwind classes resolve to 700.
- Write in sentence case. No wide-spaced capitals above headings.
- Tables use equal-width digits already. Add `suite-numbers` to money shown elsewhere. Align number columns right.
- Keep paragraphs under about 70 characters a line.

## Layout

- Space in steps of 4px: 4, 8, 12, 16, 24, 32. Related things sit closer than unrelated things.
- One main action per screen, at the top right on desktop.
- Prefer sections with a heading and a line to cards inside cards.
- At phone width, columns stack, tables scroll inside their own box and the page never scrolls sideways.
- Things people press are at least 40px tall, or 36px in Experience, which is denser. Set `--suite-control` to change it for an app.

## Elevation & Depth

There are two shadows. `--suite-shadow` is for a raised card. `--suite-shadow-overlay` is for menus and dialogs. Tailwind's `shadow-sm` to `shadow-lg` give the first; `shadow-xl` and `shadow-2xl` give the second. A flat card with a line needs no shadow. Never use a coloured shadow or a glow.

## Shapes

- 4px: status labels and other small things
- 8px: buttons, fields, cards (`rounded-md`, `rounded-lg`)
- 12px: dialogs and large panels (`rounded-xl` and up)
- Full circle: avatars, toggles and count badges only

## Components

### Buttons

React apps with a `components/ui/button.tsx` use the shared `Button`. Other pages use `.suite-button`.

| Kind | React | CSS | When |
|---|---|---|---|
| Main | `default` | `.suite-button` | The one thing to do here |
| Second | `outline` | `--secondary` | Other choices |
| Quiet | `ghost` | `--quiet` | Row actions, toolbars |
| Danger | `destructive` | `--danger` | Removing something |

- The label says what happens: "Approve payroll", not "Submit" or "OK".
- `<Button busy={saving}>Save</Button>` shows the loading mark and stops a second press.
- A button with only an icon needs an `aria-label`.
- Buttons are never pills.

### Fields

Put a label above every field. A placeholder is an example, not a label. Help goes under the field. An error replaces the help, says how to fix it, and the field gets `aria-invalid="true"`. CSS: `.suite-field-label`, `.suite-field`, `.suite-help`, `.suite-help--error`.

### Tables

Heads are 13px, weight 500, in muted ink. Rows are split by a line, not by stripes. Numbers align right. Show totals in weight 600. CSS: `.suite-table`, with `.is-number` on number cells.

### Dialogs

Use a dialog to confirm something hard to undo, or for a short form. The title is the question: "Remove NHF from this template?" The buttons answer it: "Remove NHF" and "Keep it". Focus moves in when it opens and returns when it closes. Escape closes it. CSS: `.suite-dialog`.

### Notices and status

A notice says what happened and what to do next, in plain words. It never shows a code or a raw server message. CSS: `.suite-notice`, `.suite-status`, each with `--positive`, `--warning` or `--danger`. Colour is never the only signal; the words say it too.

### Empty screens

Say what will appear here and give the button that starts it.

### Loading

`BusyMark` is the only loading mark.

- It takes the text colour around it. Its eyes appear from 24px up.
- Put words beside it that say what is loading, such as "Loading payroll runs", in a container with `role="status"`. With no words, pass `aria-label`.
- Say only what is true. No invented steps, percentages or timed messages.
- When the layout is known, prefer a grey outline of the page.
- It stays still for people who ask for reduced motion.
- A refresh icon may still turn while its own refresh runs.

### Logos and marks

Every product has one mark: a single soft shape in one colour, with a simple cut-out. Seemplify's own mark is the loader at rest. See them all in `design-system/logos.html`.

- Use `<ProductMark />` in React apps. Always put the product's name beside it.
- Never recolour, outline, tilt or animate a mark, and never put it on a coloured tile. It lightens by itself on dark backgrounds.
- A mark identifies a product. For actions and menu items, use the icons below.
- Only Experience smiles. Do not add faces to other marks.
- To add a product, add its shape and a colour no other product uses to `design-system/logos/build.mjs`, then follow `design-system/README.md`.

### Action icons

Cards that start a task, and large empty screens, use `<ActionIcon name="approvals" />`: a solid soft object on a paler blob, in the app's own colour. See the full set in `design-system/icons.html`.

- Use the same picture for the same job in every app. Approvals is always the clipboard with a tick.
- Show them at 36px or larger. In buttons, menus and table rows use a small icon.
- Never put one in a tile or a circle, and never use one as a logo. A product mark is one solid shape with no blob behind it.
- To add one, draw it in `design-system/icons/build.mjs`, then run `node design-system/icons/build.mjs` and `npm run design:sync`.

### People

Show a person with `class="user-mark"`: their initials or photo in the soft shape. The signed-in person is purple in every app. Other people in lists use `user-mark user-mark--other`, which is neutral, so colour never suggests a ranking.

### Small icons

Menus, buttons and table rows use our own small icons. Import them from `SeemplifyIcons` (Performance's Material screens use `SeemplifyMuiIcons`). Pages without React carry the SVG inline with `class="suite-glyph"`. See the full set in `design-system/small-icons.html`.

- A thing (a person, a calendar, a payslip) is a solid soft shape with rounded cut-outs, like the marks and the action icons. A direction or control (arrow, plus, close) is one thick rounded stroke.
- Show them at 16px in buttons and menus, and 20px elsewhere. They have one weight, so `strokeWidth` does nothing.
- Give a star, heart, bookmark, circle or square a `fill-` class to show it as chosen.
- Do not import `lucide-react` or `@mui/icons-material`. Only company logos (GitHub, LinkedIn, Chrome) may come from there.
- Do not use sparkles or wands to mean "AI". Show what the feature does: a lightbulb for suggestions, a pen for drafting, a speech bubble for chat.
- To add one, draw it in `design-system/icons/small/shapes.mjs`, then follow `design-system/README.md`.

### Motion

Keep changes to about 160ms, using `--suite-duration` and `--suite-ease`. Motion shows what changed. Nothing floats, pulses or moves for decoration. A pulse is allowed on a live microphone or call.

## Do's and Don'ts

**Do**
- Use tokens and shared components before writing new ones.
- Check light, dark and phone width before finishing.
- Write what the person can do, in words they use.

**Don't**
- Use gradients on buttons, cards, icons, headings or page backgrounds. A fade over a photo or at the edge of a scrolling area is fine.
- Use gradient text, glass, blur, glows or grain.
- Put a coloured stripe down the side of a card or notice. Use a full border or a status label. A stripe is allowed to mark the selected or unread row in a list.
- Bounce, float or overshoot.
- Add another font, or load one from Google.
- Put white text on anything lighter than a 600 shade.

`npm run design:check` finds most of these, and any copy that has drifted. For a deliberate exception, write `design-allow:` and the reason on the line above.

**Outside the system:** the children's LMS keeps its playful fonts, and emails and printed documents keep their own styles.

## Roles and menus

There is one menu and one home page per app. The person's role decides what is in them. Never add a switch between "admin" and "personal" views, and never remember a mode.

- A person's own work comes first in the menu. Role areas follow as named groups: Team, then Administration or the app's own HR groups, then Settings. People comes last.
- Group a person's own items (My work, My pay, My time) only when they also have role areas. Staff see their own items directly.
- Home shows the person's own work and anything waiting for their decision. Payroll is the exception: for HR, running payroll is the main job, so it comes first.
- Give a list of other people's records its own address (`/corrections`, `?view=team`), so a link opens the same thing every time. The role still limits what that address shows.
- On a single record, who owns it decides the buttons. The owner submits and edits; a reviewer decides. Nobody approves their own record.
- The menu is only presentation. The server must check the role on every request, and roles come from Seemplify Identity.

## Every screen, working and not working

Design and test all of these before a screen is finished:

| State | What the person sees |
| --- | --- |
| Loading | The busy mark with one true line about what is loading |
| Working | The content, with one main action |
| Empty | Why it is empty and the next step, or "You are all caught up" when nothing is wrong |
| No result | What was searched, and a way to clear it |
| Failed to load | What could not be loaded and a Try again button. Never "Request failed with status code 403" |
| Failed to save | The error beside the action. What was typed stays on the page |
| Not allowed | Who the page is for, what this person can use instead, and who can change their access |
| Signed out | A sign-in button that returns to the same page |
| Offline or slow | What still works, and that nothing was lost |
| Done | What happened, and undo when it is possible |

Test each state as staff, as a line manager, and as HR. The local stack has one test person for each.
