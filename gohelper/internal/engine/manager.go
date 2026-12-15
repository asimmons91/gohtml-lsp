package engine

import (
	"context"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"gohtml-lsp/gohelper/internal/protocol"
)

type NotifyFunc func(method string, params any)

type workspace struct {
	Root              string
	Config            WorkspaceConfig
	State             string // indexing | ready | error
	Error             string
	CandidatePackages int
	IndexedPackages   int
	Index             *Index
	generation        uint64
	started           bool
	cancel            context.CancelFunc
}

// Manager owns workspaces and their background indexing state.
type Manager struct {
	mu         sync.Mutex
	workspaces map[string]*workspace
	notify     NotifyFunc
	nextGen    uint64
}

func NewManager(notify NotifyFunc) *Manager {
	return &Manager{workspaces: map[string]*workspace{}, notify: notify}
}

func (m *Manager) emitIndexed(ws *workspace) {
	if m.notify == nil {
		return
	}
	m.notify(protocol.NotificationProjectIndexed, protocol.ProjectIndexedNotification{
		RootUri:           fileURI(ws.Root),
		State:             ws.State,
		CandidatePackages: ws.CandidatePackages,
		IndexedPackages:   ws.IndexedPackages,
		Error:             ws.Error,
	})
}

// Configure replaces the workspace rooted at rootUri and starts background indexing.
func (m *Manager) Configure(rootUri string, settings protocol.ProjectSettings) protocol.ConfigureResult {
	root, err := filePathFromURI(rootUri)
	if err != nil || root == "" {
		root = rootUri
	}
	root = filepath.Clean(root)
	cfg := configFromSettings(settings)
	m.mu.Lock()
	if old, ok := m.workspaces[root]; ok && old.cancel != nil {
		old.cancel()
	}
	m.nextGen++
	gen := m.nextGen
	ctx, cancel := context.WithCancel(context.Background())
	ws := &workspace{Root: root, Config: cfg, State: "indexing", started: true, generation: gen, cancel: cancel}
	m.workspaces[root] = ws
	m.mu.Unlock()
	go m.indexWorkspace(ctx, ws, gen)
	return protocol.ConfigureResult{Ok: true}
}

func (m *Manager) indexWorkspace(ctx context.Context, ws *workspace, gen uint64) {
	start := time.Now()
	idx, err := buildIndexContext(ctx, ws.Root, ws.Config)
	m.mu.Lock()
	defer m.mu.Unlock()
	current, ok := m.workspaces[ws.Root]
	if !ok || current != ws || ws.generation != gen || ctx.Err() != nil {
		return
	}
	if err != nil {
		ws.State = "error"
		ws.Error = err.Error()
		ws.Index = idx
	} else {
		ws.State = "ready"
		ws.Error = ""
		ws.Index = idx
	}
	if idx != nil {
		ws.CandidatePackages = len(idx.CandidateDirs)
		ws.IndexedPackages = idx.PackagesLoaded
		if len(idx.LoadErrors) > 0 && ws.Error == "" {
			ws.Error = strings.Join(idx.LoadErrors, "; ")
		}
	}
	log.Printf("workspace index root=%s state=%s candidates=%d indexed=%d took=%s", ws.Root, ws.State, ws.CandidatePackages, ws.IndexedPackages, time.Since(start).Round(time.Millisecond))
	m.emitIndexed(ws)
}

func (m *Manager) findWorkspaceLocked(filePath string) *workspace {
	filePath = filepath.Clean(filePath)
	var best *workspace
	for root, ws := range m.workspaces {
		if filePath == root || strings.HasPrefix(filePath, root+string(filepath.Separator)) {
			if best == nil || len(root) > len(best.Root) {
				best = ws
			}
		}
	}
	return best
}

func nearestModuleRoot(dir string) string {
	start := filepath.Clean(dir)
	for {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return start
		}
		dir = parent
	}
}

func (m *Manager) workspaceForFile(filePath string) *workspace {
	m.mu.Lock()
	ws := m.findWorkspaceLocked(filePath)
	if ws != nil {
		if !ws.started {
			ws.started = true
			m.nextGen++
			ws.generation = m.nextGen
			ws.State = "indexing"
			if ws.cancel != nil {
				ws.cancel()
			}
			ctx, cancel := context.WithCancel(context.Background())
			ws.cancel = cancel
			gen := ws.generation
			go m.indexWorkspace(ctx, ws, gen)
		}
		m.mu.Unlock()
		return ws
	}
	root := nearestModuleRoot(filepath.Dir(filePath))
	cfg := configFromSettings(protocol.ProjectSettings{})
	m.nextGen++
	gen := m.nextGen
	ctx, cancel := context.WithCancel(context.Background())
	ws = &workspace{Root: root, Config: cfg, State: "indexing", started: true, generation: gen, cancel: cancel}
	m.workspaces[root] = ws
	m.mu.Unlock()
	go m.indexWorkspace(ctx, ws, gen)
	return ws
}

type workspaceView struct {
	Root   string
	State  string
	Error  string
	Index  *Index
	Config WorkspaceConfig
}

func (m *Manager) viewForFile(uri string) (*workspaceView, string) {
	filePath, err := filePathFromURI(uri)
	if err != nil {
		return nil, "invalid file URI"
	}
	ws := m.workspaceForFile(filePath)
	m.mu.Lock()
	defer m.mu.Unlock()
	return &workspaceView{Root: ws.Root, State: ws.State, Error: ws.Error, Index: ws.Index, Config: ws.Config}, filepath.Clean(filePath)
}

func (m *Manager) Status(rootUri string) protocol.ProjectStatusResult {
	root, err := filePathFromURI(rootUri)
	if err != nil {
		root = rootUri
	}
	root = filepath.Clean(root)
	m.mu.Lock()
	defer m.mu.Unlock()
	ws, ok := m.workspaces[root]
	if !ok {
		// A status request alone should not start indexing.
		return protocol.ProjectStatusResult{State: "unloaded", RootUri: fileURI(root)}
	}
	var adapterStatus map[string]string
	if ws.Index != nil && len(ws.Index.AdapterStatus) > 0 {
		adapterStatus = map[string]string{}
		for k, v := range ws.Index.AdapterStatus {
			adapterStatus[k] = v
		}
	}
	return protocol.ProjectStatusResult{
		State:             ws.State,
		RootUri:           fileURI(ws.Root),
		CandidatePackages: ws.CandidatePackages,
		IndexedPackages:   ws.IndexedPackages,
		Error:             ws.Error,
		AdapterStatus:     adapterStatus,
	}
}
