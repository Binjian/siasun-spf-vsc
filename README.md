# SPF Assistant for SIASUN

Write SIASUN Script Language (`.spf`) programs in desktop VS Code. The extension starts a bundled language server with separate RC4 and RC5 parsers. Linting, completions, hover help, label navigation and formatting work offline, including in Restricted Mode. You can also connect a compatible llm-backend for questions and program drafts.

## Emacs and Neovim

The standalone `siasun-spf-lsp` executable provides the same offline language
features over stdio. One installation serves both editors. The Linux x86-64
archive includes the runtime, both parsers, editor configurations and examples.
The optional AI commands remain in VS Code.

- [Install with Emacs and Eglot](https://gitlab.com/siasunx1/siasun-spf-vsc/-/blob/arch-migrate/docs/emacs.md)
- [Install with Neovim's built-in LSP client](https://gitlab.com/siasunx1/siasun-spf-vsc/-/blob/arch-migrate/docs/neovim.md)

In a source checkout, run `npm ci` and `npm run package:lsp` with Node.js
26.9 or newer. See `docs/development.md` for the distribution checks.

## First program

1. Install the VSIX with **Extensions → … → Install from VSIX…** or run `code --install-extension siasun-spf-0.2.0.vsix`. Use VS Code 1.96 or later.
2. Open a `.spf` file or run **SIASUN SPF: New Program** from the Command Palette. The starter contains only `NOP`, an editable comment and `END`.
3. Check **SPF RC5** in the status bar. Click it to select RC4 for a legacy job. This changes the active document until closed. Set `siasunSpf.dialect` to `rc4` or `rc5` in user or workspace settings for a persistent default.
4. Type an instruction at the start of a line, press **Ctrl+Space** and use **Tab** to move through its operands. Hover over an instruction for help. Press **F12** on a jump target to find its label, or browse labels in Outline.

Try this RC5 counter in a scratch file. It uses an integer register and contains no motion or output commands.

```text
NOP
I[1] = 0
LABEL "count"
I[1] = I[1] + 1
IF I[1] < 3 : GOTO "count"
END
```

Rename only the jump target to see a warning in Problems. Both controller families use the same file extension. The editor never guesses the dialect or rewrites source when you switch it.

| Operation | RC4 | RC5 |
| --- | --- | --- |
| Initialize a counter | `SET I1 0` | `I[1] = 0` |
| Increment it | `ADD I1 1` | `I[1] = I[1] + 1` |
| Define a label | `L10` | `LABEL "count"` |
| Branch to it | `IF I1<3 L10` | `IF I[1] < 3 : GOTO "count"` |

## Local checks

The Problems panel shows syntax errors and, after successful parsing, duplicate or unresolved labels. For exported jobs, checks cover the instruction section from `#INST` up to `#PARAM`. Metadata, taught positions and external jobs are outside this check. The RC5 grammar expects `NOP` through `END` without internal blank lines. Its ordinary motion and application-specific motion forms differ. The more permissive RC4 grammar also accepts fragments.

Set `siasunSpf.diagnostics` to `false` to disable Problems entries. Local analysis skips files above one million UTF-16 units and reports a warning if parsing times out. Up to 100 issues appear per file.

## Formatting

Check the dialect in the status bar, then run **Format Document** or select lines and run **Format Selection**. The formatter indents blocks and adjusts spacing where the dialect permits it. For example, RC5 `I[1]=I[1]+1` becomes `I[1] = I[1] + 1`. RC4 motion parameters keep their compact form, such as `VJ=20`.

The formatter preserves comments, strings, line endings and job data outside the instruction section. It skips files with syntax errors, files over the analysis limit and jobs that time out. It also skips edits if the revised instructions parse differently.

To opt into formatting on save for SPF files, add these entries to your VS Code `settings.json`. Adjust the tab settings to match your project.

```json
{
  "siasunSpf.dialect": "rc5",
  "siasunSpf.diagnostics": true,
  "[siasun-spf]": {
    "editor.defaultFormatter": "robot-tools.siasun-spf",
    "editor.formatOnSave": true,
    "editor.insertSpaces": true,
    "editor.tabSize": 4
  }
}
```

## Optional online assistance

The extension offers two AI commands through **llm-backend**. AI assistance is off by default. The bundled language server runs independently, so you can lint, format and navigate SPF files without a backend connection.

```text
VS Code SPF extension
├── Local language server (LSP)
│   └── Linting, formatting, completion, hover help and navigation
└── AI commands
    └── llm-backend (HTTP with bearer authentication)
        ├── Knowledge base retrieval and model-generated answers
        └── RC4/RC5 program generation, validation and correction
```

### Supported AI features

| Feature | Support |
| --- | --- |
| Ask questions about SPF or explain selected code | **Ask About SPF** |
| Retrieve relevant documentation and examples | Backend knowledge base retrieval (RAG) |
| Generate an RC4 or RC5 program from a description | **Draft Program** |
| Validate drafts, correct errors and display remaining warnings | **Draft Program** and **Show Warnings** |
| Multi-turn chat or shared conversation history | Unavailable |
| Inline AI completion or direct edits to existing files | Unavailable |
| Workspace-wide code analysis | Unavailable |

### Connect to llm-backend

1. Use an approved deployment or start a configured backend from the `llm-backend` repository root with `uv run llm-backend`. The server needs its knowledge base, model and validation dependencies.
2. Open a trusted workspace. In VS Code user settings, set **SIASUN SPF › Backend URL** to the server's HTTPS base URL. HTTP is allowed on loopback. With Remote Development, loopback refers to the extension host. For a local server on the default port, add these entries to `settings.json`.

   ```json
   {
     "siasunSpf.backendUrl": "http://127.0.0.1:40000",
     "siasunSpf.dialect": "rc5"
   }
   ```

3. Run **SIASUN SPF: Set Backend API Key** from the Command Palette and enter the server's `FAST_API_KEY` value. The extension sends it as an `Authorization: Bearer` token and stores it in VS Code SecretStorage separately for each backend URL. Use **SIASUN SPF: Clear Backend API Key** to remove the key for the configured URL.

### Ask About SPF

Select a block of SPF code, right-click in the editor and choose **Ask About SPF**, or run **SIASUN SPF: Ask About SPF** from the Command Palette. For example, ask “Explain this loop and identify potential problems.” Choose **Include Selection** to send the block with your question.

The extension sends the question and active dialect to `POST /iqav1`. The backend retrieves relevant knowledge base material and generates an answer. VS Code opens the answer in a separate plain-text editor beside the source. Each question stands alone.

### Draft Program

Check the dialect in the status bar and run **SIASUN SPF: Draft Program**. Try “Count three iterations using an integer register, without motion or I/O.”

| Request | Purpose |
| --- | --- |
| `POST /coding/sessions` | Start a fresh coding session with a random user ID. |
| `POST /coding_generic/sessions/{session_id}/stream` | Send the prompt and dialect and receive code, corrections and validation results through server-sent events (SSE). |

The backend can make up to two correction attempts. The extension waits for the complete stream and successful validation of the **final** code for the requested dialect. It then opens a new, unsaved SPF document and leaves the original untouched. Choose **Show Warnings** to inspect any backend advisories before reviewing and saving the draft.

### Data sharing and review

Both commands ask for confirmation. **Send Prompt Only** sends the prompt and dialect. **Include Selection** also sends the primary SPF selection. The extension never attaches the rest of the workspace automatically. The backend stores requests and may forward them to an external model. Omit sensitive material. Cancel from the progress notification to stop waiting. Cancellation does not erase information already submitted.

**Engineering review is required.** Examples, completions and generated programs may be unsuitable for your cell. Verify controller version, installed options, taught points, frames, speeds, I/O assignments and interlocks before use. The extension cannot verify physical safety, run jobs or upload them to a controller.

### Implementation references

| Component | Source |
| --- | --- |
| VS Code commands, consent and credentials | [assistant.ts](https://gitlab.com/siasunx1/siasun-spf-vsc/-/blob/arch-migrate/src/assistant.ts) |
| HTTP requests and SSE handling | [backend.ts](https://gitlab.com/siasunx1/siasun-spf-vsc/-/blob/arch-migrate/src/backend.ts) |
| Knowledge base question answering | [turn_service.py](https://gitlab.com/siasunx1/llm-backend/-/blob/arch-migrate/src/llm_backend/turn_service.py) |
| Program generation, validation and correction | [generic_coding_service.py](https://gitlab.com/siasunx1/llm-backend/-/blob/arch-migrate/src/llm_backend/generic_coding_service.py) |

The extension's automated AI tests use simulated backend responses. See **Test the optional backend** in `docs/development.md` for a live end-to-end check.

## Building from source

In the extension folder, run `npm ci`, `npm test` and `npm run package` with Node.js 22 or newer. See `docs/development.md` for isolated editor tests, parser updates and Marketplace publishing. The general code assistant product requirements are in `docs/PRD.md`.
