-- :checkhealth gohtml_lsp implementation.
local M = {}

local function parse_version(value)
  local major, minor, patch = tostring(value or ''):match('(%d+)%.(%d+)%.?(%d*)')
  if not major then return nil end
  return { major = tonumber(major), minor = tonumber(minor), patch = tonumber(patch) or 0 }
end

local function version_lt(a, b)
  if a.major ~= b.major then return a.major < b.major end
  if a.minor ~= b.minor then return a.minor < b.minor end
  return a.patch < b.patch
end

-- Returns the compatibility health item for a toolchain version string.
function M._version_item(kind, raw)
  local parsed = parse_version(raw)
  if not parsed then
    return { level = 'error', msg = 'Unable to parse ' .. kind .. ' version: ' .. tostring(raw) }
  end
  local display = string.format('%d.%d.%d', parsed.major, parsed.minor, parsed.patch)
  if kind == 'neovim' then
    if version_lt(parsed, { major = 0, minor = 11, patch = 0 }) then
      return { level = 'error', msg = 'Neovim 0.11-0.13 is required (found ' .. display .. ')' }
    end
    if parsed.major > 0 or parsed.minor > 13 then
      return { level = 'warn', msg = 'Neovim ' .. display .. ' is newer than the V1-supported 0.11-0.13 range' }
    end
    return { level = 'ok', msg = 'Neovim 0.11-0.13 supported (' .. display .. ')' }
  elseif kind == 'node' then
    if version_lt(parsed, { major = 26, minor = 13, patch = 1 }) then
      return { level = 'error', msg = 'Node 26.13.1+ is required (found ' .. display .. ')' }
    end
    if parsed.major > 26 then
      return { level = 'warn', msg = 'Node ' .. display .. ' is outside the V1-supported 26.x LTS range' }
    end
    return { level = 'ok', msg = 'Node runtime available (v' .. display .. ')' }
  elseif kind == 'go' then
    if version_lt(parsed, { major = 1, minor = 25, patch = 0 }) then
      return { level = 'error', msg = 'Go 1.25+ is required (found ' .. display .. ')' }
    end
    if parsed.major > 1 or parsed.minor > 27 then
      return { level = 'warn', msg = 'Go ' .. display .. ' is outside the V1-supported 1.25-1.27 range' }
    end
    return { level = 'ok', msg = 'Go toolchain available (' .. tostring(raw) .. ')' }
  end
  return { level = 'warn', msg = 'Unknown toolchain kind: ' .. tostring(kind) }
end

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

local function validate_delimiters(value, label)
  if type(value) ~= 'table' then
    return label .. ' must be an object with left/right strings'
  end
  if type(value.left) ~= 'string' or type(value.right) ~= 'string' then
    return label .. ' left/right must be strings'
  end
  if value.left == '' or value.right == '' or value.left == value.right or value.left:find('%s') or value.right:find('%s') then
    return label .. ' must be distinct non-empty strings without whitespace'
  end
  return nil
end

local function find_platform_helper(cmd)
  local exe = vim.fn.has('win32') == 1 and 'gohtml-go-helper.exe' or 'gohtml-go-helper'
  local uname = (vim.uv and vim.uv.os_uname and vim.uv.os_uname()) or {}
  local sysname = tostring(uname.sysname or ''):lower()
  local arch = 'linux'
  if vim.fn.has('win32') == 1 then
    arch = 'win32'
  elseif sysname:find('darwin') or vim.fn.has('mac') == 1 then
    arch = 'darwin'
  end
  local machine = tostring(uname.machine or ''):lower()
  local cpu = 'x64'
  if machine:find('aarch64') or machine:find('arm64') then cpu = 'arm64' end
  local label = arch .. '-' .. cpu
  local candidates = {}
  if #cmd >= 2 and cmd[2] and cmd[2]:find('%.js$') then
    local dir = vim.fs.dirname(vim.fn.fnamemodify(cmd[2], ':p'))
    for _ = 1, 6 do
      table.insert(candidates, dir .. '/bin/' .. label .. '/' .. exe)
      table.insert(candidates, dir .. '/node_modules/@gohtml/helper-' .. label .. '/bin/' .. exe)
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
  local nvim_version = vim.version()
  local nvim_raw = string.format('%d.%d.%d', nvim_version.major or 0, nvim_version.minor or 0, nvim_version.patch or 0)
  local nvim_item = M._version_item('neovim', nvim_raw)
  add(nvim_item.level, nvim_item.msg, nvim_item.detail)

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
    local node_item = M._version_item('node', ver)
    add(node_item.level, node_item.msg, node_item.detail)
  else
    add('warn', 'node was not found on PATH', 'The Node-based editor server needs Node 26 LTS (>=26.13.1) at runtime')
  end

  -- Go toolchain (needed by the helper's go/packages analysis)
  if vim.fn.executable('go') == 1 then
    local gover = vim.trim(vim.fn.system({ 'go', 'version' }))
    local go_item = M._version_item('go', gover)
    add(go_item.level, go_item.msg, go_item.detail)
  else
    add('warn', 'go was not found on PATH', 'Template Go/types analysis needs a Go 1.25-1.27 toolchain')
  end

  -- gopls presence (installed separately for .go files)
  if vim.fn.executable('gopls') == 1 then
    add('ok', 'gopls available on PATH')
  else
    add('warn', 'gopls was not found on PATH', 'Install gopls separately for ordinary .go files')
  end

  -- Packaged/optional platform helper selection
  local platform_helper = find_platform_helper(cmd)
  if platform_helper then
    add('ok', 'Packaged helper binary available: ' .. platform_helper)
  else
    add('warn', 'No packaged/optional platform helper found near the server', 'Using configured helper_path/env/PATH or go install fallback')
  end

  -- Helper binary + initialize handshake
  local helper = opts.helper_path
  if not helper or helper == '' then helper = vim.env.GOHTML_HELPER_BIN end
  if not helper or helper == '' then helper = vim.fn.exepath('gohtml-go-helper') end
  if (not helper or helper == '') and platform_helper then helper = platform_helper end
  if not helper or helper == '' then
    add('warn', 'Go helper not found via helper_path, GOHTML_HELPER_BIN, or PATH', 'The server may locate its packaged helper; otherwise Go semantic features degrade')
  elseif not executable_ok(helper) then
    add('error', 'Configured Go helper is not executable: ' .. helper)
  else
    local req = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"0.3.0"}}\n'
    local ok, output = pcall(vim.fn.system, { helper }, req)
    if ok and vim.v.shell_error == 0 and tostring(output):find('"protocolVersion"', 1, true) then
      add('ok', 'Go helper handshake succeeded: ' .. helper)
      local version = tostring(output):match('"escapeForkVersion":"([^"]+)"')
      if version and version ~= '' then
        add('ok', 'Escaping fork available (' .. version .. ')')
      else
        add('warn', 'Escaping fork version not reported by helper', 'Update the Go helper for contextual escaping diagnostics')
      end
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
      local config_error = nil
      if decoded.delimiters ~= nil then
        config_error = validate_delimiters(decoded.delimiters, 'delimiters')
      end
      if not config_error and type(decoded.templateSets) == 'table' then
        for i, set in ipairs(decoded.templateSets) do
          if type(set) == 'table' and set.delimiters ~= nil then
            config_error = validate_delimiters(set.delimiters, 'templateSets[' .. tostring(i) .. '].delimiters')
            if config_error then break end
          end
        end
      end
      if not config_error and decoded.adapters ~= nil then
        if type(decoded.adapters) ~= 'table' then
          config_error = 'adapters must be an object'
        else
          for name, adapter in pairs(decoded.adapters) do
            if type(adapter) ~= 'table' then
              config_error = 'adapters.' .. tostring(name) .. ' must be an object'
              break
            end
            if adapter.templateRoots ~= nil and type(adapter.templateRoots) ~= 'table' then
              config_error = 'adapters.' .. tostring(name) .. '.templateRoots must be an array'
              break
            end
            if adapter.disabled ~= nil and type(adapter.disabled) ~= 'boolean' then
              config_error = 'adapters.' .. tostring(name) .. '.disabled must be a boolean'
              break
            end
          end
        end
      end
      if config_error then
        add('error', 'Project config invalid delimiters/adapters: ' .. config_error, config_file)
      else
        add('ok', 'Project config valid: ' .. config_file)
      end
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

  -- Diagnostics transport state for attached gohtml_lsp clients
  local transport = nil
  for _, client in ipairs(vim.lsp.get_clients({ bufnr = bufnr })) do
    if client.name == 'gohtml_lsp' then
      local provider = client.server_capabilities and client.server_capabilities.diagnosticProvider
      transport = provider and 'pull' or 'push'
      break
    end
  end
  if transport then
    add('ok', 'Diagnostics transport: ' .. transport)
  else
    add('warn', 'No gohtml_lsp client attached to current buffer', 'Open a template buffer to inspect diagnostics transport state')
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
