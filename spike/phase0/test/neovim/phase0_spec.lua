-- Headless Neovim Phase 0 integration test.
-- Run through scripts/test-neovim.ts, which supplies paths via environment.

local function fail(msg)
  io.stderr:write('NEOVIM_TEST_FAIL: ' .. tostring(msg) .. '\n')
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
local spike_dir = vim.env.GOHTML_SPIKE_DIR
local fixture_dir = vim.env.GOHTML_FIXTURE_DIR
local server_entry = vim.env.GOHTML_SERVER_ENTRY
local result_file = vim.env.GOHTML_RESULT_FILE
if not (node and spike_dir and fixture_dir and server_entry and result_file) then
  fail('missing GOHTML_* environment variables')
end

-- The editor server is started with cwd = spike_dir so `node --import tsx`
-- resolves from the spike's node_modules. root_dir still points at the fixture.
vim.fn.chdir(spike_dir)
vim.o.hidden = true
vim.o.swapfile = false

vim.filetype.add({
  extension = {
    gotmpl = 'gotmpl',
    gohtml = 'gotmpl',
  },
})
vim.cmd('filetype on')

local function open_file(path)
  vim.cmd('edit ' .. vim.fn.fnameescape(path))
  local bufnr = vim.api.nvim_get_current_buf()
  assert_true(vim.bo[bufnr].filetype == 'gotmpl', 'expected filetype gotmpl for ' .. path .. ', got ' .. tostring(vim.bo[bufnr].filetype))
  return bufnr
end

local config = {
  name = 'gohtml_lsp',
  cmd = { node, '--import', 'tsx', server_entry, '--stdio' },
  root_dir = fixture_dir,
  capabilities = vim.lsp.protocol.make_client_capabilities(),
  init_options = {},
  -- Neovim 0.13 calls get_language_id(bufnr, filetype); older 0.11-era
  -- configs used get_language_id(client, bufnr). Handle both shapes.
  get_language_id = function(arg1, arg2)
    local ft
    if type(arg2) == 'number' then
      ft = vim.bo[arg2].filetype
    else
      ft = arg2
    end
    if ft == 'gotmpl' or ft == 'html' or ft == 'template' then return 'gotmpl' end
    return ft
  end,
}

local attached_event = false
vim.api.nvim_create_autocmd('LspAttach', {
  callback = function(args)
    attached_event = true
    local client = vim.lsp.get_client_by_id(args.data.client_id)
    if client then
      vim.keymap.set('n', 'K', vim.lsp.buf.hover, { buffer = args.buf })
    end
  end,
})

local function locate(bufnr, needle, extra)
  local lines = vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
  for li, line in ipairs(lines) do
    local s = string.find(line, needle, 1, true)
    if s then
      local byte_col = (s - 1) + (extra or #needle)
      return li - 1, byte_col, line
    end
  end
  fail('needle not found: ' .. needle)
end

local client_id
local function start_on_buffer(bufnr)
  local id = vim.lsp.start(config, { bufnr = bufnr })
  assert_true(id ~= nil, 'vim.lsp.start returned nil')
  client_id = id
  return id
end

local function request_completion_at(bufnr, line0, byte_col)
  -- Build the LSP position directly instead of relying on cursor placement:
  -- normal-mode cursor columns clamp at the last character, while completion
  -- after a trailing '.' needs the one-past-end position. LSP positions are
  -- UTF-16 code-unit offsets, matching the server's chosen encoding.
  local line = vim.api.nvim_buf_get_lines(bufnr, line0, line0 + 1, false)[1] or ''
  if byte_col > #line then byte_col = #line end
  local params = {
    textDocument = { uri = vim.uri.from_buf(bufnr) },
    position = { line = line0, character = vim.str_utfindex(line, 'utf-16', byte_col) },
  }
  local client = vim.lsp.get_client_by_id(client_id)
  assert_true(client ~= nil, 'client disappeared')
  local response = vim.lsp.buf_request_sync(bufnr, 'textDocument/completion', params, 30000)
  assert_true(response ~= nil, 'completion request timed out')
  local items = {}
  for cid, resp in pairs(response) do
    assert_true(cid == client_id, 'completion response from unexpected client ' .. tostring(cid))
    if resp.err then fail('completion error: ' .. vim.inspect(resp.err)) end
    local result = resp.result
    if type(result) == 'table' then
      if result.items then
        for _, item in ipairs(result.items) do table.insert(items, item) end
      else
        for _, item in ipairs(result) do table.insert(items, item) end
      end
    end
  end
  local labels = {}
  for _, item in ipairs(items) do table.insert(labels, item.label) end
  return items, labels, params
end

local function locate_last(bufnr, needle, extra)
  local lines = vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
  for li = #lines, 1, -1 do
    local line = lines[li]
    local s = string.find(line, needle, 1, true)
    if s then
      local byte_col = (s - 1) + (extra or #needle)
      return li - 1, byte_col, line
    end
  end
  fail('needle not found (last): ' .. needle)
end

local function completion_at_needle(bufnr, needle, extra, last)
  local line0, byte_col, line
  if last then
    line0, byte_col, line = locate_last(bufnr, needle, extra)
  else
    line0, byte_col, line = locate(bufnr, needle, extra)
  end
  local items, labels, params = request_completion_at(bufnr, line0, byte_col)
  -- Verify the request was sent with UTF-16 positions (important when the line
  -- contains surrogate pairs such as emoji).
  local expected_utf16 = vim.str_utfindex(line, 'utf-16', byte_col)
  return items, labels, params, expected_utf16, line0, byte_col
end

local function main()
  local page_path = fixture_dir .. '/page.gotmpl'
  local page_buf = open_file(page_path)
  local id = start_on_buffer(page_buf)
  assert_true(vim.wait(30000, function()
    local c = vim.lsp.get_client_by_id(id)
    return c ~= nil and c.initialized == true
  end, 50), 'LSP client did not initialize')
  assert_true(attached_event, 'LspAttach did not fire')
  local client = vim.lsp.get_client_by_id(id)
  assert_true(client.offset_encoding == 'utf-16', 'client offset_encoding = ' .. tostring(client.offset_encoding) .. ', want utf-16')

  local summary = {
    attached = attached_event,
    encoding = client.offset_encoding,
    clients = {},
    filetypes = {},
  }

  -- 1. Action completion on a line containing emoji and CJK before the action.
  local action_items, action_labels, action_params, expected_utf16, action_line, action_col = completion_at_needle(page_buf, '.User.}}', #'.User.')
  assert_true(action_params.position.character == expected_utf16,
    'action request character ' .. tostring(action_params.position.character) .. ' != utf-16 ' .. tostring(expected_utf16))
  assert_contains(action_labels, 'Email', 'action completion missing Email')
  assert_contains(action_labels, 'Name', 'action completion missing Name')
  assert_contains(action_labels, 'Role', 'action completion missing Role')
  summary.action = action_labels
  summary.action_utf16_character = action_params.position.character
  summary.action_line_prefix = vim.api.nvim_buf_get_lines(page_buf, action_line, action_line + 1, false)[1]

  -- 2. CSS completion inside the style block's blank line.
  local css_lines = vim.api.nvim_buf_get_lines(page_buf, 0, -1, false)
  local style_line -- 0-based
  for li, line in ipairs(css_lines) do
    if string.find(line, '.card {', 1, true) then style_line = li - 1 end
  end
  assert_true(style_line ~= nil, 'style .card rule not found')
  local css_items, css_labels = request_completion_at(page_buf, style_line + 2, 0)
  assert_contains(css_labels, 'color', 'CSS completion missing color')
  assert_contains(css_labels, 'display', 'CSS completion missing display')
  summary.css = { 'color', 'display' }
  summary.css_candidate_count = #css_items

  -- 3. Project-aware TypeScript completion: tsconfig paths and DOM lib.
  local _, web_labels, web_params = completion_at_needle(page_buf, 'const role = web.')
  assert_contains(web_labels, 'formatRole', 'TS completion missing formatRole from @web/roles')
  -- The first `console.` is inside the onclick handler; the last is in the
  -- module script. Both must resolve through the TypeScript service.
  local _, handler_labels = completion_at_needle(page_buf, 'console.')
  assert_contains(handler_labels, 'log', 'TS completion missing DOM console.log in on* handler')
  local _, console_labels, console_params = completion_at_needle(page_buf, 'console.', nil, true)
  assert_contains(console_labels, 'log', 'TS completion missing DOM console.log in script')
  summary.ts = {
    web = { count = #web_labels, params = web_params.position },
    console = { count = #console_labels, params = console_params.position },
  }

  -- 4. HTML tag completion in a separate fixture file, attached to the same client.
  local probe_buf = open_file(fixture_dir .. '/html-probe.gotmpl')
  local probe_id = start_on_buffer(probe_buf)
  assert_true(probe_id == id, 'second buffer created a new client instead of reusing one')
  assert_true(vim.wait(10000, function()
    local c = vim.lsp.get_client_by_id(probe_id)
    return c ~= nil and vim.lsp.buf_is_attached(probe_buf, probe_id)
  end, 50), 'second buffer did not attach to the existing client')
  local _, tag_labels = completion_at_needle(probe_buf, '<di')
  assert_contains(tag_labels, 'div', 'HTML tag completion missing div')
  summary.html = { div = true }

  -- 5. .gohtml files use the same pipeline and work through the same client.
  local gohtml_buf = open_file(fixture_dir .. '/page.gohtml')
  local gohtml_id = start_on_buffer(gohtml_buf)
  assert_true(gohtml_id == id, '.gohtml buffer created a new client')
  assert_true(vim.wait(10000, function()
    return vim.lsp.buf_is_attached(gohtml_buf, gohtml_id)
  end, 50), '.gohtml buffer did not attach')
  local _, gohtml_labels = completion_at_needle(gohtml_buf, '.User.}}', #'.User.')
  assert_contains(gohtml_labels, 'Email', '.gohtml action completion missing Email')
  assert_contains(gohtml_labels, 'Name', '.gohtml action completion missing Name')
  summary.gohtml = gohtml_labels

  -- 6. Apply the Email completion edit on the page buffer and verify the host
  -- text changes correctly (edits are returned in UTF-16 host coordinates).
  local email_item
  for _, item in ipairs(action_items) do
    if item.label == 'Email' then email_item = item end
  end
  assert_true(email_item ~= nil, 'no Email completion item')
  assert_true(email_item.textEdit ~= nil, 'Email completion item missing textEdit')
  vim.lsp.util.apply_text_edits({ email_item.textEdit }, page_buf, client.offset_encoding)
  local updated_lines = vim.api.nvim_buf_get_lines(page_buf, 0, -1, false)
  local updated = false
  for _, line in ipairs(updated_lines) do
    if string.find(line, '{{.User.Email}}', 1, true) then updated = true end
  end
  assert_true(updated, 'applied completion edit did not produce {{.User.Email}}')
  summary.applied_edit_line = updated_lines[action_line + 1]

  -- Verify the incremental didChange path used by Neovim: after applying the
  -- edit, TypeScript completion for the project module still works on the
  -- updated buffer.
  vim.wait(300, function() return false end, 20)
  local _, after_edit_web = completion_at_needle(page_buf, 'const role = web.')
  assert_contains(after_edit_web, 'formatRole', 'TS completion failed after incremental didChange')
  summary.after_edit_ts = after_edit_web

  -- 7. One client on template buffers; gopls must not be attached.
  for _, bufnr in ipairs({ page_buf, probe_buf, gohtml_buf }) do
    local names = {}
    for _, c in ipairs(vim.lsp.get_clients({ bufnr = bufnr })) do
      table.insert(names, c.name)
      assert_true(c.name ~= 'gopls', 'gopls must not attach to template buffers')
    end
    assert_true(#names == 1, 'expected exactly one LSP client on buffer ' .. bufnr .. ', got ' .. table.concat(names, ','))
    assert_true(names[1] == 'gohtml_lsp', 'unexpected client name ' .. tostring(names[1]))
    summary.clients[tostring(bufnr)] = names
  end

  summary.filetypes = {
    gotmpl = vim.bo[page_buf].filetype,
    gohtml = vim.bo[gohtml_buf].filetype,
  }
  vim.fn.writefile({ vim.json.encode(summary) }, result_file)
  print('NEOVIM_TEST_OK ' .. vim.json.encode(summary))
  vim.cmd('qa!')
end

local ok, err = xpcall(main, debug.traceback)
if not ok then fail(err) end
