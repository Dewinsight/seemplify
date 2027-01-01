# Shared UI source

The rules are in [DESIGN.md](../DESIGN.md). This folder holds the files the apps share.

| File | Goes to |
|---|---|
| `suite/suite.css`, `suite/fonts/` | Every app: font, colour, shape and shadow tokens, plus CSS components |
| `suite/tailwind-preset.cjs` | Apps on Tailwind v3 |
| `react/button.tsx` | Recruiter, Digilog, AI Interview, Experience |
| `react/BusyMark.tsx` | React apps |
| `logos/` | Product marks, tab icons, the Seemplify logo, and the sign-in portal's app icons |
| `logos.html` | Nowhere. Open it to see every mark and the loader |
| `icons/` | Action icons for Payroll, Leave, Time & Attendance, Performance, Recruiter and the sign-in portal |
| `icons.html` | Nowhere. Open it to see every action icon |
| `icons/small/` | Small icons for menus, buttons and rows, in every React app |
| `small-icons.html` | Nowhere. Open it to see every small icon |
| `export.mjs` | Nowhere. Makes the file to hand to designers and partners |
| `outline.mjs` | Nowhere. The soft shape that marks and icons are drawn with |
| `index.html` | Nowhere. Open it to see everything on one page |

```bash
npm run design:sync     # copy into every app
npm run design:check    # fail if a copy has drifted or a page breaks a rule
```

To add an app, add its folders to the list in `sync.mjs`, import `suite.css` after the app's other stylesheets, and set its accent.
Leave keeps its own `button.tsx`, because it does not use the packages the shared one needs. Its classes match by hand.

## Changing a mark

The marks are drawn in `logos/build.mjs`. Everything else in `logos/` that says "Generated" is made from it.

```bash
node design-system/logos/build.mjs     # draw the marks
node design-system/logos/render.mjs    # make the PNG and ICO files (needs Payroll's packages and Chrome)
npm run design:sync
npm run design:check
```

## Changing a small icon

The drawings are in `icons/small/shapes.mjs`, with the older library names each one stands in for.

```bash
npm install --no-save pathkit-wasm           # once; it turns each drawing into one clean outline
node design-system/icons/small/build.mjs
npm run design:sync
npm run design:check
```

## Handing the system to someone else

```bash
npm run design:export
```

This writes `design-system/export/seemplify-design-system.zip`: a page and a PDF that show everything, logos and icons as SVG and PNG, sheets for Figma, colour tokens, fonts and the React components. It needs Payroll's packages and Chrome. The folder is not kept in Git.

## Seeing the apps on your computer

`scripts/local-stack.mjs` starts a local database, Seemplify Identity, Payroll, Leave, Time & Attendance and Performance, with two test users. It uses no production setting and sends no email.

```bash
node scripts/local-stack.mjs build     # once, and after changing a web app
node scripts/local-stack.mjs start     # or: start payroll leave
node scripts/local-stack.mjs reset     # delete the local data
```
