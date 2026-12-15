// Command gohtml-go-helper is the Phase 1 native Go semantic helper. It is not
// an LSP server: it speaks the versioned JSON-RPC protocol over stdio.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"strings"
	"sync"

	"gohtml-lsp/gohelper/internal/engine"
	"gohtml-lsp/gohelper/internal/protocol"
	"gohtml-lsp/gohelper/internal/scan"
)

const helperVersion = "phase2"

type request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type response struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type notification struct {
	JSONRPC string `json:"jsonrpc"`
	Method  string `json:"method"`
	Params  any    `json:"params"`
}

type server struct {
	mu       sync.Mutex
	out      *bufio.Writer
	manager  *engine.Manager
	shutdown bool
}

func main() {
	log.SetOutput(os.Stderr)
	log.SetPrefix("[gohtml-go-helper] ")
	log.SetFlags(log.Ltime | log.Lmicroseconds)

	srv := &server{}
	srv.manager = engine.NewManager(srv.emitNotification)
	if err := srv.serve(os.Stdin, os.Stdout); err != nil {
		log.Printf("fatal: %v", err)
		os.Exit(1)
	}
}

func (s *server) emitNotification(method string, params any) {
	msg := notification{JSONRPC: "2.0", Method: method, Params: params}
	if err := s.writeMessage(msg); err != nil {
		log.Printf("notification write failed: %v", err)
	}
}

func (s *server) writeMessage(msg any) error {
	data, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.out == nil {
		return fmt.Errorf("output not ready")
	}
	if _, err := s.out.Write(data); err != nil {
		return err
	}
	if err := s.out.WriteByte('\n'); err != nil {
		return err
	}
	return s.out.Flush()
}

func (s *server) serve(r io.Reader, w io.Writer) error {
	s.out = bufio.NewWriter(w)
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 16*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req request
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			s.writeError(nil, -32700, "parse error: "+err.Error())
			continue
		}
		isNotification := len(req.ID) == 0 || string(req.ID) == "null"
		if req.Method == "exit" {
			return nil
		}
		if isNotification {
			continue
		}
		result, rpcErr := s.dispatch(&req)
		if rpcErr != nil {
			s.writeError(req.ID, rpcErr.Code, rpcErr.Message)
			continue
		}
		if err := s.writeMessage(response{JSONRPC: "2.0", ID: req.ID, Result: result}); err != nil {
			return err
		}
		if s.shutdown {
			return nil
		}
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	return nil
}

func (s *server) dispatch(req *request) (any, *rpcError) {
	switch req.Method {
	case protocol.MethodInitialize:
		var params protocol.InitializeParams
		if len(req.Params) > 0 {
			if err := json.Unmarshal(req.Params, &params); err != nil {
				return nil, invalidParams(err)
			}
		}
		if params.ProtocolVersion != "" && params.ProtocolVersion != protocol.Version {
			return nil, &rpcError{Code: -32602, Message: fmt.Sprintf("unsupported protocolVersion %q; helper speaks %s", params.ProtocolVersion, protocol.Version)}
		}
		return protocol.InitializeResult{
			ProtocolVersion:   protocol.Version,
			HelperVersion:     helperVersion,
			EscapeForkVersion: "go1.25-1.27",
			Capabilities: map[string]bool{
				"parseTemplate": true, "completeAction": true, "hover": true, "definition": true,
				"signatureHelp": true, "references": true, "prepareRename": true, "rename": true,
				"documentSymbols": true, "foldingRanges": true, "documentLinks": true,
				"codeActions": true, "diagnostics": true, "format": true,
				"projectStatus": true, "configure": true,
			},
		}, nil
	case protocol.MethodConfigure:
		var params protocol.ConfigureParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.Configure(params.RootUri, params.Settings), nil
	case protocol.MethodParseTemplate:
		var params protocol.ParseTemplateParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		delims := scan.DefaultDelimiters()
		if params.Delimiters != nil {
			delims = scan.Delimiters{Left: params.Delimiters.Left, Right: params.Delimiters.Right}.Normalize()
		}
		return engine.ParseTemplateWithDelims(params.Text, delims), nil
	case protocol.MethodCompleteAction:
		var params protocol.CompleteActionParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.Complete(params.Uri, params.Text, params.Position), nil
	case protocol.MethodHover:
		var params protocol.HoverParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.Hover(params.Uri, params.Text, params.Position), nil
	case protocol.MethodDefinition:
		var params protocol.DefinitionParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.Definition(params.Uri, params.Text, params.Position), nil
	case protocol.MethodSignatureHelp:
		var params protocol.SignatureHelpParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.SignatureHelp(params.Uri, params.Text, params.Position), nil
	case protocol.MethodReferences:
		var params protocol.ReferencesParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.References(params.Uri, params.Text, params.Position, params.IncludeDeclaration), nil
	case protocol.MethodPrepareRename:
		var params protocol.PrepareRenameParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.PrepareRename(params.Uri, params.Text, params.Position), nil
	case protocol.MethodRename:
		var params protocol.RenameParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.Rename(params.Uri, params.Text, params.Position, params.NewName), nil
	case protocol.MethodDocumentSymbols:
		var params protocol.DocumentSymbolsParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.DocumentSymbols(params.Uri, params.Text), nil
	case protocol.MethodFoldingRanges:
		var params protocol.FoldingRangeParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.FoldingRanges(params.Uri, params.Text), nil
	case protocol.MethodDocumentLinks:
		var params protocol.DocumentLinksParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.DocumentLinks(params.Uri, params.Text), nil
	case protocol.MethodCodeActions:
		var params protocol.CodeActionParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.CodeActions(params.Uri, params.Text, params.Start, params.End), nil
	case protocol.MethodDiagnostics:
		var params protocol.DiagnosticsParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.Diagnostics(params.Uri, params.Text), nil
	case protocol.MethodFormat:
		var params protocol.FormatParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.Format(params.Uri, params.Text, params.Options, params.Delimiters), nil
	case protocol.MethodProjectStatus:
		var params protocol.ProjectStatusParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.manager.Status(params.RootUri), nil
	case protocol.MethodShutdown:
		s.shutdown = true
		return nil, nil
	default:
		return nil, &rpcError{Code: -32601, Message: "method not found: " + req.Method}
	}
}

func invalidParams(err error) *rpcError {
	return &rpcError{Code: -32602, Message: "invalid params: " + err.Error()}
}

func (s *server) writeError(id json.RawMessage, code int, message string) {
	if err := s.writeMessage(response{JSONRPC: "2.0", ID: id, Error: &rpcError{Code: code, Message: message}}); err != nil {
		log.Printf("write error: %v", err)
	}
}
