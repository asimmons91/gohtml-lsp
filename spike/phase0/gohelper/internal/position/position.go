// Package position converts between UTF-8 byte offsets and LSP UTF-16 positions.
package position

import (
	"sort"
	"unicode/utf8"
)

// Position is an LSP-style zero-based line and UTF-16 character offset.
type Position struct {
	Line      int `json:"line"`
	Character int `json:"character"`
}

// Range is a pair of positions.
type Range struct {
	Start Position `json:"start"`
	End   Position `json:"end"`
}

// Index maps line starts for a single immutable document snapshot.
type Index struct {
	text       string
	lineStarts []int
}

// NewIndex builds a line index for text. Line breaks are \r\n, \n, or a lone \r.
func NewIndex(text string) *Index {
	starts := []int{0}
	for i := 0; i < len(text); {
		switch text[i] {
		case '\r':
			if i+1 < len(text) && text[i+1] == '\n' {
				i += 2
			} else {
				i++
			}
			starts = append(starts, i)
		case '\n':
			i++
			starts = append(starts, i)
		default:
			i++
		}
	}
	return &Index{text: text, lineStarts: starts}
}

// PositionAt converts a byte offset in the indexed text to a UTF-16 position.
func (idx *Index) PositionAt(offset int) Position {
	if offset < 0 {
		offset = 0
	}
	if offset > len(idx.text) {
		offset = len(idx.text)
	}
	line := sort.Search(len(idx.lineStarts), func(i int) bool { return idx.lineStarts[i] > offset }) - 1
	if line < 0 {
		line = 0
	}
	start := idx.lineStarts[line]
	end := offset
	// Never count the line break bytes as characters on the line.
	if line+1 < len(idx.lineStarts) {
		lineEnd := idx.lineStarts[line+1]
		if lineEnd > start && lineEnd <= len(idx.text) {
			// Strip the terminator from the line slice.
			switch {
			case lineEnd-start >= 2 && idx.text[lineEnd-2] == '\r' && idx.text[lineEnd-1] == '\n':
				lineEnd -= 2
			case idx.text[lineEnd-1] == '\n' || idx.text[lineEnd-1] == '\r':
				lineEnd--
			}
			if end > lineEnd {
				end = lineEnd
			}
		}
	}
	units := 0
	for i := start; i < end; {
		r, size := utf8.DecodeRuneInString(idx.text[i:end])
		if r == utf8.RuneError && size == 0 {
			break
		}
		if r > 0xFFFF {
			units += 2
		} else {
			units++
		}
		i += size
	}
	return Position{Line: line, Character: units}
}

// OffsetAt converts a UTF-16 position to a byte offset in the indexed text.
func (idx *Index) OffsetAt(pos Position) int {
	if pos.Line < 0 {
		return 0
	}
	if pos.Line >= len(idx.lineStarts) {
		return len(idx.text)
	}
	start := idx.lineStarts[pos.Line]
	lineEnd := len(idx.text)
	if pos.Line+1 < len(idx.lineStarts) {
		lineEnd = idx.lineStarts[pos.Line+1]
		if lineEnd-start >= 2 && idx.text[lineEnd-2] == '\r' && idx.text[lineEnd-1] == '\n' {
			lineEnd -= 2
		} else if lineEnd > start && (idx.text[lineEnd-1] == '\n' || idx.text[lineEnd-1] == '\r') {
			lineEnd--
		}
	}
	units := 0
	i := start
	for i < lineEnd && units < pos.Character {
		r, size := utf8.DecodeRuneInString(idx.text[i:lineEnd])
		w := 1
		if r > 0xFFFF {
			w = 2
		}
		if units+w > pos.Character {
			break
		}
		units += w
		i += size
	}
	return i
}

// RangeAt converts byte start/end offsets to a UTF-16 range.
func (idx *Index) RangeAt(start, end int) Range {
	if end < start {
		end = start
	}
	return Range{Start: idx.PositionAt(start), End: idx.PositionAt(end)}
}
