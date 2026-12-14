-- Filetype detection for Go html/template files. LSP attachment is enabled by
-- calling require('gohtml').setup({...}) in the user's Neovim config.
vim.filetype.add({
  extension = {
    gotmpl = 'gotmpl',
    gohtml = 'gotmpl',
    tmpl = 'gotmpl',
  },
})
