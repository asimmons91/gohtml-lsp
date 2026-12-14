package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"

	"gohtml-lsp/spike/phase0/gohelper/internal/project"
)

func TestServeHandlesErrorsAndStaysAlive(t *testing.T) {
	input := strings.Join([]string{
		`not json`,
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"0.1.0"}}`,
		`{"jsonrpc":"2.0","id":2,"method":"nope"}`,
		`{"jsonrpc":"2.0","id":3,"method":"parseTemplate","params":{"uri":"file:///x.gotmpl","text":"<h1>{{.User.Name}}</h1>"}}`,
		`{"jsonrpc":"2.0","id":4,"method":"completeAction","params":"bad"}`,
		`{"jsonrpc":"2.0","id":5,"method":"shutdown"}`,
	}, "\n") + "\n"
	var out bytes.Buffer
	srv := &server{cache: project.NewCache()}
	if err := srv.serve(strings.NewReader(input), &out); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 6 {
		t.Fatalf("got %d response lines, want 6:\n%s", len(lines), out.String())
	}
	parse := func(line string) map[string]any {
		var m map[string]any
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			t.Fatalf("response is not JSON: %v: %s", err, line)
		}
		return m
	}
	if m := parse(lines[0]); m["error"] == nil {
		t.Errorf("malformed request should return an error: %s", lines[0])
	}
	if m := parse(lines[1]); m["error"] != nil || m["result"] == nil {
		t.Errorf("initialize failed: %s", lines[1])
	}
	if m := parse(lines[2]); m["error"] == nil {
		t.Errorf("unknown method should return an error: %s", lines[2])
	}
	if m := parse(lines[3]); m["error"] != nil {
		t.Errorf("parseTemplate failed: %s", lines[3])
	}
	if m := parse(lines[4]); m["error"] == nil {
		t.Errorf("invalid params should return an error: %s", lines[4])
	}
	if m := parse(lines[5]); m["error"] != nil {
		t.Errorf("shutdown failed: %s", lines[5])
	}
}
