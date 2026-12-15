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

function M._handshake_items(helper, ok, shell_error, output)
  local items = {}
  if ok and shell_error == 0 and tostring(output):find('"protocolVersion"', 1, true) then
    table.insert(items, { level = 'ok', msg = 'Go helper handshake succeeded: ' .. helper })
    local version = tostring(output):match('"escapeForkVersion":"([^"]+)"')
    if version and version ~= '' then
      table.insert(items, { level = 'ok', msg = 'Escaping fork available (' .. version .. ')' })
    else
      table.insert(items, { level = 'warn', msg = 'Escaping fork version not reported by helper', detail = 'Update the Go helper for contextual escaping diagnostics' })
    end
  else
    table.insert(items, { level = 'error', msg = 'Go helper failed initialize handshake: ' .. helper, detail = tostring(output):sub(1, 300) })
  end
  return items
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

local function is_js_entry(value)
  return type(value) == 'string' and (value:match('%.js$') or value:match('%.mjs$') or value:match('%.cjs$')) ~= nil
end

local function find_installed_server_entry(start_dir)
  if not start_dir or start_dir == '' then return nil end
  local dir = start_dir
  for _ = 1, 8 do
    local candidate = dir .. '/node_modules/@gohtml/language-server/dist/cli.js'
    if vim.fn.filereadable(candidate) == 1 then return candidate end
    local parent = vim.fs.dirname(dir)
    if parent == dir then break end
    dir = parent
  end
  return nil
end

local function find_server_js_entry(cmd)
  if not cmd or #cmd == 0 then return nil end
  for _, arg in ipairs(cmd) do
    if is_js_entry(arg) then return arg end
  end
  local first = tostring(cmd[1] or '')
  if is_js_entry(first) then return first end
  local resolved = vim.fn.exepath(first)
  if resolved ~= '' then
    local real = (vim.uv and vim.uv.fs_realpath and vim.uv.fs_realpath(resolved)) or vim.fn.resolve(resolved)
    if is_js_entry(real) then return real end
    local shim_dir = vim.fs.dirname(resolved)
    local installed = find_installed_server_entry(shim_dir)
    if installed then return installed end
    local file = io.open(resolved, 'r')
    if file then
      local content = file:read(4096) or ''
      file:close()
      local token = content:match('([%w%._/\\:-]+%.js)')
      if token then
        token = token:gsub('%%~dp0', ''):gsub('^"', ''):gsub('"$', '')
        if vim.fn.filereadable(token) == 1 then return token end
        local joined = shim_dir .. '/' .. token
        if vim.fn.filereadable(joined) == 1 then return joined end
      end
    end
  end
  local cwd_entry = find_installed_server_entry(vim.fn.getcwd())
  if cwd_entry then return cwd_entry end
  return nil
end

local function is_node_command(value)
  local base = (tostring(value or ''):match('([^/\\]+)$') or ''):lower()
  return base == 'node' or base == 'node.exe' or base:match('^node%d') ~= nil
end

local function node_command(cmd)
  local first = tostring((cmd and cmd[1]) or '')
  if is_node_command(first) then return first end
  return 'node'
end

local function packaged_server_executable(cmd)
  if not cmd or not cmd[1] then return nil end
  local first = tostring(cmd[1])
  if is_node_command(first) then return nil end
  for _, arg in ipairs(cmd) do
    if is_js_entry(arg) then return nil end
  end
  if vim.fn.executable(first) == 1 then return first end
  return nil
end

local function read_packaged_manifest(exe)
  if not exe then return nil end
  local ok, output = pcall(vim.fn.system, { exe, '--print-manifest' })
  if not ok or vim.v.shell_error ~= 0 then return nil end
  local ok_json, decoded = pcall(vim.json.decode, tostring(output))
  if not ok_json or type(decoded) ~= 'table' then return nil end
  if decoded.packaged == false or not decoded.target or not decoded.version then return nil end
  return decoded
end

local function read_packaged_helper_path(exe)
  if not exe then return nil end
  local ok, output = pcall(vim.fn.system, { exe, '--print-helper-path' })
  if not ok or vim.v.shell_error ~= 0 then return nil end
  local helper = vim.trim(tostring(output))
  if helper ~= '' and vim.fn.filereadable(helper) == 1 then return helper end
  return nil
end

local function platform_label(cmd)
  local node = node_command(cmd)
  if vim.fn.executable(node) == 1 then
    local out = vim.trim(vim.fn.system({ node, '-p', 'process.platform + "-" + process.arch' }))
    if out:match('^[%w_]+%-[%w_]+$') then return out end
  end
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
  return arch .. '-' .. cpu
end

local function find_platform_helper(cmd)
  local label = platform_label(cmd)
  local exe = label:match('^win32%-') and 'gohtml-go-helper.exe' or 'gohtml-go-helper'
  local starts = {}
  local entry = find_server_js_entry(cmd)
  if entry then
    table.insert(starts, vim.fs.dirname(vim.fn.fnamemodify(entry, ':p')))
  end
  local first = tostring((cmd and cmd[1]) or '')
  local exe_path = first ~= '' and vim.fn.exepath(first) or ''
  if exe_path ~= '' then
    table.insert(starts, vim.fs.dirname(exe_path))
  end
  table.insert(starts, vim.fn.getcwd())
  local candidates = {}
  local seen = {}
  for _, start in ipairs(starts) do
    local dir = start
    for _ = 1, 7 do
      local bin_candidate = dir .. '/bin/' .. label .. '/' .. exe
      local optional_candidate = dir .. '/node_modules/@gohtml/helper-' .. label .. '/bin/' .. exe
      if not seen[bin_candidate] then
        seen[bin_candidate] = true
        table.insert(candidates, bin_candidate)
      end
      if not seen[optional_candidate] then
        seen[optional_candidate] = true
        table.insert(candidates, optional_candidate)
      end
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
  local entry = find_server_js_entry(cmd)
  if entry then
    local dir = vim.fs.dirname(vim.fn.fnamemodify(entry, ':p'))
    for _ = 1, 6 do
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

  -- Project config is read early so helper.path selection matches the server.
  local bufnr = vim.api.nvim_get_current_buf()
  local markers = opts.root_markers or { 'go.mod', '.gohtml-lsp.json', '.git' }
  local root = opts.root_dir or vim.fs.root(bufnr, markers) or vim.fn.getcwd()
  local config_file = root .. '/.gohtml-lsp.json'
  local decoded, config_read_err = nil, nil
  if vim.fn.filereadable(config_file) == 1 then
    decoded, config_read_err = read_json(config_file)
  end

  -- Packaged single-binary runtime detection. Only treat a command as packaged
  -- when --print-manifest reports an embedded packaged manifest.
  local server_exe = packaged_server_executable(cmd)
  local binary_manifest = read_packaged_manifest(server_exe)
  if binary_manifest then
    add('ok', 'Embedded runtime: gohtml-lsp ' .. tostring(binary_manifest.version) .. ' (' .. tostring(binary_manifest.target) .. '), Node ' .. tostring(binary_manifest.nodeVersion))
  end

  -- Node runtime
  if binary_manifest and binary_manifest.nodeVersion then
    local node_item = M._version_item('node', tostring(binary_manifest.nodeVersion))
    add(node_item.level, 'Embedded ' .. node_item.msg, 'Embedded Node runtime inside the gohtml-lsp executable')
  else
    local node_bin = node_command(cmd)
    if vim.fn.executable(node_bin) == 1 then
      local ver = vim.trim(vim.fn.system({ node_bin, '--version' }))
      local node_item = M._version_item('node', ver)
      add(node_item.level, node_item.msg, node_item.detail)
    else
      add('warn', 'node was not found on PATH', 'The Node-based editor server needs Node 26 LTS (>=26.13.1) at runtime; configured node: ' .. tostring(node_bin))
    end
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

  -- Helper binary + initialize handshake. Match the server order:
  -- project config helper.path > GOHTML_HELPER_BIN/plugin helper_path > packaged helper > PATH.
  local helper = nil
  if type(decoded) == 'table' and type(decoded.helper) == 'table' and type(decoded.helper.path) == 'string' and decoded.helper.path ~= '' then
    local configured = decoded.helper.path
    local absolute = configured:match('^/') or configured:match('^%a:[/\\]') or configured:match('^\\\\')
    helper = absolute and configured or (root .. '/' .. configured)
  end
  if not helper or helper == '' then helper = opts.helper_path end
  if not helper or helper == '' then helper = vim.env.GOHTML_HELPER_BIN end

  -- Only probe embedded/packaged helper locations when no explicit override is configured.
  local platform_helper = nil
  if not helper or helper == '' then
    if binary_manifest then
      local embedded_helper_path = read_packaged_helper_path(server_exe)
      platform_helper = embedded_helper_path
      if platform_helper then
        add('ok', 'Embedded helper binary available: ' .. platform_helper)
      else
        add('error', 'Embedded helper extraction failed', 'Run the executable with --print-helper-path for details; semantic features may degrade')
      end
    else
      platform_helper = find_platform_helper(cmd)
      if platform_helper then
        add('ok', 'Packaged helper binary available: ' .. platform_helper)
      else
        add('warn', 'No packaged/optional platform helper found near the server', 'Using configured helper_path/env/PATH or go install fallback')
      end
    end
  end

  if not helper or helper == '' then helper = platform_helper end
  if not helper or helper == '' then helper = vim.fn.exepath('gohtml-go-helper') end
  if not helper or helper == '' then
    add('warn', 'Go helper not found via helper.path, GOHTML_HELPER_BIN, packaged helper, or PATH', 'Go semantic features degrade until a helper is available')
  elseif not executable_ok(helper) then
    add('error', 'Configured Go helper is not executable: ' .. helper)
  else
    local req = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"0.3.0"}}\n'
    local ok, output = pcall(vim.fn.system, { helper }, req)
    for _, item in ipairs(M._handshake_items(helper, ok, vim.v.shell_error, output)) do
      add(item.level, item.msg, item.detail)
    end
  end

  -- TypeScript SDK
  if binary_manifest then
    local ts_version = binary_manifest.typescriptVersion and (' ' .. tostring(binary_manifest.typescriptVersion)) or ''
    add('ok', 'Embedded TypeScript SDK available' .. ts_version)
  else
    local ts = find_typescript_sdk(opts, cmd)
    if ts then
      add('ok', 'TypeScript SDK found: ' .. ts)
    else
      add('warn', 'TypeScript SDK not found', 'Project-aware TypeScript needs the server dependency typescript (<7)')
    end
  end

  -- Project config and tsconfig
  if vim.fn.filereadable(config_file) == 1 then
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
      add('error', 'Project config is invalid: ' .. config_file, tostring(config_read_err))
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
