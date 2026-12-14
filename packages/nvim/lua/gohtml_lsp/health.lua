-- :checkhealth gohtml_lsp implementation.
local M = {}

local function read_json(path)
  local f = io.open(path, 'r')
  if not f then return nil, 'cannot open ' .. path end
  local content = f:read('*a')
  f:close()
  local ok, decoded = pcall(vim.json.decode, content)
  if not ok then return nil, decoded end
  return decoded
end

local function server_cmd(opts)
  if opts.cmd and #opts.cmd > 0 then return opts.cmd end
  if vim.env.GOHTML_LSP_SERVER and vim.env.GOHTML_LSP_SERVER ~= '' then
    return { vim.env.GOHTML_LSP_SERVER, '--stdio' }
  end
  return { 'gohtml-lsp', '--stdio' }
end

local function executable_ok(exec)
  if not exec or exec == '' then return false end
  if exec:find('/') or exec:find('\\') then
    return vim.fn.filereadable(exec) == 1
  end
  return vim.fn.executable(exec) == 1
end

local function find_typescript_sdk(opts, cmd)
  if opts.typescript_path and vim.fn.filereadable(opts.typescript_path) == 1 then return opts.typescript_path end
  local candidates = {}
  local cwd = vim.fn.getcwd()
  table.insert(candidates, cwd .. '/node_modules/typescript/lib/typescript.js')
  -- Search upward from a JS server entry (e.g. packages/language-server/dist/cli.js).
  if #cmd >= 2 and cmd[2] and (cmd[2]:find('%.js$')) then
    local dir = vim.fs.dirname(vim.fn.fnamemodify(cmd[2], ':p'))
    for _ = 1, 5 do
      table.insert(candidates, dir .. '/node_modules/typescript/lib/typescript.js')
      local parent = vim.fs.dirname(dir)
      if parent == dir then break end
      dir = parent
    end
  end
  for _, c in ipairs(candidates) do
    if vim.fn.filereadable(c) == 1 then return c end
  end
  return nil
end

function M.run(overrides)
  local opts = vim.tbl_deep_extend('force', {}, require('gohtml').opts or {}, overrides or {})
  local items = {}
  local function add(level, msg, detail)
    table.insert(items, { level = level, msg = msg, detail = detail })
  end

  -- Neovim version
  if vim.fn.has('nvim-0.11') == 1 then
    add('ok', 'Neovim >= 0.11 (' .. tostring(vim.version()) .. ')')
  else
    add('error', 'Neovim 0.11+ is required', 'Found ' .. tostring(vim.version()))
  end

  -- Server executable
  local cmd = server_cmd(opts)
  if executable_ok(cmd[1]) then
    if #cmd >= 2 and (cmd[2]:find('%.js$')) then
      if vim.fn.filereadable(cmd[2]) == 1 then
        add('ok', 'Server command available: ' .. table.concat(cmd, ' '))
      else
        add('error', 'Server script not found: ' .. cmd[2])
      end
    else
      add('ok', 'Server executable available: ' .. cmd[1])
    end
  else
    add('error', 'Server command not found: ' .. tostring(cmd[1]), 'Install @gohtml/language-server or set GOHTML_LSP_SERVER / cmd')
  end

  -- Node runtime
  if vim.fn.executable('node') == 1 then
    local ver = vim.trim(vim.fn.system({ 'node', '--version' }))
    add('ok', 'Node runtime available (' .. ver .. ')')
  else
    add('warn', 'node was not found on PATH', 'The Node-based editor server needs Node LTS at runtime')
  end

  -- Helper binary + initialize handshake
  local helper = opts.helper_path
  if not helper or helper == '' then helper = vim.env.GOHTML_HELPER_BIN end
  if not helper or helper == '' then helper = vim.fn.exepath('gohtml-go-helper') end
  if not helper or helper == '' then
    add('warn', 'Go helper not found via helper_path, GOHTML_HELPER_BIN, or PATH', 'The server may locate its packaged helper; otherwise Go semantic features degrade')
  elseif not executable_ok(helper) then
    add('error', 'Configured Go helper is not executable: ' .. helper)
  else
    local req = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"0.2.0"}}\n'
    local ok, output = pcall(vim.fn.system, { helper }, req)
    if ok and vim.v.shell_error == 0 and tostring(output):find('"protocolVersion"', 1, true) then
      add('ok', 'Go helper handshake succeeded: ' .. helper)
    else
      add('error', 'Go helper failed initialize handshake: ' .. helper, tostring(output):sub(1, 300))
    end
  end

  -- TypeScript SDK
  local ts = find_typescript_sdk(opts, cmd)
  if ts then
    add('ok', 'TypeScript SDK found: ' .. ts)
  else
    add('warn', 'TypeScript SDK not found', 'Project-aware TypeScript needs the server dependency typescript (<7)')
  end

  -- Project config and tsconfig
  local bufnr = vim.api.nvim_get_current_buf()
  local markers = opts.root_markers or { 'go.mod', '.gohtml-lsp.json', '.git' }
  local root = opts.root_dir or vim.fs.root(bufnr, markers) or vim.fn.getcwd()
  local config_file = root .. '/.gohtml-lsp.json'
  if vim.fn.filereadable(config_file) == 1 then
    local decoded, err = read_json(config_file)
    if decoded then
      add('ok', 'Project config valid: ' .. config_file)
    else
      add('error', 'Project config is invalid: ' .. config_file, tostring(err))
    end
  else
    add('ok', 'No .gohtml-lsp.json in project root (defaults in use)')
  end
  if vim.fn.filereadable(root .. '/tsconfig.json') == 1 then
    add('ok', 'tsconfig.json found in project root')
  else
    add('warn', 'No tsconfig.json in project root', 'Phase 1 synthesizes ES2022/ESNext + DOM defaults for project-aware TypeScript')
  end

  -- gopls-on-template conflict
  local gopls_conflict = nil
  for _, client in ipairs(vim.lsp.get_clients({ bufnr = bufnr })) do
    if client.name == 'gopls' and (vim.bo[bufnr].filetype == 'gotmpl' or vim.bo[bufnr].filetype == 'template') then
      gopls_conflict = 'gopls is attached to this template buffer'
    end
  end
  local gopls_cfg = vim.lsp.config and vim.lsp.config.gopls or nil
  if not gopls_conflict and type(gopls_cfg) == 'table' and type(gopls_cfg.filetypes) == 'table' then
    for _, ft in ipairs(gopls_cfg.filetypes) do
      if ft == 'gotmpl' or ft == 'template' then
        gopls_conflict = 'gopls config includes filetype ' .. ft
        break
      end
    end
  end
  if gopls_conflict then
    add('warn', 'gopls may attach to template buffers', gopls_conflict .. '; exclude template filetypes from gopls')
  else
    add('ok', 'No gopls-on-template conflict detected')
  end

  return items
end

function M.check()
  local health = vim.health
  health.start('gohtml_lsp')
  for _, item in ipairs(M.run({})) do
    if item.level == 'ok' then
      health.ok(item.msg)
    elseif item.level == 'warn' then
      health.warn(item.msg, item.detail)
    else
      health.error(item.msg, item.detail)
    end
  end
end

return M
