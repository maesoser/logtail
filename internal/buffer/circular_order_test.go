package buffer

import (
	"fmt"
	"math/rand"
	"testing"
	"time"

	"github.com/logtail/logtail/internal/models"
)

// contentsOldestFirst returns the buffer's contents in ring order, oldest first.
func contentsOldestFirst(buf *CircularBuffer) []string {
	res := buf.Query(models.LogFilter{Limit: 1_000_000})
	out := make([]string, 0, len(res.Entries))
	for i := len(res.Entries) - 1; i >= 0; i-- {
		out = append(out, res.Entries[i].Content)
	}
	return out
}

// assertSorted fails if the ring is not in ascending timestamp order.
func assertSorted(t *testing.T, buf *CircularBuffer) {
	t.Helper()
	buf.mu.RLock()
	defer buf.mu.RUnlock()
	for i := 1; i < buf.count; i++ {
		prev := buf.entries[(buf.tail+i-1)%buf.capacity].Timestamp
		cur := buf.entries[(buf.tail+i)%buf.capacity].Timestamp
		if cur.Before(prev) {
			t.Fatalf("ring not sorted at logical index %d: %v is before %v", i, cur, prev)
		}
	}
}

func TestAdd_AncientTimestampGoesToTailAndIsEvicted(t *testing.T) {
	now := time.Now().UTC()
	buf := NewWithOptions(10*1024*1024, DefaultReorderWindow, 30*24*time.Hour)

	for i := 100; i > 0; i-- {
		buf.Add(models.LogEntry{Timestamp: now.Add(-time.Duration(i) * time.Minute), Content: fmt.Sprintf("n%d", i)})
	}
	ancient := now.AddDate(-41, 0, 0)
	buf.Add(models.LogEntry{Timestamp: ancient, Content: "ANCIENT"})

	// Sorted placement: it is the oldest entry, not mixed in with recent ones
	if got := contentsOldestFirst(buf)[0]; got != "ANCIENT" {
		t.Fatalf("expected ANCIENT at the tail, got %q", got)
	}
	assertSorted(t, buf)
	if st := buf.GetStats(nil, models.HistogramConfig24h); !st.OldestTimestamp.Equal(ancient) {
		t.Fatalf("expected oldest %v before eviction, got %v", ancient, st.OldestTimestamp)
	}

	// The periodic eviction pass (or the next Add) now removes it
	buf.evictExpired()
	if buf.Count() != 100 {
		t.Fatalf("expected the ancient entry to be evicted (100 left), got %d", buf.Count())
	}
	st := buf.GetStats(nil, models.HistogramConfig24h)
	if span := st.NewestTimestamp.Sub(*st.OldestTimestamp); span > 2*time.Hour {
		t.Errorf("retention span still skewed after eviction: %v", span)
	}
}

func TestAdd_FutureTimestampStaysAtHeadButOrdered(t *testing.T) {
	now := time.Now().UTC()
	buf := NewWithOptions(10*1024*1024, DefaultReorderWindow, 30*24*time.Hour)
	buf.Add(models.LogEntry{Timestamp: now.Add(-time.Minute), Content: "a"})
	buf.Add(models.LogEntry{Timestamp: now.AddDate(70, 0, 0), Content: "FUTURE"})
	buf.Add(models.LogEntry{Timestamp: now, Content: "b"})

	assertSorted(t, buf)
	got := contentsOldestFirst(buf)
	if got[len(got)-1] != "FUTURE" {
		t.Errorf("expected FUTURE to sort last, got %v", got)
	}
}

func TestAdd_OlderThanWindowKeepsRingSorted(t *testing.T) {
	buf := New(50 * 1024 * 1024)
	now := time.Now().UTC()
	rng := rand.New(rand.NewSource(1))

	// Random timestamps over the last 5 days: most are far outside the 1h window
	for i := 0; i < 2000; i++ {
		ts := now.Add(-time.Duration(rng.Int63n(int64(5 * 24 * time.Hour))))
		buf.Add(models.LogEntry{Timestamp: ts, Content: fmt.Sprintf("e%d", i)})
	}
	if buf.Count() != 2000 {
		t.Fatalf("expected 2000 entries, got %d", buf.Count())
	}
	assertSorted(t, buf)
}

func TestAdd_EqualTimestampsKeepArrivalOrder(t *testing.T) {
	buf := New(1024 * 1024)
	base := time.Now().UTC().Add(-10 * time.Minute)
	buf.Add(models.LogEntry{Timestamp: base.Add(1 * time.Second), Content: "t1"})
	buf.Add(models.LogEntry{Timestamp: base.Add(2 * time.Second), Content: "t2-first"})
	buf.Add(models.LogEntry{Timestamp: base.Add(3 * time.Second), Content: "t3"})
	buf.Add(models.LogEntry{Timestamp: base.Add(2 * time.Second), Content: "t2-second"})

	want := []string{"t1", "t2-first", "t2-second", "t3"}
	got := contentsOldestFirst(buf)
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("expected %v, got %v", want, got)
		}
	}
}

func TestAdd_TailInsertionHandlesRingWraparound(t *testing.T) {
	now := time.Now().UTC()

	cases := []struct {
		name      string
		advance   int // evict this many entries first so the tail is not at slot 0
		fillExtra int // add this many extra entries to fill and grow the ring
	}{
		{"tail at slot zero wraps to the last slot", 0, 0},
		{"tail in the middle", 7, 0},
		{"full ring grows before inserting", 0, 10000},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			buf := New(100 * 1024 * 1024)
			n := 20 + tc.fillExtra
			for i := 0; i < n; i++ {
				buf.Add(models.LogEntry{Timestamp: now.Add(-time.Duration(n-i) * time.Second), Content: fmt.Sprintf("e%d", i)})
			}
			buf.mu.Lock()
			for i := 0; i < tc.advance; i++ {
				buf.evictOldest()
			}
			buf.mu.Unlock()
			before := buf.Count()

			buf.Add(models.LogEntry{Timestamp: now.AddDate(-41, 0, 0), Content: "ANCIENT"})
			buf.Add(models.LogEntry{Timestamp: now.AddDate(-40, 0, 0), Content: "ANCIENT-2"})

			if buf.Count() != before+2 {
				t.Fatalf("expected %d entries, got %d", before+2, buf.Count())
			}
			assertSorted(t, buf)
			got := contentsOldestFirst(buf)
			if got[0] != "ANCIENT" || got[1] != "ANCIENT-2" {
				t.Errorf("expected ancient entries at the tail in order, got %v ...", got[:3])
			}
			// Every pre-existing entry is still present exactly once
			seen := map[string]int{}
			for _, c := range got {
				seen[c]++
			}
			for c, count := range seen {
				if count != 1 {
					t.Errorf("entry %q appears %d times", c, count)
				}
			}
			if buf.CurrentSizeBytes() <= 0 {
				t.Error("size accounting lost")
			}
		})
	}
}

func TestAdd_ExpensiveMidBufferInsertFallsBackToAppend(t *testing.T) {
	old := maxOutOfWindowShift
	maxOutOfWindowShift = 3
	t.Cleanup(func() { maxOutOfWindowShift = old })

	buf := New(1024 * 1024)
	now := time.Now().UTC()
	for i := 0; i < 20; i++ {
		buf.Add(models.LogEntry{Timestamp: now.Add(-time.Duration(48-i) * time.Hour), Content: fmt.Sprintf("e%d", i)})
	}

	// Mid-buffer and outside the window: more than 3 entries would have to move
	buf.Add(models.LogEntry{Timestamp: now.Add(-38*time.Hour - time.Minute), Content: "MID"})
	got := contentsOldestFirst(buf)
	if got[len(got)-1] != "MID" {
		t.Errorf("expected expensive insert to be appended, got order %v", got)
	}

	// Cheap inserts near either end stay exact even with the tiny bound
	buf.Add(models.LogEntry{Timestamp: now.AddDate(-41, 0, 0), Content: "ANCIENT"})
	if got := contentsOldestFirst(buf); got[0] != "ANCIENT" {
		t.Errorf("expected ANCIENT at the tail, got %q", got[0])
	}
}

func TestRestore_NormalizesOrderAndAppliesRetention(t *testing.T) {
	now := time.Now().UTC()
	snapshot := Snapshot{
		IDSeq: 10,
		Entries: []models.LogEntry{
			{ID: 1, Timestamp: now.Add(-3 * time.Hour), Content: "a"},
			{ID: 2, Timestamp: now.Add(-2 * time.Hour), Content: "b"},
			{ID: 3, Timestamp: now.AddDate(-41, 0, 0), Content: "ANCIENT"}, // mis-stamped, mid-snapshot
			{ID: 4, Timestamp: now.Add(-1 * time.Hour), Content: "c"},
		},
	}

	t.Run("sorted and expired entries evicted", func(t *testing.T) {
		buf := NewWithOptions(10*1024*1024, DefaultReorderWindow, 30*24*time.Hour)
		if err := buf.restoreFromSnapshot(snapshot); err != nil {
			t.Fatal(err)
		}
		assertSorted(t, buf)
		got := contentsOldestFirst(buf)
		want := []string{"a", "b", "c"}
		if len(got) != len(want) {
			t.Fatalf("expected %v, got %v", want, got)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("expected %v, got %v", want, got)
			}
		}
		if buf.CurrentSizeBytes() <= 0 {
			t.Error("size accounting lost after eviction")
		}
	})

	t.Run("without retention the entry is kept but sorted to the tail", func(t *testing.T) {
		buf := New(10 * 1024 * 1024)
		if err := buf.restoreFromSnapshot(snapshot); err != nil {
			t.Fatal(err)
		}
		assertSorted(t, buf)
		if got := contentsOldestFirst(buf); len(got) != 4 || got[0] != "ANCIENT" {
			t.Errorf("expected ANCIENT first of 4, got %v", got)
		}
	})
}
