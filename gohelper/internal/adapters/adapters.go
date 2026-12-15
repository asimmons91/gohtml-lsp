// Package adapters contains syntax/type-aware discovery rules for the four
// V1 framework integrations: Hugo, Gin, Echo, and Fiber. It only inspects
// project files and Go metadata; it never executes project code or templates.
package adapters

import (
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const (
	Hugo  = "hugo"
	Gin   = "gin"
	Echo  = "echo"
	Fiber = "fiber"
)

// Settings mirrors the config-file adapter override settings.
type Settings struct {
	Disabled      bool
	TemplateRoots []string
	LayoutDirs    []string
	PartialDirs   []string
	DataType      string
}

// NamedAdapter returns the canonical adapter name for a Go import path.
func NamedAdapter(importPath string) string {
	switch {
	case importPath == "github.com/gin-gonic/gin" || strings.HasPrefix(importPath, "github.com/gin-gonic/gin/"):
		return Gin
	case importPath == "github.com/labstack/echo" || strings.HasPrefix(importPath, "github.com/labstack/echo/"):
		return Echo
	case importPath == "github.com/gofiber/fiber" || strings.HasPrefix(importPath, "github.com/gofiber/fiber/"):
		return Fiber
	case strings.Contains(importPath, "gohugoio/hugo"):
		return Hugo
	default:
		return ""
	}
}

// IsFrameworkImport reports whether a Go import belongs to an adapter.
func IsFrameworkImport(importPath string) bool {
	return NamedAdapter(importPath) != ""
}

// RenderArgs describes which positional arguments of a framework render method
// contain the template name and the execution data.
type RenderArgs struct {
	Adapter string
	NameArg int
	DataArg int
}

// MatchRenderCall recognizes the static render entry points for Gin, Echo, and
// Fiber. argCount is the number of call arguments.
func MatchRenderCall(importPath, typeName, method string, argCount int) (RenderArgs, bool) {
	adapter := NamedAdapter(importPath)
	switch adapter {
	case Gin:
		if typeName == "Context" && method == "HTML" && argCount >= 3 {
			return RenderArgs{Adapter: Gin, NameArg: 1, DataArg: 2}, true
		}
	case Echo:
		if typeName == "Context" && method == "Render" && argCount >= 3 {
			return RenderArgs{Adapter: Echo, NameArg: 1, DataArg: 2}, true
		}
		if typeName == "Renderer" && method == "Render" && argCount >= 3 {
			return RenderArgs{Adapter: Echo, NameArg: 1, DataArg: 2}, true
		}
	case Fiber:
		if typeName == "Ctx" && method == "Render" && argCount >= 2 {
			return RenderArgs{Adapter: Fiber, NameArg: 0, DataArg: 1}, true
		}
	}
	return RenderArgs{}, false
}

// LoaderMethod recognizes framework template loader calls that reveal template
// file paths/globs.
func LoaderMethod(importPath, typeName, method string) (kind string, ok bool) {
	adapter := NamedAdapter(importPath)
	switch adapter {
	case Gin:
		if typeName == "Engine" {
			switch method {
			case "LoadHTMLGlob":
				return "glob", true
			case "LoadHTMLFiles":
				return "files", true
			}
		}
	}
	return "", false
}

// Result is a filesystem-discovered adapter template set.
type Result struct {
	Adapter       string
	Files         []string
	TemplateRoots []string
	LayoutDirs    []string
	PartialDirs   []string
	Ambiguous     bool
	Reason        string
}

// DetectHugo maps Hugo's layouts/partials conventions into one shared template
// set. Hugo has no Go call site to type-check, so data types come from config.
func DetectHugo(root string, extensions []string, exclude []string, settings Settings) Result {
	res := Result{Adapter: Hugo}
	if settings.Disabled {
		return res
	}
	hugoMarker := false
	for _, name := range []string{"hugo.toml", "hugo.yaml", "hugo.yml", "hugo.json", "config.toml", "config.yaml", "config.yml", "config.json"} {
		if info, err := os.Stat(filepath.Join(root, name)); err == nil && !info.IsDir() {
			hugoMarker = true
			break
		}
	}
	layoutDirs := settings.LayoutDirs
	if len(layoutDirs) == 0 {
		layoutDirs = []string{"layouts", "themes"}
	}
	if len(settings.TemplateRoots) > 0 {
		layoutDirs = settings.TemplateRoots
	}
	existingLayouts := []string{}
	themeLayouts := []string{}
	for _, dir := range layoutDirs {
		abs := dir
		if !filepath.IsAbs(abs) {
			abs = filepath.Join(root, filepath.FromSlash(dir))
		}
		info, err := os.Stat(abs)
		if err != nil || !info.IsDir() {
			continue
		}
		if filepath.Base(abs) == "themes" {
			entries, _ := os.ReadDir(abs)
			for _, entry := range entries {
				if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
					continue
				}
				candidate := filepath.Join(abs, entry.Name(), "layouts")
				if st, err := os.Stat(candidate); err == nil && st.IsDir() {
					themeLayouts = append(themeLayouts, candidate)
				}
			}
			continue
		}
		existingLayouts = append(existingLayouts, abs)
	}
	if !hugoMarker && len(existingLayouts) == 0 && len(settings.TemplateRoots) == 0 {
		return res
	}
	if !hugoMarker && len(existingLayouts) == 0 {
		// Settings explicitly named roots: use them even without marker files.
		for _, dir := range settings.TemplateRoots {
			abs := dir
			if !filepath.IsAbs(abs) {
				abs = filepath.Join(root, filepath.FromSlash(dir))
			}
			if st, err := os.Stat(abs); err == nil && st.IsDir() {
				existingLayouts = append(existingLayouts, abs)
			}
		}
		if len(existingLayouts) == 0 {
			return res
		}
	}
	if len(existingLayouts) == 0 && len(themeLayouts) == 0 {
		// A hugo config alone without layouts/themes is not enough to activate
		// the Hugo adapter (avoids hijacking unrelated config.toml projects).
		return res
	}
	if len(themeLayouts) > 1 && len(existingLayouts) == 0 {
		res.Ambiguous = true
		res.Reason = "multiple Hugo theme layouts found; configure adapters.hugo.templateRoots"
		return res
	}
	// Hugo's project layouts take precedence over a single theme fallback.
	roots := append([]string{}, existingLayouts...)
	if len(themeLayouts) == 1 {
		roots = append(roots, themeLayouts[0])
	}
	res.TemplateRoots = roots
	partialDirs := settings.PartialDirs
	if len(partialDirs) == 0 {
		partialDirs = []string{"partials"}
	}
	for _, base := range roots {
		for _, dir := range partialDirs {
			rel := dir
			if filepath.IsAbs(rel) {
				// Absolute partial dirs are handled directly.
				abs := rel
				if st, err := os.Stat(abs); err == nil && st.IsDir() {
					res.PartialDirs = append(res.PartialDirs, abs)
				}
				continue
			}
			// layouts/partials or _partials; for theme layouts this is layouts/partials too.
			candidates := []string{filepath.Join(base, filepath.FromSlash(rel))}
			if rel == "partials" && filepath.Base(base) != "layouts" {
				candidates = append(candidates, filepath.Join(base, "layouts", "partials"))
			}
			for _, c := range candidates {
				if st, err := os.Stat(c); err == nil && st.IsDir() {
					res.PartialDirs = append(res.PartialDirs, c)
					break
				}
			}
		}
	}
	files := findFiles(roots, extensions, exclude)
	if len(files) == 0 {
		res.Ambiguous = true
		res.Reason = "Hugo adapter found no template files in layouts"
		return res
	}
	res.Files = files
	return res
}

// FindTemplateFiles returns files under the given absolute or root-relative dirs.
func FindTemplateFiles(root string, dirs []string, extensions []string, exclude []string) []string {
	var roots []string
	for _, dir := range dirs {
		abs := dir
		if !filepath.IsAbs(abs) {
			abs = filepath.Join(root, filepath.FromSlash(dir))
		}
		if st, err := os.Stat(abs); err == nil && st.IsDir() {
			roots = append(roots, abs)
		}
	}
	return findFiles(roots, extensions, exclude)
}

func findFiles(roots, extensions, exclude []string) []string {
	seen := map[string]bool{}
	var files []string
	exts := make([]string, 0, len(extensions))
	for _, ext := range extensions {
		exts = append(exts, strings.ToLower(ext))
	}
	for _, base := range roots {
		_ = filepath.WalkDir(base, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() {
				name := d.Name()
				if p != base && (strings.HasPrefix(name, ".") || name == "node_modules" || name == "vendor") {
					return filepath.SkipDir
				}
				return nil
			}
			lower := strings.ToLower(d.Name())
			matched := false
			for _, ext := range exts {
				if strings.HasSuffix(lower, ext) {
					matched = true
					break
				}
			}
			if !matched {
				return nil
			}
			abs, err := filepath.Abs(p)
			if err != nil {
				abs = p
			}
			abs = filepath.Clean(abs)
			if !seen[abs] {
				seen[abs] = true
				files = append(files, abs)
			}
			return nil
		})
	}
	sort.Strings(files)
	return files
}

// DefaultTemplateDirs are conventional template roots for Go web frameworks.
func DefaultTemplateDirs() []string {
	return []string{"templates", "views"}
}
