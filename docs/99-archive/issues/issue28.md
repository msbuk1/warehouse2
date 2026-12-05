# Issue 28: Chat Panel Does Not Render Markdown Tables — LLM Output Displays as Raw Text

**Severity:** 🟡 Moderate
**Reported:** 2026-06-18
**Component:** AI Chatbot / Frontend

---

## Description

The LLM frequently returns structured data as markdown tables (e.g., product lists, stock levels, order summaries). The chat panel's `formatContent()` function in `app/static/js/chat.js` only handles three markdown features: `**bold**`, `` `code` ``, and `\n` → `<br>`. Tables, headers, lists, and italic text are rendered as raw text.

For example, the LLM returns:

```
| Product | Qty | Price |
|---------|-----|-------|
| USB Cable | 50 | £1.20 |
| HDMI Adapter | 30 | £5.00 |
```

This displays in the chat panel as literal pipe characters and dashes — unreadable.

## Impact

- Tool results that the LLM formats as tables appear as raw text
- Users cannot easily scan structured data
- Undermines the value of the LLM's natural language formatting

## Recommended Fix

Replace the minimal `formatContent()` with a proper markdown-to-HTML converter that handles:
- **Tables** (`| col | col |` with separator row) → `<table class="chat-table">`
- **Headers** (`#`, `##`, `###`) → `<h3>`, `<h4>`, `<h5>`
- **Bold** (`**text**`) → `<strong>`
- **Italic** (`*text*`) → `<em>`
- **Bold+italic** (`***text***`) → `<strong><em>`
- **Unordered lists** (`- item`) → `<ul><li>`
- **Ordered lists** (`1. item`) → `<ol><li>`
- **Code blocks** (`` ```lang\ncode\n``` ``) → `<pre class="chat-code-block"><code>`
- **Inline code** (`` `code` ``) → `<code>`

Add corresponding CSS in `base.html` for `.chat-table`, `.chat-code-block`, `.chat-h3`/`.chat-h4`/`.chat-h5`, and `.chat-list` classes. Tables should use Bootstrap's `table table-sm table-bordered table-striped` classes for consistent styling with the rest of the AdminLTE theme.

No external library needed — regex-based conversion is sufficient for the limited markdown subset the LLM produces.
