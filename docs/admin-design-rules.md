# Admin design rules

How the Bitpify admin looks and behaves. The reference is the established conventions of e-commerce admins: a merchant coming from another platform should never have to learn something new here. Every rule below is something the admin already does; keep it that way.

## Actions

- **One primary action per page.** The page header may hold one `btn-primary` (for example *Add product*) and at most three secondary buttons. A card with its own form uses a secondary `btn` for its Save, so the page never shows two competing primaries.
- **No actions at the bottom of a page.** Save lives in the contextual save bar at the top (appears when a form changes; *Discard* resets the form).
- **Name the action.** Buttons say what they do (*Delete page*, *Publish draft*), never *OK* or *Yes*. A destructive action opens a confirmation modal (`data-confirm="Question? Consequence."`: the text before the first `?` is the heading, the rest is the explanation) and the confirm button copies the verb and looks destructive.
- **No `confirm()` and no `alert()`.** Use the modal (`ask()` in `public/js/admin.js`).

## Feedback

- **Toasts, not banners.** After an action, `flash(c, 'ok' | 'err', message)` shows a toast at the top. Successes leave after 5 seconds, errors stay until dismissed. Keep messages short and specific; say what to do when something failed.
- **Loading.** The top loading bar shows on every navigation or submit; a button that is saving shows its own spinner.
- **Persistent warnings** (an order that needs attention, a missing setup step) stay inline on the page they concern, not in a toast.

## Colour is state

Badges and tones follow the state of the thing, never its kind.

| Tone | Class | Use |
|---|---|---|
| Green | `b-ok` | Done, live, active, connected |
| Blue | `b-info` | Information, drafts, defaults, roles |
| Amber | `b-warn` | Needs attention: unfulfilled, pending, unverified |
| Red | `b-bad` | Failed, missing, broken |
| None | `badge` | Neutral: archived, not set |

Products use `ProductBadge` everywhere (Active / Draft / Archived). Text and badges keep 4.5:1 contrast; axe checks every admin page, and `test/contrast.test.ts` checks the palette itself (axe can't measure contrast without layout).

## Empty states

Say *why* it is empty and give *one* next step: **No collections yet** + a link to create one; **No subscribers yet** + where they come from. Never a bare "None".

## Fields

- Every field has a visible `<label>`. Help goes in a `hint`, errors say what is wrong and how to fix it.
- Money is typed in the shop currency with a decimal point and validated on the server; numbers carry `min`/`max`/`step` that match the server's limits.
- Picking from many items (products, collections) uses the picker (`<select multiple data-picker="products">`): a Browse button, a searchable dialog and chips. It degrades to the plain list without JavaScript.

## Wording

General e-commerce words (items, products, edition size), never collector or coin jargon. Sentence case for headings and buttons.

## Layout and spacing

- Spacing sits on a 4px grid. Use the utility classes (`mt-8`, `mb-12`, `fs-12`, `fw-6`, `flex-1`, `m-0`, ...) in `src/views/css.ts` instead of inline `style=` for margins and type sizes. Add a class rather than a new inline style.
- The page is a full-height column; the footer stays at the bottom however short the page is.

## Safety

- No inline scripts (strict CSP); the admin has one script, `public/js/admin.js`.
- Everything works with the keyboard: dialogs trap focus and close on Escape, toasts dismiss on Escape.
