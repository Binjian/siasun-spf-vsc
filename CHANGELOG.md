# Changelog

## 0.3.4

- Default to four spaces per indentation level in SPF files. Block snippets and formatting follow your SPF editor settings, even in files with mixed indentation.
- Tidy RC5 expressions and RC4 offsets, separate inline comments from code and trim trailing whitespace on instructions.

## 0.3.3

- Switch between Knowledge, Coding, Template and Analysis above the message box. Each tab keeps its own draft, controller choice and conversation while replies continue in the background.
- Use the sidebar in English or Simplified Chinese according to the VS Code display language.

## 0.3.2

- Open `.txt` and `.TXT` files as SPF source in VS Code and the bundled Emacs and Neovim configurations.
- Keep editor smoke tests quiet on success and show full logs on failure or with `--verbose`.

## 0.3.1

- Indent RC5 instructions and comments under each `LABEL` in both document and selection formatting. Keep setup lines, top-level labels and `END` flush left.

## 0.3.0

- Connect to an optional personal account and review its expiry, capabilities and usage limits.
- Use the SPF Assistant sidebar for saved questions, validated program drafts, category-based templates and source analysis.
- Review references and read-only annotation diffs, stop streams and delete saved sessions.
- Keep legacy Ask and Draft commands and all offline editing features available.

## 0.2.0

- Export the offline server as a standalone executable with Emacs and Neovim setup guides. Clients without snippet support receive completions with plain text operands.
- Bundle a local language server for RC4 and RC5 linting, completion, hover help, definitions and document symbols.
- Add **Format Document** and **Format Selection** with dialect-aware indentation and spacing. Use VS Code's `editor.formatOnSave` setting to opt into formatting on save.

## 0.1.0

- Add offline RC4 and RC5 syntax checks, instruction completions, hovers and jump navigation for SIASUN SPF.
- Add opt-in questions and program drafts through llm-backend.
