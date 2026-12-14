package project

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gohtml-lsp/spike/phase0/gohelper/internal/position"
)

func seamFixtureDir(t *testing.T) string {
	t.Helper()
	dir, err := filepath.Abs("../../../fixtures/seam")
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestCallSiteDiscoveryAndDotCompletion(t *testing.T) {
	dir := seamFixtureDir(t)
	file := filepath.Join(dir, "page.gotmpl")
	textBytes, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	text := string(textBytes)
	idx := position.NewIndex(text)
	// Cursor after ".User." in "{{.User.}}" on the page.gotmpl fixture.
	off := strings.Index(text, ".User.}}") + len(".User.")
	pos := idx.PositionAt(off)

	cache := NewCache()
	res := cache.Complete("file://"+file, text, pos)
	if res.Status != "ok" {
		t.Fatalf("status = %q reason=%q", res.Status, res.Reason)
	}
	labels := map[string]bool{}
	for _, item := range res.Items {
		labels[item.Label] = true
		if item.Kind != "field" {
			t.Errorf("item %s kind = %q, want field", item.Label, item.Kind)
		}
	}
	for _, want := range []string{"Name", "Email", "Role"} {
		if !labels[want] {
			t.Errorf("missing completion %q in %+v", want, res.Items)
		}
	}
	if !strings.Contains(res.DotType, "User") {
		t.Errorf("dotType = %q, want User", res.DotType)
	}
	if res.Replacement == nil {
		t.Fatal("expected replacement range")
	}

	// The .gohtml file is discovered through its own execution site.
	gohtml := filepath.Join(dir, "page.gohtml")
	gohtmlText, err := os.ReadFile(gohtml)
	if err != nil {
		t.Fatal(err)
	}
	gi := position.NewIndex(string(gohtmlText))
	goff := strings.Index(string(gohtmlText), ".User.}}") + len(".User.")
	gres := cache.Complete("file://"+gohtml, string(gohtmlText), gi.PositionAt(goff))
	if gres.Status != "ok" {
		t.Fatalf(".gohtml completion status = %q reason=%q", gres.Status, gres.Reason)
	}
	found := false
	for _, item := range gres.Items {
		if item.Label == "Email" {
			found = true
		}
	}
	if !found {
		t.Fatalf(".gohtml completion missing Email: %+v", gres.Items)
	}
}

func TestCompleteBeforeActionContentDoesNotPanic(t *testing.T) {
	cache := NewCache()
	for _, tc := range []struct {
		text      string
		character int
	}{
		{"{{.User.}}", 1},
		{"{{- .User.}}", 2},
	} {
		res := cache.Complete("file:///tmp/x.gotmpl", tc.text, position.Position{Line: 0, Character: tc.character})
		if res.Status != "unsupported" {
			t.Fatalf("%q @ %d: status = %q, want unsupported (%s)", tc.text, tc.character, res.Status, res.Reason)
		}
		if len(res.Items) != 0 {
			t.Fatalf("%q @ %d: expected no items, got %+v", tc.text, tc.character, res.Items)
		}
	}
}

func TestProgressAndUnknownDegradeCleanly(t *testing.T) {
	dir := seamFixtureDir(t)
	file := filepath.Join(dir, "page.gotmpl")
	textBytes, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	text := string(textBytes)
	idx := position.NewIndex(text)
	// Cursor after ".User.Em" resolves the Email field and offers prefix matches.
	off := strings.Index(text, ".User.Email}}") + len(".User.Em")
	res := NewCache().Complete("file://"+file, text, idx.PositionAt(off))
	if res.Status != "ok" {
		t.Fatalf("status = %q reason=%q", res.Status, res.Reason)
	}
	if len(res.Items) == 0 || res.Items[0].Label != "Email" {
		t.Fatalf("expected prefix completion Email, got %+v", res.Items)
	}
	if res.Replacement == nil || res.Replacement.Start.Character == res.Replacement.End.Character {
		t.Fatalf("expected non-empty replacement for prefix, got %+v", res.Replacement)
	}

	// Not inside an action.
	outside := position.Position{Line: 0, Character: 0}
	if got := NewCache().Complete("file://"+file, text, outside); got.Status != "not-in-action" {
		t.Fatalf("outside action status = %q, want not-in-action", got.Status)
	}

	// No go.mod / call site: degrade to unknown rather than fabricating fields.
	tmp := t.TempDir()
	tmpFile := filepath.Join(tmp, "orphan.gotmpl")
	orphan := "{{.User.}}"
	oi := position.NewIndex(orphan)
	urate := "file://" + tmpFile
	got := NewCache().Complete(urate, orphan, oi.PositionAt(len("{{.User.")))
	if got.Status != "unknown" {
		t.Fatalf("orphan status = %q, want unknown (%s)", got.Status, got.Reason)
	}
	if len(got.Items) != 0 {
		t.Fatalf("orphan should have no items: %+v", got.Items)
	}
}
