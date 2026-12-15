-- Basic Phase 1 Neovim plugin for gohtml-lsp.
local M = {}

M.defaults = {
  cmd = nil, -- defaults to { 'gohtml-lsp', '--stdio' } or $GOHTML_LSP_SERVER
  helper_path = nil, -- sets GOHTML_HELPER_BIN for the server process
  html = false, -- opt-in attachment to html buffers (also requires project config to include .html)
  root_markers = { 'go.mod', '.gohtml-lsp.json', '.git' },
  capabilities = nil,
  init_options = {},
  settings = {},
}

local function default_cmd(opts)
  if opts.cmd then return opts.cmd end
  local env_server = vim.env.GOHTML_LSP_SERVER
  if env_server and env_server ~= '' then
    return { env_server, '--stdio' }
  end
  return { 'gohtml-lsp', '--stdio' }
end

local function rootAllowsHtml(root)
  local file = io.open(root .. '/.gohtml-lsp.json', 'r')
  if not file then return false end
  local content = file:read('*a')
  file:close()
  local ok, decoded = pcall(vim.json.decode, content)
  if not ok or type(decoded) ~= 'table' or type(decoded.templateExtensions) ~= 'table' then
    return false
  end
  for _, ext in ipairs(decoded.templateExtensions) do
    if type(ext) == 'string' then
      local normalized = vim.trim(ext):lower()
      if normalized ~= '' and normalized:sub(1, 1) ~= '.' then
        normalized = '.' .. normalized
      end
      if normalized == '.html' then return true end
    end
  end
  return false
end

-- Neovim 0.13 calls get_language_id(bufnr, filetype); older 0.11-era configs
-- used get_language_id(client, bufnr). Support both shapes.
local function language_id(arg1, arg2)
  local ft
  if type(arg2) == 'string' then
    ft = arg2
  elseif type(arg2) == 'number' then
    ft = vim.bo[arg2].filetype
  elseif type(arg1) == 'table' and type(arg2) == 'number' then
    ft = vim.bo[arg2].filetype
  end
  if ft == 'gotmpl' or ft == 'template' or ft == 'html' then return 'gotmpl' end
  return ft
end

local function ensure_commands()
  if vim.fn.exists(':GohtmlFormat') == 0 then
    vim.api.nvim_create_user_command('GohtmlFormat', function()
      vim.lsp.buf.format({ name = 'gohtml_lsp', filter = function(client) return client.name == 'gohtml_lsp' end })
    end, { desc = 'Format the current template with gohtml_lsp' })
  end
  if vim.fn.exists(':GohtmlRename') == 0 then
    vim.api.nvim_create_user_command('GohtmlRename', function(args)
      vim.lsp.buf.rename(args.args)
    end, { nargs = '?', desc = 'Rename template name/variable/function with gohtml_lsp' })
  end
  if vim.fn.exists(':GohtmlCodeAction') == 0 then
    vim.api.nvim_create_user_command('GohtmlCodeAction', function()
      vim.lsp.buf.code_action({ context = { only = { 'quickfix' }, diagnostics = {} } })
    end, { desc = 'Show gohtml_lsp code actions' })
  end
end

function M.setup(opts)
  opts = vim.tbl_deep_extend('force', {}, M.defaults, opts or {})
  M.opts = opts
  if opts.helper_path and opts.helper_path ~= '' then
    vim.env.GOHTML_HELPER_BIN = opts.helper_path
  end
  vim.filetype.add({
    extension = {
      gotmpl = 'gotmpl',
      gohtml = 'gotmpl',
      tmpl = 'gotmpl',
    },
  })
  local cmd = default_cmd(opts)
  local config = {
    name = 'gohtml_lsp',
    cmd = cmd,
    capabilities = opts.capabilities or vim.lsp.protocol.make_client_capabilities(),
    init_options = opts.init_options or {},
    settings = opts.settings or {},
    get_language_id = language_id,
  }
  M.config = config
  vim.lsp.config('gohtml_lsp', config)

  local group = vim.api.nvim_create_augroup('GohtmlLsp', { clear = true })
  local function attach(bufnr)
    if not vim.api.nvim_buf_is_valid(bufnr) then return end
    local ft = vim.bo[bufnr].filetype
    if ft ~= 'gotmpl' and not (opts.html and ft == 'html') then return end
    if vim.b[bufnr].gohtml_lsp_attached then return end
    vim.b[bufnr].gohtml_lsp_attached = true
    local root = vim.fs.root(bufnr, opts.root_markers)
    if not root then
      local name = vim.api.nvim_buf_get_name(bufnr)
      root = name ~= '' and vim.fs.dirname(name) or vim.fn.getcwd()
    end
    if ft == 'html' and not rootAllowsHtml(root) then return end
    local buf_config = vim.tbl_deep_extend('force', {}, config, { root_dir = root })
    vim.lsp.start(buf_config, { bufnr = bufnr })
  end

  vim.api.nvim_create_autocmd('FileType', {
    group = group,
    pattern = opts.html and { 'gotmpl', 'html' } or { 'gotmpl' },
    callback = function(args)
      attach(args.buf)
    end,
  })
  -- Attach buffers that were opened before setup() ran.
  for _, bufnr in ipairs(vim.api.nvim_list_bufs()) do
    if vim.api.nvim_buf_is_loaded(bufnr) then attach(bufnr) end
  end
  ensure_commands()
  return M
end

M._language_id = language_id
return M
