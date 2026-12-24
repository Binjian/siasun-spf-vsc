# SPF Assistant for SIASUN

Write SIASUN Script Language (`.spf`) programs in desktop VS Code. The extension starts a bundled language server with separate RC4 and RC5 parsers. Linting, completions, hover help, label navigation and formatting work offline, including in Restricted Mode. You can also connect a compatible llm-backend for questions and program drafts.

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

The backend URL is empty by default. In a trusted workspace, set **SIASUN SPF › Backend URL** (`siasunSpf.backendUrl`) in user settings to an HTTPS base URL or a loopback address such as `http://127.0.0.1:40000`. With Remote Development, loopback refers to the extension host. Run **SIASUN SPF: Set Backend API Key** and enter the server's bearer key. VS Code SecretStorage keeps it separately for each URL. Use **Clear Backend API Key** for the configured URL to remove it.

- **Ask About SPF** opens the answer in a separate plain-text editor. Select code first to ask for an explanation.
- **Draft Program** opens an unsaved SPF document only after the backend reports successful validation of the final draft for the requested dialect. Choose **Show Warnings** to inspect any backend advisories, then review and save the source yourself. The original document stays untouched.

Each command asks for confirmation. **Send Prompt Only** sends the prompt and dialect. **Include Selection** also sends the primary SPF selection. The extension never attaches the rest of the workspace automatically. Each draft starts a new session with a random user ID. The backend stores requests and may forward them to an external model. Use an approved service and omit sensitive material. Cancel from the progress notification to stop waiting. Cancellation does not erase information already submitted.

**Engineering review is required.** Examples, completions and generated programs may be unsuitable for your cell. Verify controller version, installed options, taught points, frames, speeds, I/O assignments and interlocks before use. The extension cannot verify physical safety, run jobs or upload them to a controller.

## Building from source

In the extension folder, run `npm ci`, `npm test` and `npm run package` with Node.js 22 or newer. See `docs/development.md` for isolated editor tests, parser updates and Marketplace publishing. The general code assistant product requirements are in `docs/PRD.md`.
