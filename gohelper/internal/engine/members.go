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

	var collectFields func(typ types.Type, depth int)
	collectFields = func(typ types.Type, depth int) {
		if typ == nil || depth > 8 {
			return
		}
		base := typ
		for {
			if ptr, ok := base.(*types.Pointer); ok {
				base = ptr.Elem()
				continue
			}
			if named, ok := base.(*types.Named); ok {
				base = named.Underlying()
				continue
			}
			if alias, ok := base.(*types.Alias); ok {
				base = types.Unalias(alias)
				continue
			}
			break
		}
		st, ok := base.(*types.Struct)
		if !ok {
			return
		}
		// Direct exported fields take precedence over promoted fields.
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
		for i := 0; i < st.NumFields(); i++ {
			f := st.Field(i)
			if !f.Anonymous() || f.Type() == nil {
				continue
			}
			// Collect promoted exported fields from embedded structs/pointers.
			embedded := f.Type()
			collectFields(embedded, depth+1)
		}
	}
	collectFields(t, 0)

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

func enumerateMembersInTypeSet(ts typeSet, site *Site, prefix string) []protocol.CompletionItem {
	if ts.empty() || site == nil {
		return nil
	}
	if len(ts.types) == 1 {
		return enumerateMembers(ts.types[0], site, prefix)
	}
	perType := make([]map[string]protocol.CompletionItem, 0, len(ts.types))
	var order []string
	for _, t := range ts.types {
		members := enumerateMembers(t, site, "")
		m := make(map[string]protocol.CompletionItem, len(members))
		for _, item := range members {
			m[item.Label] = item
			if len(perType) == 0 {
				order = append(order, item.Label)
			}
		}
		perType = append(perType, m)
	}
	var items []protocol.CompletionItem
	for _, label := range order {
		if prefix != "" && !strings.HasPrefix(label, prefix) {
			continue
		}
		common := true
		for _, m := range perType {
			if _, ok := m[label]; !ok {
				common = false
				break
			}
		}
		if common && len(perType) > 0 {
			item := perType[0][label]
			details := []string{}
			seenDetail := map[string]bool{}
			for _, m := range perType {
				detail := m[label].Detail
				if detail != "" && !seenDetail[detail] {
					seenDetail[detail] = true
					details = append(details, detail)
				}
			}
			if len(details) > 1 {
				sort.Strings(details)
				item.Detail = strings.Join(details, " | ")
			}
			items = append(items, item)
		}
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Label < items[j].Label })
	return items
}

func isDynamicTypeSet(ts typeSet) bool {
	if ts.empty() {
		return true
	}
	for _, t := range ts.types {
		if !isDynamicType(t) {
			return false
		}
	}
	return true
}
