# SPF language tooling for VS Code, Emacs and Neovim

Version 0.1.1 provides offline linting and navigation through VS Code providers.
The 0.2.0 build moves those features into a bundled language server and adds
formatting for both RC4 and RC5. Marketplace publication is a separate step.

## Implementation

1. **Share parsing and analysis.** Use the bundled Tree-sitter WASM parsers
   for syntax diagnostics, local label checks and formatting. Keep UTF-16
   offsets relative to the whole document, even when a job contains headers
   and only the instructions between `#INST` and `#PARAM` are parsed.
2. **Run the server locally.** VS Code starts the Node.js server and exchanges
   Language Server Protocol (LSP) messages over standard input and output.
   The client supplies the active dialect and diagnostics setting for each
   document. The server publishes diagnostics and answers completion, hover,
   definition and document symbol requests. VS Code retains highlighting,
   auto-indentation, commands, backend consent and credentials.
3. **Format instructions.** Use the syntax tree to distinguish nested blocks
   from RC4 jumps and RC5 inline conditions. Return whitespace edits for the
   document or selected range. Honor the editor's indentation settings and
   preserve strings, comments, line endings and metadata. Reparse the result
   and discard edits if the program structure or non-whitespace tokens change.
4. **Detect and switch dialects in VS Code.** On opening a `.spf` or `.txt`
   file in SIASUN SPF mode, infer its dialect from the instructions and
   offer a status bar hint if RC5 is assumed. Format once on open. On an
   explicit dialect switch, check syntax and labels before and after
   conversion. Apply edits only to the matching document version.
   Standalone clients still choose their own dialect.
5. **Package for desktop VS Code.** Include the client, server, dependencies
   and grammars in one VSIX. Standard VS Code [formatter settings](../README.md#formatting)
   control formatting on save. Existing dialect and diagnostic settings carry
   over from 0.1.1.
6. **Distribute the server independently.** [Package the standalone executable](development.md#standalone-language-server)
   and verify the example configurations in [Emacs](emacs.md) and [Neovim](neovim.md).
   Return plain text completions when a client lacks snippet support.

## Before release

Run the [build and test procedure](development.md#build-and-test) against both
the source build and the packaged extension in an isolated editor profile.

| Check | Expected result |
| --- | --- |
| Open RC4 and RC5 files offline in VS Code | The status bar detects each dialect. Completions, hover help, labels and Outline work without duplicate results. |
| Open a file containing only `NOP` and `END` | **SPF RC5 (assumed)** appears with a tooltip even when the configured default is RC4. |
| Switch between RC4 and RC5 | One Undo restores supported source. Unsupported instructions trigger a warning and leave the source intact. |
| Disable `siasunSpf.autoFormatOnOpen` or `siasunSpf.autoRewriteOnDialectChange` | The corresponding edit is skipped. Dialect detection and selection still work. |
| Edit an invalid instruction or jump | Problems refresh after edits. Fixing the issue or disabling diagnostics clears it. |
| Format nested blocks, jumps and inline conditions | Indentation follows syntax. A second run produces no edits. |
| Format a selection in a job with Unicode, CRLF and quoted section markers | Changes stay in the requested range and preserve strings and exported job data. |
| Format a malformed, oversized or timed-out job | The document remains unchanged. |
| Enable format on save for SPF | Saving applies the same formatting as **Format Document**. |

After verification, record the revision in the parent repository and distribute
the tested VSIX and standalone archive separately. Controller-specific register
checks and cross-file job analysis remain future work.
