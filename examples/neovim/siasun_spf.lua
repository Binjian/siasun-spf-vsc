-- Neovim 0.11+ with the standalone SIASUN SPF language server.
vim.filetype.add({
  extension = {
    spf = 'siasun-spf', SPF = 'siasun-spf',
    txt = 'siasun-spf', TXT = 'siasun-spf',
  },
})

vim.lsp.config('siasun_spf', {
  cmd = { vim.fn.expand('~/.local/bin/siasun-spf-lsp'), '--stdio' },
  filetypes = { 'siasun-spf' },
  settings = {
    siasunSpf = { dialect = 'rc5', diagnostics = true },
  },
  on_attach = function(client, buf)
    vim.keymap.set('n', 'gd', vim.lsp.buf.definition, { buffer = buf, desc = 'Go to SPF label' })
    vim.keymap.set({ 'n', 'x' }, '<localleader>f', function()
      vim.lsp.buf.format({ bufnr = buf, id = client.id, timeout_ms = 2000 })
    end, { buffer = buf, desc = 'Format SPF code' })
  end,
})
vim.lsp.enable('siasun_spf')
