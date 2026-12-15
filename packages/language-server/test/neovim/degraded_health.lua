-- Degraded-install health smoke test (no packaged helper; PATH sanitized).
local node = assert(vim.env.GOHTML_NODE, 'GOHTML_NODE missing')
local server_entry = assert(vim.env.GOHTML_SERVER_ENTRY, 'GOHTML_SERVER_ENTRY missing')
local project_dir = assert(vim.env.GOHTML_PROJECT_DIR, 'GOHTML_PROJECT_DIR missing')
local nvim_runtime = assert(vim.env.GOHTML_RUNTIME, 'GOHTML_RUNTIME missing')
local result_file = assert(vim.env.GOHTML_RESULT_FILE, 'GOHTML_RESULT_FILE missing')

vim.opt.runtimepath:prepend(nvim_runtime)
vim.cmd('filetype on')
require('gohtml').setup({ cmd = { node, server_entry, '--stdio' } })

local items = require('gohtml_lsp.health').run({ root_dir = project_dir })
local helper_warning = false
local packaged_warning = false
local errors = {}
for _, item in ipairs(items) do
  if item.level == 'error' then
    errors[#errors + 1] = tostring(item.msg)
  elseif item.level == 'warn' then
    if item.msg:find('Go helper not found', 1, true) then helper_warning = true end
    if item.msg:find('No packaged/optional platform helper', 1, true) then packaged_warning = true end
  end
end

vim.fn.writefile({ vim.json.encode({
  helperWarning = helper_warning,
  packagedWarning = packaged_warning,
  errors = errors,
}) }, result_file)
print('DEGRADED_HEALTH_OK')
vim.cmd('qa!')
