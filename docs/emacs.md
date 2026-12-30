# SIASUN SPF in Emacs with Eglot

Use Emacs 29 or newer with its built-in Eglot client. The standalone
language server runs locally on Linux x86-64. It includes the RC4 and RC5
parsers and needs no VS Code, Node.js installation or backend service.

## 1. Install the executable

From the directory containing the archive and its checksum, verify the
download, extract it and install the binary for your account. Skip the
checksum command if you only have the archive.

```sh
sha256sum -c siasun-spf-lsp-0.5.0-linux-x64.tar.gz.sha256
mkdir siasun-spf-lsp-0.5.0
tar -xzf siasun-spf-lsp-0.5.0-linux-x64.tar.gz -C siasun-spf-lsp-0.5.0
cd siasun-spf-lsp-0.5.0
install -Dm755 ./siasun-spf-lsp "$HOME/.local/bin/siasun-spf-lsp"
"$HOME/.local/bin/siasun-spf-lsp" --version
```

If you already extracted the archive, run the last two commands from the
extracted directory. If you installed the server for Neovim, reuse it.
Eglot starts the server over standard input and output. Try the example
in a clean Emacs session before changing your init file.

```sh
emacs -Q -l ./examples/emacs/siasun-spf.el ./examples/counter-rc5.spf
```

## 2. Register SPF files

Copy the contents of [siasun-spf.el](../examples/emacs/siasun-spf.el) or the
equivalent block below to your Emacs init file, usually `~/.emacs.d/init.el`.
In Doom Emacs, put it in your private `config.el`. The explicit executable
path also works when Emacs starts from a desktop launcher.

```elisp
(require 'eglot)

(define-derived-mode siasun-spf-mode prog-mode "SIASUN SPF"
  "Edit SIASUN robot programs."
  (setq-local comment-start "// "
              comment-end ""
              indent-tabs-mode nil
              tab-width 4))

(add-to-list 'auto-mode-alist '("\\.\\(?:spf\\|SPF\\|txt\\|TXT\\)\\'" . siasun-spf-mode))
(add-to-list 'eglot-server-programs
             `(siasun-spf-mode
               ,(expand-file-name "~/.local/bin/siasun-spf-lsp")
               "--stdio"))
(add-hook 'siasun-spf-mode-hook #'eglot-ensure)
```

Restart Emacs or select the block in your init file and run
`M-x eval-region`. The mode line should show **SIASUN SPF** for `.spf`,
`.SPF`, `.txt` and `.TXT` files. Use one LSP client for this mode to avoid
duplicate diagnostics.

## 3. Check the connection

RC5 is the default. Open [counter-rc5.spf](../examples/counter-rc5.spf)
or paste this example into a new file called `counter.spf`.

```text
NOP
I[1]=0
LABEL "count"
I[1]=I[1]+1
IF I[1] < 3 : GOTO "count"
END
```

| Try this in Emacs | Expected result |
| --- | --- |
| Run `M-x eglot-format-buffer` | The assignment becomes `I[1] = I[1] + 1`. |
| Select complete lines and run `M-x eglot-format` | Only the selection is formatted. |
| Put the cursor inside `"count"` on the `GOTO` line and press `M-.` | Jump to the label. Use `M-,` to return. |
| Press `M-?` on the label | Find references in this program. |
| Run `M-x eglot-rename` on the label and enter `loop` | The definition and each jump change together. Undo before continuing. |
| Change just the jump target to `"missing"` and run `M-x flymake-show-buffer-diagnostics` | A warning reports a missing label. Undo the edit. |
| Type `MOV` at the start of a new line and press `C-M-i` | Completion offers instructions including `MOVJ` and `MOVL`. |
| Pause over an instruction such as `GOTO` | ElDoc shows instruction help. |

## 4. Use RC4 in a project

Both dialects work with either file extension. For an RC4 project, create
`.dir-locals.el` at the project root with this content. If one already
exists, merge the `siasun-spf-mode` entry into its outer list.

```elisp
((siasun-spf-mode
  . ((eglot-workspace-configuration
      . (:siasunSpf (:dialect "rc4" :diagnostics t))))))
```

Reopen the SPF file to load directory variables and run `M-x eglot-reconnect`
if the server was already running.
Try [counter-rc4.spf](../examples/counter-rc4.spf) **inside the RC4 project**.
Change `"rc4"` to `"rc5"` to switch back. Set `:diagnostics` to
`:json-false` to disable lint messages while retaining formatting.

## Optional formatting on save

Add this to the same init file to format only SPF buffers with an active
Eglot connection. Reopen the file to apply the hook.

```elisp
(defun siasun-spf-format-on-save ()
  (when (eglot-managed-p)
    (eglot-format-buffer)))

(add-hook 'siasun-spf-mode-hook
          (lambda ()
            (add-hook 'before-save-hook #'siasun-spf-format-on-save nil t)))
```

## Troubleshooting

- **No connection** — Check the installed path with `--version`. In the
  SPF buffer, run `M-x eglot`, then inspect `M-x eglot-events-buffer`.
- **Unexpected diagnostics** — Check the project dialect and review
  `M-x eglot-show-workspace-configuration`. An empty configuration uses RC5.
- **Formatting makes no changes** — Resolve syntax errors first. The
  formatter skips invalid or oversized jobs and leaves exported job data
  outside the instruction section untouched.

For more [Eglot commands and configuration](https://www.gnu.org/software/emacs/manual/html_node/eglot/), see the GNU Emacs manual.
