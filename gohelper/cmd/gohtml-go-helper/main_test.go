package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"

	"gohtml-lsp/gohelper/internal/engine"
	"gohtml-lsp/gohelper/internal/protocol"
)

func TestServeHandlesMalformedInputAndStaysAlive(t *testing.T) {
	lines := []string{
		`not json`,
		"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"" + protocol.Version + "\"}}",
		`{"jsonrpc":"2.0","id":2,"method":"nope"}`,
		`{"jsonrpc":"2.0","id":3,"method":"parseTemplate","params":"bad"}`,
		`{"jsonrpc":"2.0","id":4,"method":"parseTemplate","params":{"uri":"file:///x.gotmpl","text":"<h1>{{.User.Name}}</h1>"}}`,
		`{"jsonrpc":"2.0","id":5,"method":"completeAction","params":"bad"}`,
		`{"jsonrpc":"2.0","id":6,"method":"diagnostics","params":"bad"}`,
		`{"jsonrpc":"2.0","method":"parseTemplate","params":{"uri":"file:///x.gotmpl","text":"ignored notification"}}`,
		`{"jsonrpc":"2.0","id":7,"method":"shutdown"}`,
	}
	srv := &server{manager: engine.NewManager(nil)}
	var out bytes.Buffer
	if err := srv.serve(strings.NewReader(strings.Join(lines, "\n")+"\n"), &out); err != nil {
		t.Fatal(err)
	}
	responses := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(responses) != 8 {
		t.Fatalf("got %d responses, want 8 (notification must not respond):\n%s", len(responses), out.String())
	}
	parse := func(line string) map[string]any {
		t.Helper()
		var m map[string]any
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			t.Fatalf("response is not JSON: %v: %s", err, line)
		}
		return m
	}
	if m := parse(responses[0]); m["error"] == nil {
		t.Errorf("malformed JSON should return a parse error: %s", responses[0])
	}
	if m := parse(responses[1]); m["error"] != nil || m["result"] == nil {
		t.Errorf("initialize failed: %s", responses[1])
	}
	if m := parse(responses[2]); m["error"] == nil {
		t.Errorf("unknown method should return an error: %s", responses[2])
	}
	if m := parse(responses[3]); m["error"] == nil {
		t.Errorf("invalid parseTemplate params should return an error: %s", responses[3])
	}
	if m := parse(responses[4]); m["error"] != nil || m["result"] == nil {
		t.Errorf("valid parseTemplate failed: %s", responses[4])
	}
	if m := parse(responses[5]); m["error"] == nil {
		t.Errorf("invalid completeAction params should return an error: %s", responses[5])
	}
	if m := parse(responses[6]); m["error"] == nil {
		t.Errorf("invalid diagnostics params should return an error: %s", responses[6])
	}
	if m := parse(responses[7]); m["error"] != nil {
		t.Errorf("shutdown failed: %s", responses[7])
	}
}

func TestServeHandlesTruncatedLinesAndExit(t *testing.T) {
	input := `{"jsonrpc":"2.0","id":1,"method":"parseTemplate","params":{"uri":"file:///x.gotmpl","text":"{{.Title` + "\n" +
		`{"jsonrpc":"2.0","id":2,"method":"parseTemplate","params":"bad"}` + "\n" +
		`{"jsonrpc":"2.0","id":3,"method":"exit"}` + "\n" +
		`{"jsonrpc":"2.0","id":4,"method":"initialize","params":{}}` + "\n"
	srv := &server{manager: engine.NewManager(nil)}
	var out bytes.Buffer
	if err := srv.serve(strings.NewReader(input), &out); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("got %d responses, want 2 (exit must stop before id 4):\n%s", len(lines), out.String())
	}
}

func FuzzHelperMalformedParams(f *testing.F) {
	f.Add(`{"uri":"file:///x.gotmpl","text":"<h1>{{.Title}}</h1>"}`)
	f.Add(`{"uri":"file:///x.gotmpl","text":"{{.Title"}`)
	f.Add(`"bad params"`)
	f.Add(`not-json`)
	f.Fuzz(func(t *testing.T, params string) {
		srv := &server{manager: engine.NewManager(nil)}
		input := `{"jsonrpc":"2.0","id":1,"method":"parseTemplate","params":` + params + "}\n"
		var out bytes.Buffer
		_ = srv.serve(strings.NewReader(input), &out)
	})
}
