package engine

import (
	"go/types"
	"sort"
	"strings"

	"gohtml-lsp/gohelper/internal/protocol"
)

func enumerateMembers(t types.Type, site *Site, prefix string) []protocol.CompletionItem {
	seen := map[string]bool{}
	var items []protocol.CompletionItem

	base := t
	if ptr, ok := base.(*types.Pointer); ok {
		base = ptr.Elem()
	}
	if named, ok := base.(*types.Named); ok {
		base = named.Underlying()
	}
	if st, ok := base.(*types.Struct); ok {
		for i := 0; i < st.NumFields(); i++ {
			f := st.Field(i)
			if !f.Exported() || !strings.HasPrefix(f.Name(), prefix) || seen[f.Name()] {
				continue
			}
			seen[f.Name()] = true
			items = append(items, protocol.CompletionItem{
				Label:    f.Name(),
				Kind:     "field",
				Detail:   typeString(f.Type()),
				Location: objectLocation(f, site.Pkg, site.Fset),
			})
		}
	}

	methodSet := types.NewMethodSet(t)
	for i := 0; i < methodSet.Len(); i++ {
		sel := methodSet.At(i)
		fn, ok := sel.Obj().(*types.Func)
		if !ok || !fn.Exported() || !strings.HasPrefix(fn.Name(), prefix) || seen[fn.Name()] {
			continue
		}
		seen[fn.Name()] = true
		items = append(items, protocol.CompletionItem{
			Label:    fn.Name(),
			Kind:     "method",
			Detail:   typeString(fn.Type()),
			Location: objectLocation(fn, site.Pkg, site.Fset),
		})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Label < items[j].Label })
	return items
}
