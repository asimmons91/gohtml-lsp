// Command gohtml-go-helper is the Phase 0 native Go semantic helper. It is not
// an LSP server: it speaks a small versioned JSON-RPC protocol over stdio.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"strings"

	"gohtml-lsp/spike/phase0/gohelper/internal/project"
	"gohtml-lsp/spike/phase0/gohelper/internal/protocol"
	"gohtml-lsp/spike/phase0/gohelper/internal/scan"
)

const helperVersion = "phase0"

func main() {
	log.SetOutput(os.Stderr)
	log.SetPrefix("[gohtml-go-helper] ")
	log.SetFlags(log.Ltime | log.Lmicroseconds)

	srv := &server{cache: project.NewCache()}
	if err := srv.serve(os.Stdin, os.Stdout); err != nil {
		log.Printf("fatal: %v", err)
		os.Exit(1)
	}
}

type server struct {
	cache *project.Cache
}

func (s *server) serve(r io.Reader, w io.Writer) error {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 16*1024*1024)
	out := bufio.NewWriter(w)
	defer out.Flush()

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req protocol.Request
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			s.writeError(out, nil, -32700, "parse error: "+err.Error())
			continue
		}
		isNotification := len(req.ID) == 0 || string(req.ID) == "null"
		if req.Method == "exit" {
			return nil
		}
		if isNotification {
			// Phase 0 has no notifications that require a response.
			continue
		}
		result, rpcErr := s.dispatch(&req)
		if rpcErr != nil {
			s.writeError(out, req.ID, rpcErr.Code, rpcErr.Message)
			continue
		}
		resp := protocol.Response{JSONRPC: "2.0", ID: req.ID, Result: result}
		if err := writeMessage(out, resp); err != nil {
			return err
		}
		if req.Method == "shutdown" {
			return out.Flush()
		}
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	return out.Flush()
}

func (s *server) dispatch(req *protocol.Request) (any, *protocol.RPCError) {
	switch req.Method {
	case "initialize":
		var params protocol.InitializeParams
		if len(req.Params) > 0 {
			if err := json.Unmarshal(req.Params, &params); err != nil {
				return nil, invalidParams(err)
			}
		}
		if params.ProtocolVersion != "" && params.ProtocolVersion != protocol.Version {
			return nil, &protocol.RPCError{Code: -32602, Message: fmt.Sprintf("unsupported protocolVersion %q; helper speaks %s", params.ProtocolVersion, protocol.Version)}
		}
		return protocol.InitializeResult{
			ProtocolVersion: protocol.Version,
			HelperVersion:   helperVersion,
			Capabilities: map[string]bool{
				"parseTemplate":  true,
				"completeAction": true,
			},
		}, nil
	case "parseTemplate":
		var params protocol.ParseTemplateParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return scan.Parse(params.Text), nil
	case "completeAction":
		var params protocol.CompleteActionParams
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, invalidParams(err)
		}
		return s.cache.Complete(params.URI, params.Text, params.Position), nil
	case "shutdown":
		return nil, nil
	default:
		return nil, &protocol.RPCError{Code: -32601, Message: "method not found: " + req.Method}
	}
}

func invalidParams(err error) *protocol.RPCError {
	return &protocol.RPCError{Code: -32602, Message: "invalid params: " + err.Error()}
}

func (s *server) writeError(w *bufio.Writer, id json.RawMessage, code int, message string) {
	resp := protocol.Response{
		JSONRPC: "2.0",
		ID:      id,
		Error:   &protocol.RPCError{Code: code, Message: message},
	}
	if err := writeMessage(w, resp); err != nil {
		log.Printf("write error: %v", err)
	}
}

func writeMessage(w *bufio.Writer, msg any) error {
	data, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	if _, err := w.Write(data); err != nil {
		return err
	}
	if err := w.WriteByte('\n'); err != nil {
		return err
	}
	return w.Flush()
}
