# SIASUN SPF in Neovim

Use Neovim 0.11 or newer and the Linux x86-64 release. Neovim's built-in
LSP client starts the server over standard input and output. Linting,
completion, hover help, label navigation and formatting work offline with
no plugins, Node.js installation or VS Code extension.

## 1. Install the executable

From the directory containing the archive and its checksum, verify the
download, extract it and install the binary for your account. Skip the
checksum command if you only have the archive. If you already extracted
the archive, start with the `install` command in the extracted directory.

```sh
sha256sum -c siasun-spf-lsp-0.5.0-linux-x64.tar.gz.sha256
mkdir siasun-spf-lsp-0.5.0
tar -xzf siasun-spf-lsp-0.5.0-linux-x64.tar.gz -C siasun-spf-lsp-0.5.0
cd siasun-spf-lsp-0.5.0
install -Dm755 ./siasun-spf-lsp "$HOME/.local/bin/siasun-spf-lsp"
"$HOME/.local/bin/siasun-spf-lsp" --version
nvim --version
```

If you already installed the executable for Emacs, reuse it. The supplied
Lua configuration uses the full path, so changing `PATH` is optional.

## 2. Try a sample before changing your configuration

Run this command from the extracted directory. It uses the
[provided configuration](../examples/neovim/siasun_spf.lua) for one session.

```sh
nvim -u ./examples/neovim/siasun_spf.lua ./examples/counter-rc5.spf
```

1. Run `:set filetype?`. Expect `filetype=siasun-spf`.
2. Place the cursor on `count` in the `GOTO` instruction and press `gd`.
   The cursor should jump to `LABEL "count"`.
3. Change only the jump target to `"missing"`. Wait a moment, then run
   `:lua vim.diagnostic.open_float()` on that line. Expect a warning
   about a missing label. Undo the change with `u`.
4. Change `I[1] = 0` to `I[1]=0`, return to Normal mode and press
   `\f` (backslash followed by `f`). The spaces should return.
5. Quit with `:q!` to keep the example unchanged.

## 3. Enable SPF in your normal setup

From the extracted directory, install the Lua module. This command
replaces any previous copy of `siasun_spf.lua`.

```sh
install -Dm644 ./examples/neovim/siasun_spf.lua \
  "${XDG_CONFIG_HOME:-$HOME/.config}/nvim/lua/siasun_spf.lua"
```

Add the following line once to `~/.config/nvim/init.lua`. For a custom
configuration directory, check `:lua print(vim.fn.stdpath('config'))` and
put the module in its `lua/` directory.

```lua
require('siasun_spf')
```

For an existing `init.vim`, use `lua require('siasun_spf')` there instead.
Restart Neovim and open any `.spf`, `.SPF`, `.txt` or `.TXT` file.
No project marker is needed.

## 4. Choose RC4 or RC5

The module defaults to RC5 for all SPF buffers. Both dialects work with
either extension. For RC4, edit the settings line in the **installed**
`lua/siasun_spf.lua`, restart Neovim and open `examples/counter-rc4.spf`.

```lua
    siasunSpf = { dialect = 'rc4', diagnostics = true },
```

Set `dialect` back to `'rc5'` for RC5 jobs. Set `diagnostics = false` to
suppress warnings and errors while retaining the other language features.

## Everyday commands

| Task | Neovim command |
| --- | --- |
| Complete an instruction | Type `MOV` at the start of a line in Insert mode, then press `Ctrl-X Ctrl-O`. |
| Read instruction help | Press `K` on a keyword. |
| Go to a label | Press `gd` on the jump target. Use `Ctrl-O` to return. |
| List labels | Run `:lua vim.lsp.buf.document_symbol()`. |
| Find references to a label | Run `:lua vim.lsp.buf.references()`. |
| Rename a label and its jumps | Run `:lua vim.lsp.buf.rename()`. Enter RC5 names without quotes. |
| Show the current parameter | Run `:lua vim.lsp.buf.signature_help()` after an instruction and space. |
| Check the current line | Run `:lua vim.diagnostic.open_float()`. |
| Format the file | Press `\f` in Normal mode. |
| Format selected lines | Select whole lines with `V`, press `\f`, then press `Esc`. |

The SPF module maps `<localleader>f` only in attached buffers. If you
customized `vim.g.maplocalleader`, use that key in place of backslash.
To indent with four spaces, run `:setlocal expandtab shiftwidth=4 tabstop=4`.

### Optional formatting on save

For automatic formatting, append this block to the installed Lua module.

```lua
vim.api.nvim_create_autocmd('BufWritePre', {
  group = vim.api.nvim_create_augroup('SiasunSpfFormat', { clear = true }),
  pattern = { '*.spf', '*.SPF', '*.txt', '*.TXT' },
  callback = function(ev)
    if #vim.lsp.get_clients({ bufnr = ev.buf, name = 'siasun_spf' }) > 0 then
      vim.lsp.buf.format({ bufnr = ev.buf, name = 'siasun_spf', timeout_ms = 2000 })
    end
  end,
})
```

## Troubleshooting

- **No client attached** — Run `:checkhealth vim.lsp` and check for
  `siasun_spf`. Run `:lua print(vim.fn.executable(vim.fn.expand('~/.local/bin/siasun-spf-lsp')))`.
  Expect `1`. Check `:messages` for startup errors.
- **Unexpected syntax warnings** — Verify the configured dialect. RC5
  requires `NOP` and `END` and disallows blank lines inside the instructions.
- **Formatting makes no changes** — Fix syntax errors first. Formatting
  skips oversized files and timed-out parses. In exported jobs the server
  edits only the instructions between `#INST` and `#PARAM`.

For more options, see the [Neovim LSP documentation](https://neovim.io/doc/user/lsp.html) or run `:help vim.lsp.config`.
