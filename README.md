# SPF Assistant for SIASUN

Write SIASUN Script Language programs in desktop VS Code. The extension starts a bundled language server with separate RC4 and RC5 parsers. Linting, completions, hover help, label navigation and formatting work offline, including in Restricted Mode. You can also connect a compatible llm-backend for questions, program drafts and source analysis.

The extension treats `.txt` and `.TXT` files as SPF source, just like `.spf` and `.SPF`. For ordinary text files, click the language mode in the status bar and select **Plain Text**.

## Emacs and Neovim

The standalone `siasun-spf-lsp` executable provides the same offline language
features over stdio. One installation serves both editors. The Linux x86-64
archive includes the runtime, both parsers, editor configurations and examples.
The optional AI commands remain in VS Code.

- [Install with Emacs and Eglot](https://github.com/Binjian/siasun-spf-vsc/blob/arch-migrate/docs/emacs.md)
- [Install with Neovim's built-in LSP client](https://github.com/Binjian/siasun-spf-vsc/blob/arch-migrate/docs/neovim.md)

In a source checkout, run `npm ci` and `npm run package:lsp` with Node.js
26.9 or newer. See `docs/development.md` for the distribution checks.

## First program

1. In VS Code 1.96 or later, run `code --install-extension robot-tools.siasun-spf` or download the VSIX from [GitHub Releases](https://github.com/Binjian/siasun-spf-vsc/releases) and choose **Extensions → … → Install from VSIX…**.
2. Open a `.spf` or `.txt` file. To start from scratch, run **SIASUN SPF: New Program** from the Command Palette. The starter contains only `NOP`, an editable comment and `END`.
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

Rename only the jump target to see a warning in Problems. You can select either dialect for both file extensions. The editor never guesses the dialect or rewrites source when you switch it.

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

In RC5, setup lines before the first `LABEL` stay flush left. Instructions and comments under a label indent one level until the next label in the same block or the end of the block. Top-level labels and `END` stay flush left. A single-line `IF … : GOTO` adds no extra indentation.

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

AI is off by default. Local editing, linting and formatting require no account,
network access or separate language server installation.

### Connect to llm-backend

1. Obtain the full HTTPS URL and a personal token from your service operator.
   The public API shares the mini-program's FastAPI service and uses a separate
   account. The operator must enable it first.
2. Open a trusted workspace. Choose **SIASUN SPF: Open AI Assistant** or click
   **SPF Assistant** in the Activity Bar. Use **Backend URL** to set
   `siasunSpf.backendUrl` in your user settings. Replace the example hostname
   with the one approved by your operator.

   ```json
   {
     "siasunSpf.backendUrl": "https://ai.example.org/vscode/v1",
     "siasunSpf.dialect": "rc5"
   }
   ```

3. Choose **Set token**, paste the token and select **Connect**. Expand the
   account name to check expiry, supported features and request limits.
   **SIASUN SPF: Test AI Connection** also checks the account without sending
   a prompt.
4. Choose the mode and RC4 or RC5 in the sidebar. Press **Send** or
   **Ctrl+Enter** (**Cmd+Enter** on macOS), then review the destination and
   content before confirming. **Stop** cancels a running request.

VS Code SecretStorage keeps credentials separate for each URL. Use **Clear
token** or **SIASUN SPF: Clear Backend API Key** before changing servers to
remove the current credential. Clear the URL to return to offline use. An
operator can revoke a lost token. Clearing it locally leaves saved sessions
on the server.

### Supported AI features

| Mode | What you can do |
| --- | --- |
| Knowledge base | Ask a question such as “What does MOVJ do?” and expand **References** for available manual excerpts. Each question should include enough context to stand alone. |
| Generic coding | Describe a program, for example “Count three iterations using an integer register without motion or I/O.” Review the corrected draft and validation warnings. |
| Template programming | Choose a category for the selected dialect. Review the template and any validated expansions separately. |
| Source analysis | Choose **Analyze source**, then **Send Selection** or **Send Active File**. Use **Compare annotations** to inspect a read-only diff against the submitted snapshot. |

**History** opens saved sessions for the current mode. Choose one to continue,
use **Load more** for older sessions or confirm **Delete** to remove a session.
**+ New** starts a separate conversation. Incomplete responses may remain in
history as partial turns.

The sidebar presents streamed text as unverified. **Open as unsaved SPF** is
available only for completed drafts with successful validation for the chosen
dialect. The extension never applies changes to your active document.

### Ask About SPF and Draft Program

The Command Palette and the editor context menu also offer **Ask About SPF**
and **Draft Program**. Ask opens the one-shot answer as plain text beside
your file. The personal API does not save this question as a conversation.
Draft starts a fresh coding session and opens the final validated program in
a new unsaved editor. Choose **Show Warnings** to review advisories.

### Legacy and local servers

For a legacy private deployment use its base URL, for example
`http://127.0.0.1:40000`, and **SIASUN SPF: Set Backend API Key** with the
operator-provided legacy key. Only Ask and Draft work in this mode. Keep
shared service keys private. For a local personal API append `/vscode/v1`
and use a personal token. HTTP is allowed only on loopback, which refers
to the extension host in Remote Development.

### Data sharing and review

**Send Prompt Only** sends your prompt and generation settings. **Include
Selection** adds the primary SPF selection. Source analysis sends the selected
text or the entire active SPF file only after confirmation. File paths stay
local. The input limit is 32,000 characters. The backend stores conversation
content and may use external providers. Omit sensitive material. Cancellation
does not erase previously submitted data. For a quota error, wait for the
indicated retry interval.

**Engineering review is required.** Verify controller version, installed
options, taught points, frames, speeds, I/O assignments and interlocks before
use. The extension cannot verify physical safety, run jobs or upload them
to a controller.

See the [operator guide](https://gitlab.com/siasunx1/llm-backend/-/blob/arch-migrate/deploy/VSCODE_AI.md)
for setup and token management. The [implementation plan](https://github.com/Binjian/siasun-spf-vsc/blob/arch-migrate/docs/public-ai-implementation-plan.md)
covers the API contract and release checks.

## Building from source

In the extension folder, run `npm ci`, `npm test` and `npm run package` with Node.js 22 or newer. See `docs/development.md` for isolated editor tests, parser updates and Marketplace publishing. The general code assistant product requirements are in `docs/PRD.md`.
