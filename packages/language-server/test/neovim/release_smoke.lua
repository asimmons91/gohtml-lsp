-- Headless Neovim clean-install smoke test for released binaries/tarballs.
-- Run through scripts/verify-binary.ts (binary mode) or scripts/verify-release.ts (source tarball mode).

local function fail(msg)
  io.stderr:write('RELEASE_SMOKE_FAIL: ' .. tostring(msg) .. '\n')
  vim.cmd('cquit')
end

local function assert_true(cond, msg)
  if not cond then fail(msg) end
end

local server_bin = vim.env.GOHTML_SERVER_BIN
local node = vim.env.GOHTML_NODE
local server_entry = vim.env.GOHTML_SERVER_ENTRY
if server_bin and server_bin ~= '' then
  assert_true(server_entry == nil or server_entry == '', 'set either GOHTML_SERVER_BIN or GOHTML_SERVER_ENTRY, not both')
else
  node = assert(node, 'GOHTML_NODE missing')
  server_entry = assert(server_entry, 'GOHTML_SERVER_ENTRY missing')
end
local project_dir = assert(vim.env.GOHTML_PROJECT_DIR, 'GOHTML_PROJECT_DIR missing')
local nvim_runtime = assert(vim.env.GOHTML_RUNTIME, 'GOHTML_RUNTIME missing')
local result_file = assert(vim.env.GOHTML_RESULT_FILE, 'GOHTML_RESULT_FILE missing')

vim.o.hidden = true
vim.o.swapfile = false
vim.opt.runtimepath:prepend(nvim_runtime)
vim.cmd('filetype on')

require('gohtml').setup({
  cmd = server_bin and { server_bin, '--stdio' } or { node, server_entry, '--stdio' },
})

local function clients_for(bufnr)
  return vim.lsp.get_clients({ bufnr = bufnr })
end

local function open_file(path)
  vim.cmd('edit ' .. vim.fn.fnameescape(path))
  local bufnr = vim.api.nvim_get_current_buf()
  assert_true(vim.bo[bufnr].filetype == 'gotmpl', 'expected gotmpl filetype for ' .. path .. ', got ' .. tostring(vim.bo[bufnr].filetype))
  local ok = vim.wait(30000, function()
    local clients = clients_for(bufnr)
    return #clients == 1 and clients[1].name == 'gohtml_lsp' and clients[1].initialized == true
  end, 50)
  if not ok then fail('client did not attach/initialize for ' .. path) end
  local clients = clients_for(bufnr)
  assert_true(#clients == 1 and clients[1].name == 'gohtml_lsp', 'expected exactly one gohtml_lsp client')
  return bufnr, clients[1]
end

local function buf_uri(bufnr)
  if vim.uri and vim.uri.from_buf then return vim.uri.from_buf(bufnr) end
  return vim.uri_from_bufnr(bufnr)
end

local function locate(bufnr, needle, extra)
  local lines = vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
  for li, line in ipairs(lines) do
    local s = string.find(line, needle, 1, true)
    if s then
      local byte_col = (s - 1) + (extra or #needle)
      return li - 1, byte_col, line
    end
  end
  fail('needle not found: ' .. tostring(needle))
end

local function position_params(bufnr, line0, byte_col)
  local line = vim.api.nvim_buf_get_lines(bufnr, line0, line0 + 1, false)[1] or ''
  if byte_col > #line then byte_col = #line end
  return {
    textDocument = { uri = buf_uri(bufnr) },
    position = { line = line0, character = vim.str_utfindex(line, 'utf-16', byte_col) },
  }
end

local function request_lsp(bufnr, method, params, timeout)
  local response = vim.lsp.buf_request_sync(bufnr, method, params, timeout or 30000)
  assert_true(response ~= nil, method .. ' request timed out')
  local result, err
  for _, resp in pairs(response) do
    if resp.err then err = resp.err end
    result = resp.result
  end
  if err then fail(method .. ' error: ' .. vim.inspect(err)) end
  return result
end

local function hover_text(result)
  if not result or not result.contents then return '' end
  local c = result.contents
  if type(c) == 'string' then return c end
  if type(c) == 'table' and c.value then return c.value end
  if type(c) == 'table' then
    local parts = {}
    for _, v in ipairs(c) do parts[#parts + 1] = type(v) == 'string' and v or v.value or '' end
    return table.concat(parts, '\n')
  end
  return ''
end

local function location_uri(loc)
  return loc.targetUri or loc.uri or (loc.target and loc.target.uri)
end

local function main()
  local page_buf, client = open_file(project_dir .. '/page.gotmpl')
  local version_cmd = server_bin and { server_bin, '--version' } or { node, server_entry, '--version' }
  local summary = {
    server_version = vim.trim(vim.fn.system(version_cmd)),
    encoding = client.offset_encoding,
  }
  assert_true(client.offset_encoding == 'utf-16', 'offset_encoding=' .. tostring(client.offset_encoding))

  -- Diagnostics: clean page must return an empty pull report.
  local uri = buf_uri(page_buf)
  local diagnostic_report = request_lsp(page_buf, 'textDocument/diagnostic', { textDocument = { uri = uri } }, 10000)
  assert_true(type(diagnostic_report) == 'table', 'diagnostic report missing')
  local diagnostic_items = diagnostic_report.items or {}
  assert_true(#diagnostic_items == 0, 'unexpected diagnostics on clean page: ' .. vim.inspect(diagnostic_items))
  summary.diagnostics = 0

  -- Completion on the incomplete action file (waits for semantic indexing).
  local completion_buf = open_file(project_dir .. '/completion.gotmpl')
  local labels = {}
  local completion_ok = vim.wait(20000, function()
    labels = {}
    local cline, ccol = locate(completion_buf, '{{.User.}}', #'{{.User.')
    local result = request_lsp(completion_buf, 'textDocument/completion', position_params(completion_buf, cline, ccol), 10000)
    local items = {}
    if type(result) == 'table' then
      items = result.items or result
    end
    for _, item in ipairs(items) do labels[#labels + 1] = item.label end
    for _, label in ipairs(labels) do
      if label == 'Email' then return true end
    end
    return false
  end, 150)
  if not completion_ok then
    fail('semantic completion missing Email; got [' .. table.concat(labels, ', ') .. ']')
  end
  summary.completion = true

  -- Hover and definition on a Go field in the clean page after indexing.
  local line0, byte_col = locate(page_buf, '{{.User.Email}}', #'{{.User.Email')
  local hover_value = ''
  local hover_ok = vim.wait(15000, function()
    local hover = request_lsp(page_buf, 'textDocument/hover', position_params(page_buf, line0, byte_col), 10000)
    hover_value = hover_text(hover)
    return hover_value:find('Email', 1, true) ~= nil
  end, 150)
  assert_true(hover_ok, 'hover missing Email field: ' .. hover_value)
  local line_def, col_def = locate(page_buf, '{{.User.Email}}', #'{{.User.Email')
  local defs = request_lsp(page_buf, 'textDocument/definition', position_params(page_buf, line_def, col_def), 15000)
  assert_true(type(defs) == 'table' and #defs > 0, 'definition missing for Email field')
  local def_uri = location_uri(defs[1]) or ''
  assert_true(def_uri:find('main.go', 1, true) ~= nil, 'definition did not target main.go: ' .. def_uri)
  summary.navigation = true

  -- Health must find the packaged helper, complete handshake, and report no errors.
  local health = require('gohtml_lsp.health')
  local items = health.run({ root_dir = project_dir })
  local helper_ok = false
  local packaged_ok = false
  local helper_marker = server_bin and 'Embedded helper binary available' or 'Packaged helper binary available'
  for _, item in ipairs(items) do
    if item.level == 'error' then fail('health error: ' .. tostring(item.msg) .. ' ' .. tostring(item.detail or '')) end
    if item.level == 'ok' and item.msg:find('Go helper handshake succeeded', 1, true) then helper_ok = true end
    if item.level == 'ok' and item.msg:find(helper_marker, 1, true) then packaged_ok = true end
  end
  assert_true(packaged_ok, 'health did not detect packaged/embedded helper: ' .. vim.inspect(items))
  assert_true(helper_ok, 'health helper handshake did not succeed: ' .. vim.inspect(items))
  local check_ok, check_err = pcall(vim.cmd, 'checkhealth gohtml_lsp')
  assert_true(check_ok, 'checkhealth command failed: ' .. tostring(check_err))
  vim.wait(500, function() return false end, 20)
  local health_lines = table.concat(vim.api.nvim_buf_get_lines(0, 0, -1, false), '\n')
  assert_true(health_lines:find('Go helper handshake succeeded', 1, true) ~= nil, ':checkhealth did not include helper handshake')
  summary.health = true

  -- Commands exist; formatting is opt-in/off by default and no-ops unchanged.
  for _, command_name in ipairs({ 'GohtmlFormat', 'GohtmlRename', 'GohtmlCodeAction' }) do
    assert_true(vim.fn.exists(':' .. command_name) == 2, 'missing command: ' .. command_name)
  end
  local before_format = vim.api.nvim_buf_get_lines(page_buf, 0, -1, false)
  vim.api.nvim_set_current_buf(page_buf)
  vim.cmd('GohtmlFormat')
  vim.wait(500, function() return false end, 20)
  local after_format = vim.api.nvim_buf_get_lines(page_buf, 0, -1, false)
  assert_true(vim.deep_equal(before_format, after_format), 'formatting must no-op when disabled by default')
  summary.commands = true
  summary.formatNoop = true

  -- No gopls client attached anywhere.
  for _, c in ipairs(vim.lsp.get_clients()) do
    assert_true(c.name ~= 'gopls', 'gopls must not be attached')
  end
  summary.noGopls = true

  -- .html is not attached without plugin opt-in.
  if vim.fn.filereadable(project_dir .. '/page.html') == 1 then
    vim.cmd('edit ' .. vim.fn.fnameescape(project_dir .. '/page.html'))
    local html_buf = vim.api.nvim_get_current_buf()
    vim.wait(500, function() return false end, 20)
    for _, c in ipairs(clients_for(html_buf)) do
      assert_true(c.name ~= 'gohtml_lsp', '.html must not attach without plugin html opt-in')
    end
    summary.htmlOptIn = true
  end

  vim.fn.writefile({ vim.json.encode(summary) }, result_file)
  print('RELEASE_SMOKE_OK ' .. vim.json.encode(summary))
  vim.cmd('qa!')
end

local ok, err = xpcall(main, debug.traceback)
if not ok then fail(err) end
