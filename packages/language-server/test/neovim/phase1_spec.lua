-- Headless Neovim Phase 1 integration test.
-- Run through packages/language-server/scripts/test-neovim.ts.

local function fail(msg)
  io.stderr:write('NEOVIM_PHASE1_FAIL: ' .. tostring(msg) .. '\n')
  vim.cmd('cquit')
end

local function assert_true(cond, msg)
  if not cond then fail(msg) end
end

local function assert_contains(list, value, msg)
  for _, item in ipairs(list) do
    if item == value then return end
  end
  local sample = {}
  for i = 1, math.min(#list, 12) do sample[i] = list[i] end
  fail((msg or 'missing value') .. ': ' .. tostring(value) .. ' in [' .. table.concat(sample, ', ') .. (#list > 12 and ', ...' or '') .. ']')
end

local node = vim.env.GOHTML_NODE
local server_entry = vim.env.GOHTML_SERVER_ENTRY
local helper_bin = vim.env.GOHTML_HELPER_BIN
local fixture_dir = vim.env.GOHTML_FIXTURE_DIR
local html_project_dir = vim.env.GOHTML_HTML_PROJECT_DIR
local no_html_project_dir = vim.env.GOHTML_NO_HTML_PROJECT_DIR
local custom_delim_project_dir = vim.env.GOHTML_CUSTOM_DELIM_PROJECT_DIR
local orphan_project_dir = vim.env.GOHTML_ORPHAN_PROJECT_DIR
local bad_delim_project_dir = vim.env.GOHTML_BAD_DELIM_PROJECT_DIR
local nvim_runtime = vim.env.GOHTML_RUNTIME
local result_file = vim.env.GOHTML_RESULT_FILE
for name, value in pairs({
  GOHTML_NODE = node, GOHTML_SERVER_ENTRY = server_entry, GOHTML_HELPER_BIN = helper_bin,
  GOHTML_FIXTURE_DIR = fixture_dir, GOHTML_HTML_PROJECT_DIR = html_project_dir,
  GOHTML_NO_HTML_PROJECT_DIR = no_html_project_dir,
  GOHTML_CUSTOM_DELIM_PROJECT_DIR = custom_delim_project_dir,
  GOHTML_ORPHAN_PROJECT_DIR = orphan_project_dir,
  GOHTML_BAD_DELIM_PROJECT_DIR = bad_delim_project_dir,
  GOHTML_RUNTIME = nvim_runtime, GOHTML_RESULT_FILE = result_file,
}) do
  if not value then fail('missing environment variable ' .. name) end
end

vim.o.hidden = true
vim.o.swapfile = false
vim.opt.runtimepath:prepend(nvim_runtime)
vim.cmd('filetype on')

local attached_buffers = {}
vim.api.nvim_create_autocmd('LspAttach', {
  callback = function(args)
    attached_buffers[args.buf] = true
  end,
})

local gohtml = require('gohtml')
gohtml.setup({
  cmd = { node, server_entry, '--stdio' },
  helper_path = helper_bin,
  html = true,
  init_options = {},
})

local function clients_for(bufnr)
  return vim.lsp.get_clients({ bufnr = bufnr })
end

local function gohtml_client(bufnr)
  local clients = clients_for(bufnr)
  assert_true(#clients == 1, 'expected exactly one LSP client on buffer ' .. bufnr .. ', got ' .. #clients)
  local c = clients[1]
  assert_true(c.name == 'gohtml_lsp', 'unexpected client name: ' .. tostring(c.name))
  assert_true(c.initialized == true, 'client not initialized')
  return c
end

local function open_file(path, expected_ft)
  vim.cmd('edit ' .. vim.fn.fnameescape(path))
  local bufnr = vim.api.nvim_get_current_buf()
  assert_true(vim.bo[bufnr].filetype == expected_ft, 'expected filetype ' .. expected_ft .. ' for ' .. path .. ', got ' .. tostring(vim.bo[bufnr].filetype))
  local ok = vim.wait(20000, function()
    local clients = clients_for(bufnr)
    return #clients == 1 and clients[1].name == 'gohtml_lsp' and clients[1].initialized == true
  end, 50)
  if not ok then fail('client did not attach/initialize for ' .. path .. ' ft=' .. tostring(vim.bo[bufnr].filetype)) end
  return bufnr
end

local function locate(bufnr, needle, extra, last)
  local lines = vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
  local indices = {}
  if last then
    for li = #lines, 1, -1 do indices[#indices + 1] = li end
  else
    for li = 1, #lines do indices[#indices + 1] = li end
  end
  for _, li in ipairs(indices) do
    local line = lines[li]
    local s = string.find(line, needle, 1, true)
    if s then
      local byte_col = (s - 1) + (extra or #needle)
      return li - 1, byte_col, line
    end
  end
  fail('needle not found: ' .. needle)
end

local function buf_uri(bufnr)
  if vim.uri and vim.uri.from_buf then return vim.uri.from_buf(bufnr) end
  return vim.uri_from_bufnr(bufnr)
end

local function make_position_params(bufnr, line0, byte_col)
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
  for cid, resp in pairs(response) do
    assert_true(cid ~= nil, 'missing client id')
    if resp.err then err = resp.err end
    result = resp.result
  end
  if err then fail(method .. ' error: ' .. vim.inspect(err)) end
  return result
end

local function completion_items_at(bufnr, line0, byte_col)
  local params = make_position_params(bufnr, line0, byte_col)
  local result = request_lsp(bufnr, 'textDocument/completion', params)
  local items = {}
  if type(result) == 'table' then
    if result.items then
      items = result.items
    else
      items = result
    end
  end
  local labels = {}
  for _, item in ipairs(items) do labels[#labels + 1] = item.label end
  return items, labels, params
end

local function completion_at_needle(bufnr, needle, extra, last)
  local line0, byte_col, line = locate(bufnr, needle, extra, last)
  local items, labels, params = completion_items_at(bufnr, line0, byte_col)
  return items, labels, params, line0, byte_col, line
end

local function wait_completion(bufnr, needle, extra, wanted, last)
  local items, labels, params, line0, byte_col, line
  local ok = vim.wait(20000, function()
    items, labels, params, line0, byte_col, line = completion_at_needle(bufnr, needle, extra, last)
    for _, label in ipairs(labels) do
      if label == wanted then return true end
    end
    return false
  end, 150)
  if not ok then
    assert_contains(labels or {}, wanted, 'completion missing ' .. tostring(wanted))
  end
  return items, labels, params, line0, byte_col, line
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

local function diagnostic_wait(bufnr, predicate, timeout)
  local ok = vim.wait(timeout or 15000, function()
    return predicate(vim.diagnostic.get(bufnr))
  end, 60)
  return ok, vim.diagnostic.get(bufnr)
end

local function main()
  -- 1. Filetypes, attachment, UTF-16 and action completion on main fixture.
  local page_path = fixture_dir .. '/page.gotmpl'
  local page_buf = open_file(page_path, 'gotmpl')
  local main_client = gohtml_client(page_buf)
  assert_true(main_client.offset_encoding == 'utf-16', 'offset_encoding=' .. tostring(main_client.offset_encoding))
  assert_true(attached_buffers[page_buf] == true, 'LspAttach did not fire for page.gotmpl')

  local summary = { encoding = main_client.offset_encoding, filetypes = {}, clients = {} }

  local action_items, action_labels, action_params, action_line, action_col, action_text =
    wait_completion(page_buf, '.User.}}', #'.User.', 'Email')
  assert_contains(action_labels, 'Name', 'action completion missing Name')
  assert_contains(action_labels, 'Role', 'action completion missing Role')
  local expected_utf16 = vim.str_utfindex(action_text, 'utf-16', action_col)
  assert_true(action_params.position.character == expected_utf16,
    'request character ' .. tostring(action_params.position.character) .. ' != utf-16 ' .. tostring(expected_utf16))
  summary.action = action_labels
  summary.action_utf16_character = action_params.position.character

  -- 2. CSS, TypeScript/on* handler completion.
  local css_lines = vim.api.nvim_buf_get_lines(page_buf, 0, -1, false)
  local style_line
  for li, line in ipairs(css_lines) do
    if string.find(line, '.card {', 1, true) then style_line = li - 1 end
  end
  assert_true(style_line ~= nil, '.card style rule not found')
  -- The blank line inside .card is two lines below the selector line.
  local css_items2, css_labels2
  local css_ok = vim.wait(20000, function()
    css_items2, css_labels2 = completion_items_at(page_buf, style_line + 2, 0)
    for _, label in ipairs(css_labels2) do
      if label == 'color' then return true end
    end
    return false
  end, 150)
  assert_contains(css_labels2 or {}, 'color', 'CSS blank-line completion missing color')
  assert_contains(css_labels2 or {}, 'display', 'CSS completion missing display')
  summary.css = { 'color', 'display', count = #css_items2 }

  local _, web_labels = wait_completion(page_buf, 'const role = web.', nil, 'formatRole')
  assert_contains(web_labels, 'ROLES', 'TS completion missing ROLES')
  local _, script_console = wait_completion(page_buf, 'console.', nil, 'log', true)
  assert_contains(script_console, 'log', 'TS completion missing console.log in script')
  local _, handler_console = wait_completion(page_buf, 'console.', nil, 'log', false)
  assert_contains(handler_console, 'log', 'TS completion missing console.log in on* handler')
  summary.ts = { web = web_labels, script_console = script_console, handler_console = handler_console }

  -- 3. Hover and definition: FuncMap function, template name, template variable, dot field.
  local upper_line, upper_col = locate(page_buf, '{{upper .User.Name}}', #'{{upper')
  local upper_hover = request_lsp(page_buf, 'textDocument/hover', make_position_params(page_buf, upper_line, upper_col))
  assert_true(hover_text(upper_hover):find('upper', 1, true) ~= nil, 'hover for upper failed: ' .. vim.inspect(upper_hover))
  local upper_def = request_lsp(page_buf, 'textDocument/definition', make_position_params(page_buf, upper_line, upper_col))
  assert_true(type(upper_def) == 'table' and #upper_def > 0, 'definition for upper missing')
  assert_true(tostring(location_uri(upper_def[1])):find('strings.go', 1, true) ~= nil, 'upper definition should resolve to strings.go')

  local card_line, card_col = locate(page_buf, '{{template "card" .}}', #'{{template "card')
  local card_def = request_lsp(page_buf, 'textDocument/definition', make_position_params(page_buf, card_line, card_col))
  assert_true(type(card_def) == 'table' and #card_def > 0, 'definition for card missing')
  assert_true(tostring(location_uri(card_def[1])):find('partials.gotmpl', 1, true) ~= nil, 'card definition should resolve to partials.gotmpl')

  local role_line, role_col = locate(page_buf, 'Role: {{$role}}', #'Role: {{$role')
  local role_hover = request_lsp(page_buf, 'textDocument/hover', make_position_params(page_buf, role_line, role_col))
  assert_true(hover_text(role_hover):find('$role', 1, true) ~= nil, 'hover for $role failed: ' .. vim.inspect(role_hover))
  local role_def = request_lsp(page_buf, 'textDocument/definition', make_position_params(page_buf, role_line, role_col))
  assert_true(type(role_def) == 'table' and #role_def > 0, 'definition for $role missing')

  local field_extra = #'{{.User.' + 2
  local field_line, field_col = locate(page_buf, '{{.User.Name}}', field_extra)
  local field_hover = request_lsp(page_buf, 'textDocument/hover', make_position_params(page_buf, field_line, field_col))
  assert_true(hover_text(field_hover):find('field `Name`', 1, true) ~= nil, 'hover for .User.Name failed')
  summary.navigation = { upper = true, card = true, role = true, field = true }

  -- 4. Other supported extensions and HTML boundary.
  local gohtml_buf = open_file(fixture_dir .. '/page.gohtml', 'gotmpl')
  local _, gohtml_labels = wait_completion(gohtml_buf, '.User.}}', #'.User.', 'Email')
  summary.gohtml = gohtml_labels
  local tmpl_buf = open_file(fixture_dir .. '/extra.tmpl', 'gotmpl')
  local _, tmpl_labels = wait_completion(tmpl_buf, '.User.}}', #'.User.', 'Email')
  summary.tmpl = tmpl_labels
  local probe_buf = open_file(fixture_dir .. '/html-probe.gotmpl', 'gotmpl')
  local _, tag_labels = wait_completion(probe_buf, '<di', nil, 'div')
  summary.html = { div = true }

  -- 5. Clean fixture has no diagnostics.
  local clean_buf = open_file(fixture_dir .. '/clean.gotmpl', 'gotmpl')
  vim.wait(1200, function() return false end, 50)
  local clean_diags = vim.diagnostic.get(clean_buf)
  assert_true(#clean_diags == 0, 'clean.gotmpl produced diagnostics: ' .. vim.inspect(clean_diags))

  -- 6. Apply completion edit and verify incremental didChange keeps TS working.
  local email_item
  for _, item in ipairs(action_items) do
    if item.label == 'Email' then email_item = item end
  end
  assert_true(email_item ~= nil and email_item.textEdit ~= nil, 'Email item/textEdit missing')
  vim.lsp.util.apply_text_edits({ email_item.textEdit }, page_buf, main_client.offset_encoding)
  vim.wait(300, function() return false end, 20)
  local updated_lines = vim.api.nvim_buf_get_lines(page_buf, 0, -1, false)
  local applied = false
  for _, line in ipairs(updated_lines) do
    if string.find(line, '{{.User.Email}}', 1, true) then applied = true end
  end
  assert_true(applied, 'completion edit did not produce {{.User.Email}}')
  summary.applied_edit_line = updated_lines[action_line + 1]
  local _, after_edit_web = wait_completion(page_buf, 'const role = web.', nil, 'formatRole')
  assert_contains(after_edit_web, 'formatRole', 'TS completion failed after incremental didChange')
  summary.after_edit_ts = after_edit_web

  -- 7. .html opt-in project (config + plugin html=true), undefined diagnostics, formatting.
  local html_page = open_file(html_project_dir .. '/page.html', 'html')
  local _, html_labels = wait_completion(html_page, '.User.}}', #'.User.', 'Email')
  assert_contains(html_labels, 'Name', '.html action completion missing Name')
  summary.html_project = html_labels

  -- html=true alone must not attach .html buffers unless project config opts in.
  vim.cmd('edit ' .. vim.fn.fnameescape(no_html_project_dir .. '/page.html'))
  local no_html_buf = vim.api.nvim_get_current_buf()
  assert_true(vim.bo[no_html_buf].filetype == 'html', 'expected html filetype for no-opt-in buffer')
  vim.wait(800, function() return false end, 50)
  assert_true(#clients_for(no_html_buf) == 0, 'html=true attached .html without project config opt-in')
  summary.no_html_attach = true

  local bad_buf = open_file(html_project_dir .. '/bad.gotmpl', 'gotmpl')
  local ok, bad_diags = diagnostic_wait(bad_buf, function(diags)
    for _, d in ipairs(diags) do
      if d.code == 'template/undefined' then return true end
    end
    return false
  end, 15000)
  assert_true(ok, 'bad.gotmpl missing undefined template diagnostic: ' .. vim.inspect(bad_diags))
  local undefined_sev
  for _, d in ipairs(bad_diags) do
    if d.code == 'template/undefined' then undefined_sev = d.severity end
  end
  assert_true(undefined_sev == vim.diagnostic.severity.ERROR, 'undefined template severity should be ERROR from config')
  summary.undefined_diag = { count = #bad_diags, severity = undefined_sev }

  local format_buf = open_file(html_project_dir .. '/format.gotmpl', 'gotmpl')
  local before_lines = vim.api.nvim_buf_get_lines(format_buf, 0, -1, false)
  assert_true(before_lines[2] == '<p>{{.Title}}</p>', 'unexpected format fixture start: ' .. vim.inspect(before_lines))
  vim.cmd('GohtmlFormat')
  local formatted_ok = vim.wait(5000, function()
    local ls = vim.api.nvim_buf_get_lines(format_buf, 0, -1, false)
    return ls[2] == '  <p>{{.Title}}</p>'
  end, 50)
  assert_true(formatted_ok, 'GohtmlFormat did not indent template: ' .. vim.inspect(vim.api.nvim_buf_get_lines(format_buf, 0, -1, false)))
  summary.formatted = vim.api.nvim_buf_get_lines(format_buf, 0, -1, false)

  -- 7b. Phase 2 rename/code actions/symbols/links/signature and custom delimiters.
  assert_true(vim.fn.exists(':GohtmlRename') > 0, 'GohtmlRename command missing')
  assert_true(vim.fn.exists(':GohtmlCodeAction') > 0, 'GohtmlCodeAction command missing')
  local rename_resp = request_lsp(page_buf, 'textDocument/rename', {
    textDocument = { uri = buf_uri(page_buf) },
    position = make_position_params(page_buf, card_line, card_col).position,
    newName = 'panel',
  })
  assert_true(rename_resp ~= nil and rename_resp.changes ~= nil, 'template rename returned no changes: ' .. vim.inspect(rename_resp))
  local symbols_resp = request_lsp(page_buf, 'textDocument/documentSymbol', { textDocument = { uri = buf_uri(page_buf) } })
  assert_true(type(symbols_resp) == 'table' and #symbols_resp > 0, 'document symbols missing')
  local links_resp = request_lsp(page_buf, 'textDocument/documentLink', { textDocument = { uri = buf_uri(page_buf) } })
  assert_true(type(links_resp) == 'table' and #links_resp > 0, 'document links missing')
  local sig_resp = request_lsp(page_buf, 'textDocument/signatureHelp', {
    textDocument = { uri = buf_uri(page_buf) },
    position = make_position_params(page_buf, upper_line, upper_col).position,
  })
  assert_true(sig_resp ~= nil and type(sig_resp.signatures) == 'table', 'signature help missing')

  local custom_path = custom_delim_project_dir .. '/page.gotmpl'
  local custom_buf = open_file(custom_path, 'gotmpl')
  local _, custom_labels = wait_completion(custom_buf, '[[.Name]]', #'[[.Na', 'Name')
  assert_contains(custom_labels, 'Name', 'custom delimiter completion missing Name')

  local orphan_path = orphan_project_dir .. '/page.gotmpl'
  local orphan_buf = open_file(orphan_path, 'gotmpl')
  local orphan_uri = buf_uri(orphan_buf)
  local orphan_actions
  local orphan_ok = vim.wait(20000, function()
    local res = request_lsp(orphan_buf, 'textDocument/codeAction', {
      textDocument = { uri = orphan_uri },
      range = { start = { line = 0, character = 0 }, ['end'] = { line = 0, character = 1 } },
      context = { diagnostics = {} },
    })
    if type(res) == 'table' and #res > 0 then orphan_actions = res; return true end
    return false
  end, 150)
  assert_true(orphan_ok, 'orphan template code action missing')
  assert_true(orphan_actions[1].edit ~= nil and orphan_actions[1].title:find('Associate', 1, true) ~= nil, 'orphan quickfix edit missing')
  summary.phase2 = { rename = true, symbols = true, links = true, signature = true, custom_delims = custom_labels, code_action = orphan_actions[1].title }

  -- 8. One client per buffer and no gopls anywhere.
  for _, entry in ipairs({
    { 'page', page_buf }, { 'gohtml', gohtml_buf }, { 'tmpl', tmpl_buf }, { 'probe', probe_buf },
    { 'clean', clean_buf }, { 'html_page', html_page }, { 'bad', bad_buf }, { 'format', format_buf },
    { 'custom_delim', custom_buf }, { 'orphan', orphan_buf },
  }) do
    local bufnr = entry[2]
    local clients = clients_for(bufnr)
    assert_true(#clients == 1 and clients[1].name == 'gohtml_lsp', 'expected one gohtml_lsp client on ' .. entry[1])
    summary.clients[entry[1]] = { clients[1].name }
  end
  summary.filetypes = {
    gotmpl = vim.bo[page_buf].filetype,
    gohtml = vim.bo[gohtml_buf].filetype,
    tmpl = vim.bo[tmpl_buf].filetype,
    html = vim.bo[html_page].filetype,
  }

  -- 9. Health: healthy project, missing helper, missing tsconfig, invalid config.
  vim.api.nvim_set_current_buf(page_buf)
  local health = require('gohtml_lsp.health')
  local healthy = health.run({})
  local function find_item(items, level, substr)
    for _, it in ipairs(items) do
      if it.level == level and it.msg:find(substr, 1, true) then return it end
    end
    return nil
  end
  assert_true(find_item(healthy, 'ok', 'Go helper handshake succeeded') ~= nil, 'health: helper handshake not OK: ' .. vim.inspect(healthy))
  assert_true(find_item(healthy, 'ok', 'No gopls-on-template conflict') ~= nil, 'health: gopls check not OK')
  assert_true(find_item(healthy, 'ok', 'Node runtime available') ~= nil, 'health: Node runtime check missing')
  assert_true(find_item(healthy, 'ok', 'Go toolchain available') ~= nil, 'health: Go toolchain check missing')
  assert_true(find_item(healthy, 'ok', 'Escaping fork available') ~= nil, 'health: escaping fork check missing')
  assert_true(health._version_item('node', 'v26.13.1').level == 'ok', 'health: min Node should be supported')
  assert_true(health._version_item('node', 'v26.13.0').level == 'error', 'health: Node below minimum should error')
  assert_true(health._version_item('node', 'v27.0.0').level == 'warn', 'health: future Node should warn')
  assert_true(health._version_item('go', 'go version go1.25.0 linux/amd64').level == 'ok', 'health: Go 1.25 should be supported')
  assert_true(health._version_item('go', 'go version go1.27.4 linux/amd64').level == 'ok', 'health: Go 1.27 should be supported')
  assert_true(health._version_item('go', 'go version go1.24.9 linux/amd64').level == 'error', 'health: Go below 1.25 should error')
  assert_true(health._version_item('go', 'go version go1.28.0 linux/amd64').level == 'warn', 'health: future Go should warn')
  assert_true(health._version_item('neovim', '0.11.0').level == 'ok', 'health: Neovim 0.11 should be supported')
  assert_true(health._version_item('neovim', '0.13.0').level == 'ok', 'health: Neovim 0.13 should be supported')
  assert_true(health._version_item('neovim', '0.10.4').level == 'error', 'health: Neovim below 0.11 should error')
  assert_true(health._version_item('neovim', '0.14.0').level == 'warn', 'health: future Neovim should warn')
  local handshake_no_version = health._handshake_items('/fake/helper', true, 0, '{"result":{"protocolVersion":"0.3.0"}}')
  assert_true(handshake_no_version[1].level == 'ok', 'health: handshake ok item missing')
  assert_true(handshake_no_version[2].level == 'warn' and handshake_no_version[2].msg:find('Escaping fork version not reported', 1, true) ~= nil,
    'health: missing escapeForkVersion should warn: ' .. vim.inspect(handshake_no_version))
  local handshake_bad = health._handshake_items('/fake/helper', false, 1, 'boom')
  assert_true(handshake_bad[1].level == 'error' and handshake_bad[1].msg:find('failed initialize handshake', 1, true) ~= nil,
    'health: failed handshake should error: ' .. vim.inspect(handshake_bad))
  local expected_transport = (main_client.server_capabilities and main_client.server_capabilities.diagnosticProvider) and 'pull' or 'push'
  assert_true(find_item(healthy, 'ok', 'Diagnostics transport: ' .. expected_transport) ~= nil,
    'health: expected diagnostics transport ' .. expected_transport .. ' missing: ' .. vim.inspect(healthy))
  assert_true(find_item(healthy, 'error', '') == nil, 'health: unexpected error on healthy project: ' .. vim.inspect(healthy))
  summary.health = healthy

  local valid = health.run({ root_dir = html_project_dir, helper_path = helper_bin })
  assert_true(find_item(valid, 'ok', 'Project config valid') ~= nil, 'health: valid project config not reported as OK: ' .. vim.inspect(valid))

  local missing = health.run({ helper_path = '/nonexistent/gohtml-go-helper', root_dir = html_project_dir })
  assert_true(find_item(missing, 'error', 'Go helper') ~= nil, 'health: missing helper not reported as ERROR')
  assert_true(find_item(missing, 'warn', 'No tsconfig.json') ~= nil, 'health: missing tsconfig not reported as WARN')

  local old_path = vim.env.PATH
  vim.env.PATH = '/nonexistent-gohtml-path'
  local no_node = health.run({
    root_dir = html_project_dir,
    helper_path = helper_bin,
    cmd = { 'node', server_entry, '--stdio' },
  })
  vim.env.PATH = old_path
  assert_true(find_item(no_node, 'warn', 'node was not found') ~= nil, 'health: missing node not reported as WARN: ' .. vim.inspect(no_node))
  assert_true(find_item(no_node, 'warn', 'go was not found') ~= nil, 'health: missing go not reported as WARN: ' .. vim.inspect(no_node))
  assert_true(find_item(no_node, 'warn', 'gopls was not found') ~= nil, 'health: missing gopls not reported as WARN: ' .. vim.inspect(no_node))

  -- A non-node executable without a packaged manifest (e.g. a source gohtml-lsp
  -- wrapper) must not be classified as an embedded binary or report embedded errors.
  if vim.fn.has('win32') == 0 then
    local wrapper_dir = vim.fn.tempname()
    vim.fn.mkdir(wrapper_dir, 'p')
    local wrapper = wrapper_dir .. '/gohtml-lsp'
    vim.fn.writefile({
      '#!/bin/sh',
      'if [ "$1" = "--print-manifest" ]; then',
      '  printf \'%s\\n\' \'{"version":"1.1.0","target":"linux-x64","packaged":false}\'',
      '  exit 0',
      'fi',
      'exit 0',
    }, wrapper)
    vim.fn.setfperm(wrapper, 'rwxr-xr-x')
    local source_cmd_health = health.run({ root_dir = html_project_dir, helper_path = helper_bin, cmd = { wrapper, '--stdio' } })
    vim.fn.delete(wrapper_dir, 'rf')
    assert_true(find_item(source_cmd_health, 'ok', 'Embedded runtime:') == nil,
      'health: source wrapper misclassified as packaged runtime: ' .. vim.inspect(source_cmd_health))
    assert_true(find_item(source_cmd_health, 'ok', 'Embedded helper binary available') == nil,
      'health: source wrapper reported embedded helper: ' .. vim.inspect(source_cmd_health))
    assert_true(find_item(source_cmd_health, 'error', 'Embedded helper extraction failed') == nil,
      'health: source wrapper reported embedded extraction error: ' .. vim.inspect(source_cmd_health))
    assert_true(find_item(source_cmd_health, 'ok', 'Go helper handshake succeeded') ~= nil,
      'health: source wrapper helper handshake missing: ' .. vim.inspect(source_cmd_health))
  end

  local bad_helper = vim.fn.tempname()
  vim.fn.writefile({ 'not an executable helper' }, bad_helper)
  local bad_handshake = health.run({ root_dir = html_project_dir, helper_path = bad_helper })
  vim.fn.delete(bad_helper)
  assert_true(find_item(bad_handshake, 'error', 'Go helper failed initialize handshake') ~= nil,
    'health: failed helper handshake not reported as ERROR: ' .. vim.inspect(bad_handshake))

  local helper_cfg_dir = vim.fn.tempname()
  vim.fn.mkdir(helper_cfg_dir, 'p')
  vim.fn.writefile({ vim.json.encode({ helper = { path = '/nonexistent/configured-helper' } }) }, helper_cfg_dir .. '/.gohtml-lsp.json')
  local configured_helper = health.run({ root_dir = helper_cfg_dir })
  vim.fn.delete(helper_cfg_dir, 'rf')
  assert_true(find_item(configured_helper, 'error', '/nonexistent/configured-helper') ~= nil,
    'health: project helper.path precedence not honored: ' .. vim.inspect(configured_helper))

  local old_cwd = vim.fn.getcwd()
  local no_ts_dir = vim.fn.tempname()
  vim.fn.mkdir(no_ts_dir, 'p')
  local fake_server = no_ts_dir .. '/server.js'
  vim.fn.writefile({ '// fake server' }, fake_server)
  vim.fn.chdir(no_ts_dir)
  local no_ts = health.run({
    root_dir = html_project_dir,
    helper_path = helper_bin,
    cmd = { node, fake_server, '--stdio' },
  })
  vim.fn.chdir(old_cwd)
  vim.fn.delete(no_ts_dir, 'rf')
  assert_true(find_item(no_ts, 'warn', 'TypeScript SDK not found') ~= nil, 'health: missing TypeScript SDK not reported as WARN: ' .. vim.inspect(no_ts))

  local old_gopls = vim.lsp.config.gopls
  vim.lsp.config.gopls = { filetypes = { 'go', 'gotmpl' } }
  local conflict = health.run({ root_dir = html_project_dir, helper_path = helper_bin })
  if old_gopls ~= nil then vim.lsp.config.gopls = old_gopls end
  assert_true(find_item(conflict, 'warn', 'gopls may attach') ~= nil, 'health: gopls conflict not reported as WARN: ' .. vim.inspect(conflict))

  local bad_root = vim.fn.tempname()
  vim.fn.mkdir(bad_root, 'p')
  vim.fn.writefile({ '{ not valid json' }, bad_root .. '/.gohtml-lsp.json')
  local invalid = health.run({ root_dir = bad_root })
  assert_true(find_item(invalid, 'error', 'Project config is invalid') ~= nil, 'health: invalid config not reported as ERROR')
  vim.fn.delete(bad_root, 'rf')
  local bad_delims = health.run({ root_dir = bad_delim_project_dir, helper_path = helper_bin })
  assert_true(find_item(bad_delims, 'error', 'delimiters') ~= nil, 'health: invalid delimiters not reported as ERROR: ' .. vim.inspect(bad_delims))

  -- Standard :checkhealth command should run and load the health check.
  local check_ok, check_err = pcall(vim.cmd, 'checkhealth gohtml_lsp')
  assert_true(check_ok, 'checkhealth command failed: ' .. tostring(check_err))
  vim.wait(500, function() return false end, 20)
  local health_lines = table.concat(vim.api.nvim_buf_get_lines(0, 0, -1, false), '\n')
  assert_true(health_lines:find('Go helper handshake succeeded', 1, true) ~= nil, ':checkhealth gohtml_lsp output did not include helper check')
  summary.checkhealth = true

  vim.fn.writefile({ vim.json.encode(summary) }, result_file)
  print('NEOVIM_PHASE1_TEST_OK ' .. vim.json.encode(summary))
  vim.cmd('qa!')
end

local ok, err = xpcall(main, debug.traceback)
if not ok then fail(err) end
