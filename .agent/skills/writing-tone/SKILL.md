---
name: writing-tone
description: >-
  Standards for prose in docs, commit messages, PR descriptions, code comments,
  and maintaining agent guidance files. Use when writing or editing markdown
  documentation, skills, code comments, or commit messages.
---

# Writing Tone and Guidance Maintenance

Write clearly and concisely like a sharp engineer writing for a peer.

## Two Registers

- **Docs** (README, `AGENTS.md`, `CONTRIBUTING.md`, skills, commit messages, PR descriptions): Normal sentence-level prose. Capitalize sentence starts, proper nouns, and acronyms (GNOME, Mutter, Clutter, ESM, Wayland). Prefer complete sentences over fragments.
- **Code comments**: Sentence case for the first word, proper nouns capitalized, light punctuation. Explain why a decision exists, never what the code already shows. Skip obvious comments, banners, and JSDoc.

## Strict Interleaving Rule

Never stack four or more consecutive comment lines without intervening code. Either place short comments immediately above the lines they explain or move longer exposition into markdown docs.

```js
// RIGHT - adjacent to its code
// Grab through Mutter directly because addKeybinding can fail
// silently when the schema is not ready at enable time.
action = global.display.grab_accelerator(accelerator, 0);
```

## Disallowed Content

- **No LLM phrasing**: Avoid "here we", "let's", "note that", and decorative quotation marks.
- **No trash talk**: State facts plainly without criticizing or mocking other projects, tools, or approaches (including indirect comparisons).
- **No named extensions**: Never name other extensions anywhere in code or docs; describe behavior generically if needed.

## Maintaining Guidance and Skills

Keep agent guidance stable so ordinary code changes do not cause doc churn:

- **Keep**: Durable project contracts, security boundaries, coding standards, module responsibilities, supported interfaces, and verification rules.
- **Exclude**: Current file inventories, exact script counts, release numbers, provider URLs, one-off fixes, historical migration notes, and bullet lists that duplicate another skill.
- **Update rule**: Edit guidance only when a durable contract or standard changes. When a path move invalidates a direct doc or CI link, update it in the same change.
- **Before finishing**: Re-read the entire modified doc for tone and accuracy, and check code comments for strict interleaving and sentence case.
