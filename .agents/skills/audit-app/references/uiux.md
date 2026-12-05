# UI/UX Checklist

Use this to find broken, missing, confusing, inaccessible, or unfinished parts of the interface. Test the real app when possible; source-only review cannot prove a flow works.

## Inventory first

- List every route/page and how it is reached.
- List every navigation item, tab, link, button, menu item, and form action.
- Identify the primary flows: onboarding, sign-in, create, edit, delete, search, filter, export, settings, billing, sign-out.
- Identify the app type and the viewports/users that matter.
- Note what is intentionally out of scope.

## Dead links and missing pages

- Check all internal links for valid destinations.
- Flag `href="#"`, `href=""`, `javascript:void(0)`, placeholder URLs, and links to removed routes.
- Check buttons that look navigational but have no handler.
- Check nav items that lead to a 404 or a blank state.
- Check footer, legal, help, pricing, and account links for missing pages.
- Check external links for obviously broken URLs; do not crawl the whole internet.
- Check that all buttons do what their label says; a “Save” that only closes a dialog is a bug.

Useful searches (adapt to the framework):

```sh
rg -n 'href="#"|href=""|to="#"|src=""|alt=""|TODO|Coming soon|placeholder'
rg -n '<a |<Link |<button |onClick|@click|href='
```

## Navigation and state

- Back, forward, refresh, and deep links behave correctly.
- The current page, tab, filter, and view are visible.
- URL reflects state where the framework expects it (route, tab, search, pagination).
- Dialogs and drawers can be closed with Escape, a close button, and a backdrop click.
- Closing a dialog restores focus to the trigger.
- Unsaved changes are protected when navigating away.
- Error and empty states do not trap the user.
- The app works after a hard refresh and after returning in a new tab.

## Forms

- Every control has a visible label (or an accessible label for icon/search fields).
- Correct input types and autocomplete attributes.
- Validation happens at the right time and explains how to fix the problem.
- Errors are inline and focus moves to the first invalid field.
- Required fields are marked and explained.
- Submit stays enabled until submission starts; show progress during async work.
- Prevent duplicate submissions.
- Preserve entered values after validation errors.
- Success and failure both produce clear feedback.
- Destructive actions require confirmation or provide undo.
- Date/time, currency, and phone fields match the user's locale.
- Long values, paste, and autofill work.

## Feedback and states

- Loading: visible, not a blank screen; skeleton or status text.
- Empty: explains what is missing and offers the next action.
- Error: what happened and how to recover; no raw stack traces.
- Success: visible confirmation; the changed state is reflected.
- Offline and slow network: graceful behavior.
- No results: filters/search can be cleared.
- Partial data: missing fields do not break the layout.
- Long content: titles, names, notes, and code wrap or truncate.
- Large lists: pagination, virtualization, or a clear “load more”.
- Disabled controls explain why they are disabled.
- Locked/paid features show a path forward.

## Accessibility

- Keyboard: every interactive element is reachable and operable.
- Focus: visible, logical order, trapped in modals, restored on close.
- Semantics: native buttons/links before ARIA; correct heading hierarchy.
- Names: labels, `aria-label`, alt text, icon-only controls.
- Screen reader: live regions for async updates and validation.
- Contrast: text, borders, focus rings, disabled states, and dark mode.
- Non-color cues for status, priority, errors, and required fields.
- Motion: respects `prefers-reduced-motion`; no essential information in animation.
- Zoom: usable at 200%; no horizontal scroll at 320px.
- Touch: targets are large enough, with spacing; gestures have tap/keyboard alternatives.
- Media: captions/transcripts where needed; decorative media hidden.
- Forms: instructions are associated, errors are announced.

## Responsive and layout

Test at 320, 390, 768, 1024, and 1440px (and landscape where relevant).

- No horizontal page scroll unless deliberately contained.
- Headers/footers do not cover focused elements or content.
- Mobile navigation is reachable and closable.
- Tables, calendars, and boards adapt without hiding essential data.
- Text does not overflow buttons, cards, or inputs.
- Safe areas for notches and bottom bars.
- Sticky elements do not block dialogs or toasts.
- Tap targets and scroll containers work on touch.
- Orientation changes do not break the layout.

## Visual hierarchy and consistency

- One clear primary action per screen.
- Consistent spacing, type scale, button styles, and terminology.
- The eye lands on what matters; secondary actions are quieter.
- Error, warning, success, and disabled states are visually distinct.
- Icons are consistent and understandable; icon-only controls have labels.
- Motion is purposeful and does not delay the user.
- The design works in both light/dark or reverse modes if offered.
- No generic placeholder content, lorem ipsum, fake stats, or unfinished copy.

## Copy and content

- Buttons say what happens: “Save changes”, not “Submit”.
- The same action keeps the same name through the flow.
- Errors state the problem and the next step.
- Empty states invite action.
- Tone is consistent and helps the user.
- Numbers, dates, and plurals are correct.
- No jargon the target user would not understand.
- Headings and labels are specific.

## Browser test routine

If browser tools are available:

1. Open the app on localhost.
2. Capture console errors/warnings and failed network requests.
3. Check every nav item, link, button, tab, menu, and footer link.
4. Run the primary flows end to end.
5. Test add, edit, delete, cancel, undo, validation, and empty states.
6. Test keyboard-only navigation and focus visibility.
7. Test 320, 390, 768, 1024, and 1440px.
8. Test refresh, back/forward, and a deep link.
9. Test slow/offline behavior if the app supports it.
10. Stop any server you started.

Record the route/viewport/step for each issue. Screenshots help, but textual reproduction steps are required.

## Severity for UX findings

- `Critical`: the app cannot be used for a core task; data loss; inaccessible primary flow.
- `High`: a common flow is broken, a primary page is missing, or accessibility blocks keyboard/screen-reader use.
- `Medium`: confusing or inefficient flow, missing feedback, poor mobile behavior, significant visual defect.
- `Low`: polish, minor copy, small spacing/consistency issues.
- `Info`: suggestion or observation.

## Before you finish

- Every missing page/link has a location or route.
- Every interaction you claim works was actually exercised, or is marked unverified.
- Findings distinguish a broken flow from a design preference.
- The report says what was not tested and why.
