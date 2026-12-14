package position

import "testing"

func TestUTF16AndCRLFConversion(t *testing.T) {
	text := "a😀b\r\n日本語\n"
	idx := NewIndex(text)

	cases := []struct {
		offset int
		want   Position
	}{
		{0, Position{0, 0}},
		{1, Position{0, 1}},  // after a
		{5, Position{0, 3}},  // after 😀 (4 UTF-8 bytes, 2 UTF-16 units)
		{6, Position{0, 4}},  // after b
		{7, Position{0, 4}},  // before \r (clamped at line end)
		{8, Position{1, 0}},  // after \r\n
		{11, Position{1, 1}}, // after 日 (3 UTF-8 bytes, 1 UTF-16 unit)
		{14, Position{1, 2}}, // after 本
		{17, Position{1, 3}}, // after 語
		{18, Position{2, 0}}, // after trailing \n
	}
	for _, c := range cases {
		if got := idx.PositionAt(c.offset); got != c.want {
			t.Errorf("PositionAt(%d) = %+v, want %+v", c.offset, got, c.want)
		}
	}

	roundTripOffsets := []int{0, 1, 5, 6, 8, 11, 14, 17, len(text)}
	for _, off := range roundTripOffsets {
		pos := idx.PositionAt(off)
		if got := idx.OffsetAt(pos); got != off {
			t.Errorf("OffsetAt(PositionAt(%d)) = %d (pos %+v)", off, got, pos)
		}
	}

	// Position inside a UTF-16 surrogate pair clamps to the rune boundary.
	if got := idx.OffsetAt(Position{Line: 0, Character: 2}); got != 1 {
		t.Errorf("mid-surrogate OffsetAt = %d, want 1", got)
	}
}

func TestRangeAt(t *testing.T) {
	idx := NewIndex("ab\ncd")
	r := idx.RangeAt(1, 4)
	if r.Start != (Position{0, 1}) || r.End != (Position{1, 1}) {
		t.Fatalf("unexpected range: %+v", r)
	}
	r = idx.RangeAt(4, 1) // reversed ranges degrade to zero-length
	if r.Start != r.End {
		t.Fatalf("reversed range not normalized: %+v", r)
	}
}
