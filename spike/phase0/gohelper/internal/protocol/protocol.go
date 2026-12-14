// Package protocol defines the versioned JSON-RPC protocol spoken between the
// Phase 0 editor server and the native Go helper over stdio.
//
// Framing: one JSON-RPC 2.0 object per line (newline-delimited JSON). Stdout
// carries protocol messages only; logs go to stderr.
package protocol

import (
	"encoding/json"

	"gohtml-lsp/spike/phase0/gohelper/internal/position"
	"gohtml-lsp/spike/phase0/gohelper/internal/project"
	"gohtml-lsp/spike/phase0/gohelper/internal/scan"
)

const Version = "0.1.0"

type Request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type Response struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *RPCError       `json:"error,omitempty"`
}

type RPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type InitializeParams struct {
	ProtocolVersion string `json:"protocolVersion,omitempty"`
	RootURI         string `json:"rootUri,omitempty"`
}

type InitializeResult struct {
	ProtocolVersion string          `json:"protocolVersion"`
	HelperVersion   string          `json:"helperVersion"`
	Capabilities    map[string]bool `json:"capabilities"`
}

type ParseTemplateParams struct {
	URI  string `json:"uri"`
	Text string `json:"text"`
}

type CompleteActionParams struct {
	URI      string            `json:"uri"`
	Text     string            `json:"text"`
	Position position.Position `json:"position"`
}

type ParseTemplateResult = scan.Result

type CompleteActionResult = project.CompletionResult
