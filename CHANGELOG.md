# Changelog

## 0.10.0

- Edit SPF notebook cells with RC4 and RC5 diagnostics, magic completion, notebook-local jobs, SPF+ signatures and embedded HOST highlighting.
- Run local Jupyter kernels with siasun-spf-jupyter 0.4.0. Inspect registers, step through recorded traces, send selections and convert source to and from notebook cells.
- Review SDK linkage and HOST permissions for each session. Preview offline guidance and copy drafts to new cells for review.

## 0.9.0

- Complete and check bounded UTF-8 strings, named enum values, byte buffers and writable register arrays for C, C++ and Rust calls in RC4 and RC5 SPF+.
- Keep syntax highlighting and signature help accurate when quoted arguments contain escapes, commas or comment markers.
- Review decoded arguments, return values and named `INOUT` updates in each offline call trace. Use the matching parser and compiler from `spf-libraries-phase10-v1`.

## 0.8.0

- Complete approved SPF+ library calls and record fields, inspect signatures, and locate invalid imports, arguments and destinations.
- Review a local SDK for RC4 or RC5, check calls using its cached signatures and authorize an offline static or dynamic library trace once per run.

- Enable `siasunSpf.guidanceLean` to require a Lean comparison for each generated or repaired block. Review the state count in the diff title or inspect register differences when a check fails.

## 0.7.0

- Edit typed Python, Rust, C and C++ host blocks in SPF+ with embedded coloring, snippets, completions, signature help and navigation.
- Inspect RC4 or RC5 call sites in a trusted workspace. Run reviewed code with one-time approval and view actual arguments, results and source diagnostics.
- Keep native SPF export separate from hosted execution. Guest processes have local user privileges.

## 0.6.0

- Refresh the RC4 and RC5 grammars and add completions for byte operations, arc motion, point configuration, root-pass recording and fastening.
- Navigate to taught points and called jobs. Rename a position index within a single job and inspect point and axis warnings.
- Edit `.spfplus` and `.spf+` sources with a dedicated parser, highlighting, snippets and symbol navigation.
- Use the optional Python binding in a trusted workspace to check complete jobs against a profile and generate RC4 or RC5 programs from SPF+.

## 0.5.0

- Get operand suggestions and signature help as you type. Complete points, registers, ports, frames, jump targets and job names. VS Code finds `CALL` candidates in the current workspace folder. Standalone clients use open SPF documents.
- Use **Find All References** and **Rename Symbol** on RC4 and RC5 labels. Rename checks for conflicts and validates the edited program before returning changes.
- Press Enter after a block header to insert the matching terminator in VS Code. Set `siasunSpf.autoCloseBlocks` to `false` to disable this behavior.
- Use **Preview Dialect Conversion** to inspect a read-only diff. Apply the reviewed change in one undoable edit or close the comparison to cancel. A stale preview cannot overwrite newer source.

## 0.4.1

- Undo and Redo now restore the file's dialect along with its text. Switching back while the converted file is still open and unchanged also restores original label names and formatting.
- Choose **Use RC4 without rewriting** or **Use RC5 without rewriting** for a single switch without changing your settings.
- Review warnings about label renumbering and motion stops. If a conversion fails, use **Show Source** to jump to the problem line.

## 0.4.0

- Detect RC4 or RC5 and format `.spf` and `.txt` files on open in VS Code's SIASUN SPF mode. Ambiguous files show **SPF RC5 (assumed)** with a hint in the status bar.
- Convert supported instructions in one undoable edit when switching a file between RC4 and RC5. If conversion fails, the dialect changes with a warning and the source stays intact.
- Set `siasunSpf.autoFormatOnOpen` or `siasunSpf.autoRewriteOnDialectChange` to `false` to disable either automatic edit. Both default to `true`.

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
