package engine

import (
	"go/types"
	"path/filepath"
	"sort"
	"strings"

	"gohtml-lsp/gohelper/internal/scan"
)

// typeSet is the conservative set of possible Go types at a template point.
// An empty set means unknown/unresolved.
type typeSet struct {
	types []types.Type
}

func typeSetOf(ts ...types.Type) typeSet {
	var out typeSet
	for _, t := range ts {
		out = out.add(t)
	}
	return out
}

func (s typeSet) empty() bool {
	return len(s.types) == 0
}

func (s typeSet) add(t types.Type) typeSet {
	if t == nil {
		return s
	}
	for _, existing := range s.types {
		if types.Identical(existing, t) || types.TypeString(existing, nil) == types.TypeString(t, nil) {
			return s
		}
	}
	out := typeSet{types: append([]types.Type(nil), s.types...)}
	out.types = append(out.types, t)
	return out
}

func (s typeSet) union(other typeSet) typeSet {
	out := s
	for _, t := range other.types {
		out = out.add(t)
	}
	return out
}

func (s typeSet) key() string {
	if s.empty() {
		return ""
	}
	parts := make([]string, 0, len(s.types))
	for _, t := range s.types {
		parts = append(parts, types.TypeString(t, nil))
	}
	sort.Strings(parts)
	return strings.Join(parts, "|")
}

func typeSetString(s typeSet) string {
	if s.empty() {
		return ""
	}
	parts := make([]string, 0, len(s.types))
	seen := map[string]bool{}
	for _, t := range s.types {
		text := typeString(t)
		if text != "" && !seen[text] {
			seen[text] = true
			parts = append(parts, text)
		}
	}
	sort.Strings(parts)
	return strings.Join(parts, " | ")
}

type flowEnv struct {
	rootDot  typeSet
	dot      typeSet
	vars     map[string]typeSet
	shadowed map[string]bool
}

func newFlowEnv(dot typeSet) flowEnv {
	return flowEnv{rootDot: dot, dot: dot, vars: map[string]typeSet{}, shadowed: map[string]bool{}}
}

func (e flowEnv) clone() flowEnv {
	vars := make(map[string]typeSet, len(e.vars))
	for k, v := range e.vars {
		vars[k] = v
	}
	shadowed := make(map[string]bool, len(e.shadowed))
	for k, v := range e.shadowed {
		shadowed[k] = v
	}
	return flowEnv{rootDot: e.rootDot, dot: e.dot, vars: vars, shadowed: shadowed}
}

func mergeFlowEnvs(entry flowEnv, branches ...flowEnv) flowEnv {
	out := entry.clone()
	out.rootDot = entry.rootDot
	out.dot = entry.dot
	for name, entryType := range entry.vars {
		merged := entryType
		for _, branch := range branches {
			if branch.shadowed[name] {
				// A short declaration (:=) inside the branch shadows the outer
				// variable and must not change its post-branch type.
				continue
			}
			if branchType, ok := branch.vars[name]; ok {
				merged = merged.union(branchType)
			}
		}
		out.vars[name] = merged
	}
	out.shadowed = map[string]bool{}
	for k, v := range entry.shadowed {
		out.shadowed[k] = v
	}
	return out
}

type defKey struct {
	file   string
	action int
}

type flowDefInfo struct {
	key  defKey
	file string
	def  *TemplateDefinition
	tf   *TemplateFile
}

type setFlow struct {
	actionEnvs map[string]map[int]flowEnv
}

func (f *setFlow) envFor(file string, actionIndex int) (flowEnv, bool) {
	if f == nil {
		return flowEnv{}, false
	}
	envs := f.actionEnvs[filepath.Clean(file)]
	if envs == nil {
		return flowEnv{}, false
	}
	env, ok := envs[actionIndex]
	return env, ok
}

type flowBounds struct {
	end     int
	elseIdx int
}

type flowAnalyzer struct {
	text    string
	actions []scan.Action
	graph   *TemplateGraph
	byName  map[string][]*flowDefInfo
	calls   map[defKey]typeSet
	called  map[defKey]bool
	envs    map[int]flowEnv
	bounds  map[int]flowBounds
}

func (a *flowAnalyzer) analyzeRange(start, end int, env flowEnv) flowEnv {
	if start < 0 {
		start = 0
	}
	if end > len(a.actions) {
		end = len(a.actions)
	}
	for i := start; i < end; {
		action := a.actions[i]
		tokens := tokenizeAction(a.text, action.ContentStartByte, action.ContentEndByte)
		if action.Kind == "block" {
			switch action.Keyword {
			case "if", "with", "range":
				bounds, ok := a.bounds[i]
				if !ok {
					a.envs[i] = env.clone()
					i++
					continue
				}
				head := stripLeadingKeyword(tokens, action.Keyword)
				assignIdx, op := findTopLevelAssignToken(head)
				declNames := []string(nil)
				rhs := head
				if assignIdx >= 0 {
					declNames = collectDeclVars(head[:assignIdx])
					rhs = head[assignIdx+1:]
				}
				pipelineType := a.evalTokens(rhs, env)
				envDecl := env.clone()
				if assignIdx >= 0 {
					for _, name := range declNames {
						if op == ":=" {
							if _, existed := envDecl.vars[name]; existed {
								envDecl.shadowed[name] = true
							}
							envDecl.vars[name] = pipelineType
						} else if _, exists := envDecl.vars[name]; exists {
							envDecl.vars[name] = pipelineType
						}
					}
				}

				var keyType, elemType typeSet
				if action.Keyword == "range" {
					keyType, elemType = rangeElementTypes(pipelineType)
					for idx, name := range declNames {
						if len(declNames) == 1 {
							envDecl.vars[name] = elemType
						} else if idx == 0 {
							envDecl.vars[name] = keyType
						} else if idx == 1 {
							envDecl.vars[name] = elemType
						}
					}
				}

				actionEnv := envDecl.clone()
				actionEnv.dot = env.dot
				a.envs[i] = actionEnv

				thenEnv := envDecl.clone()
				if action.Keyword == "with" {
					thenEnv.dot = pipelineType
				} else if action.Keyword == "range" {
					thenEnv.dot = elemType
				}
				thenEnd := bounds.end
				hasElse := bounds.elseIdx > i && bounds.elseIdx < bounds.end
				if hasElse {
					thenEnd = bounds.elseIdx
				}
				thenAfter := a.analyzeRange(i+1, thenEnd, thenEnv)
				branches := []flowEnv{thenAfter}
				if hasElse {
					elseBase := envDecl.clone()
					if action.Keyword != "if" {
						elseBase.dot = env.dot
					}
					// Handle {{else if ...}} and {{else with ...}} conditions.
					elseAction := a.actions[bounds.elseIdx]
					elseTokens := tokenizeAction(a.text, elseAction.ContentStartByte, elseAction.ContentEndByte)
					if elseAction.Kind == "block" && elseAction.Keyword == "else" && len(elseTokens) >= 2 && elseTokens[0].kind == "ident" && elseTokens[0].text == "else" && elseTokens[1].kind == "ident" {
						nestedKw := elseTokens[1].text
						if nestedKw == "if" || nestedKw == "with" {
							head := elseTokens[2:]
							nAssign, nOp := findTopLevelAssignToken(head)
							nDecl := []string(nil)
							nRhs := head
							if nAssign >= 0 {
								nDecl = collectDeclVars(head[:nAssign])
								nRhs = head[nAssign+1:]
							}
							nType := a.evalTokens(nRhs, elseBase)
							for _, name := range nDecl {
								if nOp == ":=" {
									if _, existed := elseBase.vars[name]; existed {
										elseBase.shadowed[name] = true
									}
									elseBase.vars[name] = nType
								} else if _, exists := elseBase.vars[name]; exists {
									elseBase.vars[name] = nType
								}
							}
							if nestedKw == "with" {
								elseBase.dot = nType
							}
						}
					}
					elseActionEnv := elseBase.clone()
					a.envs[bounds.elseIdx] = elseActionEnv
					elseAfter := a.analyzeRange(bounds.elseIdx+1, bounds.end, elseBase)
					branches = append(branches, elseAfter)
				}
				env = mergeFlowEnvs(env, branches...)
				i = bounds.end + 1
				continue
			case "define", "block":
				if action.Keyword == "block" {
					head := stripLeadingKeyword(tokens, "block")
					name, dataTokens := templateCallArgs(head)
					if name != "" {
						a.recordCall(name, a.evalTokens(dataTokens, env))
					}
				}
				a.envs[i] = env.clone()
				if bounds, ok := a.bounds[i]; ok {
					i = bounds.end + 1
				} else {
					i++
				}
				continue
			case "template":
				head := stripLeadingKeyword(tokens, "template")
				name, dataTokens := templateCallArgs(head)
				if name != "" {
					a.recordCall(name, a.evalTokens(dataTokens, env))
				}
				a.envs[i] = env.clone()
				i++
				continue
			default:
				a.envs[i] = env.clone()
				i++
				continue
			}
		}

		if action.Kind == "expression" {
			assignIdx, op := findTopLevelAssignToken(tokens)
			if assignIdx >= 0 {
				declNames := collectDeclVars(tokens[:assignIdx])
				pipelineType := a.evalTokens(tokens[assignIdx+1:], env)
				for _, name := range declNames {
					if op == ":=" {
						if _, existed := env.vars[name]; existed {
							env.shadowed[name] = true
						}
						env.vars[name] = pipelineType
					} else if _, exists := env.vars[name]; exists {
						env.vars[name] = pipelineType
					}
				}
			} else {
				_ = a.evalTokens(tokens, env)
			}
		}
		a.envs[i] = env.clone()
		i++
	}
	return env
}

func (a *flowAnalyzer) recordCall(name string, data typeSet) {
	for _, target := range a.byName[name] {
		a.called[target.key] = true
		if !data.empty() {
			a.calls[target.key] = a.calls[target.key].union(data)
		}
	}
}

func (a *flowAnalyzer) computeBounds() map[int]flowBounds {
	type stackFrame struct {
		start   int
		keyword string
		elseIdx int
	}
	bounds := map[int]flowBounds{}
	var stack []*stackFrame
	for i, action := range a.actions {
		if action.Kind != "block" {
			continue
		}
		switch action.Keyword {
		case "if", "range", "with", "define", "block":
			stack = append(stack, &stackFrame{start: i, keyword: action.Keyword, elseIdx: -1})
		case "else":
			if len(stack) > 0 {
				top := stack[len(stack)-1]
				if (top.keyword == "if" || top.keyword == "range" || top.keyword == "with") && top.elseIdx < 0 {
					top.elseIdx = i
				}
			}
		case "end":
			if len(stack) > 0 {
				top := stack[len(stack)-1]
				stack = stack[:len(stack)-1]
				bounds[top.start] = flowBounds{end: i, elseIdx: top.elseIdx}
			}
		}
	}
	for _, top := range stack {
		bounds[top.start] = flowBounds{end: len(a.actions) - 1, elseIdx: top.elseIdx}
	}
	return bounds
}

func rootTypesForFile(index *Index, file string) typeSet {
	if index == nil {
		return typeSet{}
	}
	var concrete, dynamic typeSet
	hasConfig := false
	for _, site := range index.SitesByFile[filepath.Clean(file)] {
		if site != nil && site.FromConfig && site.RootType != nil && site.TargetTemplate == "" {
			hasConfig = true
			break
		}
	}
	for _, site := range index.SitesByFile[filepath.Clean(file)] {
		if site == nil || site.RootType == nil || site.TargetTemplate != "" {
			continue
		}
		if hasConfig && !site.FromConfig {
			continue
		}
		if isDynamicType(site.RootType) {
			dynamic = dynamic.add(site.RootType)
		} else {
			concrete = concrete.add(site.RootType)
		}
	}
	if !concrete.empty() {
		return concrete
	}
	return dynamic
}

func analyzeGraphFlow(index *Index, graph *TemplateGraph) *setFlow {
	flow := &setFlow{actionEnvs: map[string]map[int]flowEnv{}}
	if graph == nil {
		return flow
	}
	var defs []*flowDefInfo
	byName := map[string][]*flowDefInfo{}
	rootTypes := map[string]typeSet{}
	for path, tf := range graph.Files {
		file := filepath.Clean(path)
		rootTypes[file] = rootTypesForFile(index, file)
		for _, def := range tf.Definitions {
			info := &flowDefInfo{
				key:  defKey{file: file, action: def.StartAction},
				file: file,
				def:  def,
				tf:   tf,
			}
			defs = append(defs, info)
			byName[def.Name] = append(byName[def.Name], info)
		}
	}
	sort.Slice(defs, func(i, j int) bool {
		if defs[i].file != defs[j].file {
			return defs[i].file < defs[j].file
		}
		return defs[i].key.action < defs[j].key.action
	})

	incoming := map[defKey]typeSet{}
	called := map[defKey]bool{}
	for _, info := range defs {
		if info.def.IsFileRoot {
			incoming[info.key] = rootTypes[info.file]
		}
	}
	// Named execution sites (ExecuteTemplate and framework render calls) seed
	// only the named definition instead of every file root in the set.
	if graph.Set != nil {
		for _, site := range graph.Set.Sites {
			if site == nil || site.TargetTemplate == "" {
				continue
			}
			matched := false
			for name, targets := range byName {
				if !templateTargetMatches(site.TargetTemplate, name, targets) {
					continue
				}
				for _, target := range targets {
					called[target.key] = true
					if site.RootType != nil {
						incoming[target.key] = incoming[target.key].add(site.RootType)
					}
				}
				matched = true
			}
			_ = matched
		}
	}

	for round := 0; round < 8; round++ {
		nextIncoming := map[defKey]typeSet{}
		for key, ts := range incoming {
			nextIncoming[key] = ts
		}
		nextCalled := map[defKey]bool{}
		for key, value := range called {
			nextCalled[key] = value
		}
		passEnvs := map[string]map[int]flowEnv{}

		for _, info := range defs {
			dot := incoming[info.key]
			if dot.empty() && !info.def.IsFileRoot && !called[info.key] {
				dot = rootTypes[info.file]
			}
			rootDot := dot
			if info.def.IsFileRoot {
				rootDot = rootTypes[info.file]
			}
			env := newFlowEnv(dot)
			env.rootDot = rootDot
			analyzer := &flowAnalyzer{
				text:    info.tf.Text,
				actions: info.tf.Actions,
				graph:   graph,
				byName:  byName,
				calls:   map[defKey]typeSet{},
				called:  map[defKey]bool{},
				envs:    map[int]flowEnv{},
			}
			analyzer.bounds = analyzer.computeBounds()
			if info.def.IsFileRoot {
				analyzer.analyzeRange(0, len(info.tf.Actions), env)
			} else {
				start := info.def.StartAction + 1
				end := info.def.EndAction
				if end > len(info.tf.Actions) {
					end = len(info.tf.Actions)
				}
				if start < 0 {
					start = 0
				}
				if start < end {
					analyzer.analyzeRange(start, end, env)
				}
			}
			if passEnvs[info.file] == nil {
				passEnvs[info.file] = map[int]flowEnv{}
			}
			for idx, env := range analyzer.envs {
				passEnvs[info.file][idx] = env
			}
			for target, data := range analyzer.calls {
				nextIncoming[target] = nextIncoming[target].union(data)
			}
			for target, value := range analyzer.called {
				if value {
					nextCalled[target] = true
				}
			}
		}

		changed := false
		for key, ts := range nextIncoming {
			if ts.key() != incoming[key].key() {
				changed = true
				break
			}
		}
		for key, value := range nextCalled {
			if value != called[key] {
				changed = true
				break
			}
		}
		incoming = nextIncoming
		called = nextCalled
		flow.actionEnvs = passEnvs
		if !changed {
			break
		}
	}
	return flow
}

func templateTargetMatches(target, name string, defs []*flowDefInfo) bool {
	if target == name {
		return true
	}
	for _, def := range defs {
		if def == nil || def.def == nil {
			continue
		}
		base := filepath.Base(def.def.File)
		if target == base || target == strings.TrimSuffix(base, filepath.Ext(base)) {
			return true
		}
	}
	return false
}

func stripLeadingKeyword(tokens []actionToken, keyword string) []actionToken {
	if len(tokens) > 0 && tokens[0].kind == "ident" && tokens[0].text == keyword {
		return tokens[1:]
	}
	return tokens
}

func templateCallArgs(tokens []actionToken) (string, []actionToken) {
	if len(tokens) == 0 || tokens[0].kind != "string" {
		return "", nil
	}
	name := tokens[0].value
	if name == "" {
		name = tokens[0].text
		if len(name) >= 2 {
			name = strings.Trim(name, "\"'`")
		}
	}
	if len(tokens) <= 1 {
		return name, nil
	}
	return name, tokens[1:]
}

func findTopLevelAssignToken(tokens []actionToken) (int, string) {
	depth := 0
	for i, tok := range tokens {
		if tok.kind != "op" {
			continue
		}
		switch tok.text {
		case "(":
			depth++
		case ")":
			if depth > 0 {
				depth--
			}
		case ":=", "=":
			if depth == 0 {
				return i, tok.text
			}
		}
	}
	return -1, ""
}

func collectDeclVars(tokens []actionToken) []string {
	var out []string
	for _, tok := range tokens {
		if tok.kind == "variable" {
			out = append(out, tok.text)
		}
	}
	return out
}

func (a *flowAnalyzer) evalTokens(tokens []actionToken, env flowEnv) typeSet {
	if len(tokens) == 0 {
		return typeSet{}
	}
	var last typeSet
	start := 0
	depth := 0
	for i := 0; i <= len(tokens); i++ {
		isPipe := i < len(tokens) && tokens[i].kind == "op" && tokens[i].text == "|" && depth == 0
		if i == len(tokens) || isPipe {
			last = a.evalCommand(tokens[start:i], env)
			start = i + 1
			continue
		}
		if tokens[i].kind == "op" {
			switch tokens[i].text {
			case "(":
				depth++
			case ")":
				if depth > 0 {
					depth--
				}
			}
		}
	}
	return last
}

func (a *flowAnalyzer) evalCommand(tokens []actionToken, env flowEnv) typeSet {
	if len(tokens) == 0 {
		return typeSet{}
	}
	if tokens[0].kind == "op" && tokens[0].text == "(" {
		depth := 0
		closeIdx := -1
		for i, tok := range tokens {
			if tok.kind == "op" && tok.text == "(" {
				depth++
			} else if tok.kind == "op" && tok.text == ")" {
				depth--
				if depth == 0 {
					closeIdx = i
					break
				}
			}
		}
		if closeIdx == len(tokens)-1 && closeIdx > 0 {
			return a.evalTokens(tokens[1:closeIdx], env)
		}
		if closeIdx > 0 {
			base := a.evalTokens(tokens[1:closeIdx], env)
			names := chainNamesAfter(tokens, closeIdx+1)
			return resolveTypeSetChain(base, names)
		}
		return typeSet{}
	}

	first := tokens[0]
	switch first.kind {
	case "dot":
		names := chainNamesAfter(tokens, 1)
		return resolveTypeSetChain(env.dot, names)
	case "variable":
		base := env.rootDot
		if first.text != "$" {
			base = env.vars[first.text]
		}
		names := chainNamesAfter(tokens, 1)
		return resolveTypeSetChain(base, names)
	case "string":
		return typeSetOf(types.Typ[types.String])
	case "number":
		return typeSetOf(types.Typ[types.Int])
	case "ident":
		switch first.text {
		case "true", "false":
			return typeSetOf(types.Typ[types.Bool])
		case "nil":
			return typeSet{}
		}
		if a.graph != nil && a.graph.Set != nil {
			if fn, ok := a.graph.Set.Funcs[first.text]; ok && fn != nil {
				return functionResultType(fn.Sig)
			}
		}
		switch first.text {
		case "not", "eq", "ne", "lt", "le", "gt", "ge":
			return typeSetOf(types.Typ[types.Bool])
		case "len":
			return typeSetOf(types.Typ[types.Int])
		case "print", "printf", "println", "html", "js", "urlquery":
			return typeSetOf(types.Typ[types.String])
		case "index", "slice", "call", "and", "or":
			return typeSet{}
		}
	}
	return typeSet{}
}

func chainNamesAfter(tokens []actionToken, start int) []string {
	var names []string
	i := start
	if i < len(tokens) && tokens[i].kind == "ident" {
		names = append(names, tokens[i].text)
		i++
	}
	for i+1 < len(tokens) && tokens[i].kind == "dot" && tokens[i+1].kind == "ident" {
		names = append(names, tokens[i+1].text)
		i += 2
	}
	return names
}

func resolveTypeSetChain(base typeSet, names []string) typeSet {
	if base.empty() {
		return typeSet{}
	}
	current := base
	for _, name := range names {
		next := typeSet{}
		for _, t := range current.types {
			obj, ok := lookupMember(t, name)
			if !ok {
				return typeSet{}
			}
			after := typeAfterMember(obj)
			if after == nil {
				return typeSet{}
			}
			next = next.add(after)
		}
		if next.empty() {
			return typeSet{}
		}
		current = next
	}
	return current
}

func functionResultType(sig *types.Signature) typeSet {
	if sig == nil {
		return typeSet{}
	}
	results := sig.Results()
	if results.Len() == 1 {
		return typeSetOf(results.At(0).Type())
	}
	if results.Len() == 2 && isErrorType(results.At(1).Type()) {
		return typeSetOf(results.At(0).Type())
	}
	return typeSet{}
}

func underlyingForRange(t types.Type) types.Type {
	for {
		switch u := t.(type) {
		case *types.Pointer:
			t = u.Elem()
		case *types.Named:
			t = u.Underlying()
		case *types.Alias:
			t = types.Unalias(t)
		default:
			return t
		}
	}
}

func rangeElementTypes(ts typeSet) (keyType typeSet, elemType typeSet) {
	if ts.empty() {
		return typeSet{}, typeSet{}
	}
	for _, t := range ts.types {
		base := underlyingForRange(t)
		switch u := base.(type) {
		case *types.Slice:
			keyType = keyType.add(types.Typ[types.Int])
			elemType = elemType.add(u.Elem())
		case *types.Array:
			keyType = keyType.add(types.Typ[types.Int])
			elemType = elemType.add(u.Elem())
		case *types.Map:
			keyType = keyType.add(u.Key())
			elemType = elemType.add(u.Elem())
		case *types.Chan:
			elemType = elemType.add(u.Elem())
		case *types.Basic:
			if u.Kind() == types.String {
				keyType = keyType.add(types.Typ[types.Int])
				elemType = elemType.add(types.Typ[types.Rune])
			} else {
				return typeSet{}, typeSet{}
			}
		default:
			return typeSet{}, typeSet{}
		}
	}
	return keyType, elemType
}

func lookupMemberInTypeSet(ts typeSet, name string) (types.Object, bool) {
	if ts.empty() {
		return nil, false
	}
	var first types.Object
	for _, t := range ts.types {
		obj, ok := lookupMember(t, name)
		if !ok {
			return nil, false
		}
		if first == nil {
			first = obj
		}
	}
	return first, first != nil
}

func typeAfterMemberInTypeSet(ts typeSet, name string) typeSet {
	if ts.empty() {
		return typeSet{}
	}
	var out typeSet
	for _, t := range ts.types {
		obj, ok := lookupMember(t, name)
		if !ok {
			return typeSet{}
		}
		after := typeAfterMember(obj)
		if after == nil {
			return typeSet{}
		}
		out = out.add(after)
	}
	return out
}

func memberObjectsInTypeSet(ts typeSet, names []string) ([]types.Object, typeSet, bool) {
	current := ts
	var lastObjects []types.Object
	for _, name := range names {
		if current.empty() {
			return nil, typeSet{}, false
		}
		next := typeSet{}
		var objects []types.Object
		for _, t := range current.types {
			obj, ok := lookupMember(t, name)
			if !ok {
				return nil, typeSet{}, false
			}
			after := typeAfterMember(obj)
			if after == nil {
				return nil, typeSet{}, false
			}
			objects = append(objects, obj)
			next = next.add(after)
		}
		if next.empty() {
			return nil, typeSet{}, false
		}
		lastObjects = objects
		current = next
	}
	return lastObjects, current, true
}
